// Runs next to the public HTTPS entry (a remote-mcp-manager container) and forwards to the bridge.
import http from "node:http";
import { pathToFileURL } from "node:url";
import express from "express";
import { bearerMatches, listen, requireEnv } from "./common.js";

const HEADERS_IN = ["content-type", "content-length", "accept", "mcp-protocol-version", "mcp-session-id", "mcp-method", "mcp-name", "last-event-id", "range"];
const HEADERS_OUT = ["content-type", "content-length", "content-disposition", "content-range", "accept-ranges", "cache-control", "allow", "mcp-session-id"];
const pick = (headers, names) => Object.fromEntries(names.filter((name) => headers[name] !== undefined).map((name) => [name, headers[name]]));

/** https://host/mcp/<slug> (set by remote-mcp-manager) -> https://host/files/<slug> */
export const filesBaseFrom = (publicUrl) => publicUrl?.replace(/\/mcp\/([^/]+)\/*$/, "/files/$1");

export function createGateway({ bridgeUrl, bridgeToken, filesBase, clientToken, keepAliveMs = 20_000 }) {
  const app = express();
  app.disable("x-powered-by");

  function forward(req, res, extraHeaders = {}) {
    const upstream = http.request(new URL(req.originalUrl, bridgeUrl), {
      method: req.method,
      headers: { ...pick(req.headers, HEADERS_IN), ...extraHeaders },
    });
    upstream.on("response", (reply) => {
      res.writeHead(reply.statusCode, pick(reply.headers, HEADERS_OUT));
      reply.on("error", () => res.destroy());
      if (!reply.headers["content-type"]?.startsWith("text/event-stream")) {
        reply.pipe(res);
        return;
      }
      // Public proxies cut silent streams (Cloudflare after ~100 s) and some Studio tools take longer.
      // Comments are only valid between events, so never in the middle of one.
      res.flushHeaders();
      let tail = "\n\n";
      const timer = setInterval(() => {
        if (tail === "\n\n") res.write(": keepalive\n\n");
      }, keepAliveMs);
      reply.on("data", (chunk) => {
        tail = (tail + chunk.toString("latin1")).slice(-2);
      });
      res.on("close", () => clearInterval(timer));
      reply.on("end", () => clearInterval(timer));
      reply.pipe(res);
    });
    upstream.on("error", (err) => {
      console.error("bridge:", err.message);
      if (res.headersSent) res.destroy();
      else res.status(502).json({ error: "The Roblox Studio machine does not answer. Is the VM on and the bridge running?" });
    });
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  }

  app.get("/health", (_req, res) => res.json({ ok: true }));
  // Signed links: the bridge checks the signature.
  app.get("/download/:name", (req, res) => forward(req, res));
  app.put("/upload/:name", (req, res) => forward(req, res));
  app.all("/mcp", (req, res) => {
    if (clientToken && !bearerMatches(req.get("authorization"), clientToken)) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    forward(req, res, { authorization: `Bearer ${bridgeToken}`, ...(filesBase ? { "x-files-base": filesBase } : {}) });
  });
  return app;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const clientToken = process.env.MCP_SERVER_TOKEN;
  if (!clientToken) console.warn("MCP_SERVER_TOKEN is not set: something in front (remote-mcp-manager) must authenticate clients");
  const app = createGateway({
    bridgeUrl: requireEnv("BRIDGE_URL"),
    bridgeToken: requireEnv("BRIDGE_TOKEN"),
    filesBase: process.env.PUBLIC_FILES_BASE || filesBaseFrom(process.env.MCP_PUBLIC_URL),
    clientToken,
  });
  const port = Number(process.env.PORT || 8080);
  await listen(app, port, process.env.HOST || "0.0.0.0");
  console.log(`gateway listening on port ${port}`);
}
