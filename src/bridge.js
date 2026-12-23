// Runs on the Windows machine, in the desktop session where Studio is open.
import path from "node:path";
import { pathToFileURL } from "node:url";
import express from "express";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { bearerMatches, listen, requireEnv } from "./common.js";
import { FileError, FileStore } from "./files.js";
import { OnDemandStudio } from "./on-demand.js";
import * as windowsStudio from "./studio.js";
import { bridgeTools } from "./tools.js";
import { Upstream } from "./upstream.js";

const failure = (message) => ({ isError: true, content: [{ type: "text", text: message }] });

export function createBridge({ token, files, upstream, studio = windowsStudio, onDemand, hiddenTools = [], publicFilesBase }) {
  if (token.length < 32) throw new Error("BRIDGE_TOKEN must have at least 32 characters");
  const own = bridgeTools({ files, studio, upstream });
  const ownByName = new Map(own.map((tool) => [tool.name, tool]));
  const visible = (tool) => !hiddenTools.includes(tool.name) && !ownByName.has(tool.name);

  const use = (call, needsStudio) => (onDemand ? onDemand.use(call, needsStudio) : call());
  // A closed Studio offers no tools, and every new conversation asks for the list: that alone must not open it.
  const studioTools = async () => (onDemand && !(await studio.isStudioRunning()) ? upstream.cachedTools() : upstream.listTools());

  function mcpServer(filesBase) {
    const server = new Server({ name: "roblox-studio", version: "0.1.0" }, {
      capabilities: { tools: {} },
      instructions: "Roblox Studio on a remote Windows machine. Studio opens by itself when a call needs it, which can take a minute, and closes when nobody uses it and no place is open. For a new game: place_file_create, open_place with its path, build, save_place, place_file_download_url. Studio opens one place at a time and is shared: close_place when done.",
    });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [...own.map(({ handler: _handler, ...tool }) => tool), ...(await studioTools()).filter(visible)],
    }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
      try {
        const tool = ownByName.get(params.name);
        if (tool) return await use(() => tool.handler(params.arguments ?? {}, { filesBase }), tool.name === "studio_start");
        if (hiddenTools.includes(params.name)) return failure(`${params.name} is disabled on this server`);
        return await use(() => upstream.callTool({ name: params.name, arguments: params.arguments ?? {} }, signal), true);
      } catch (err) {
        return failure(`${params.name} failed: ${err.message}`);
      }
    });
    return server;
  }

  const app = express();
  app.disable("x-powered-by");

  // Signed links carry their own credential; everything after these two needs the token.
  const fileRoute = (handler) => async (req, res) => {
    try {
      await handler(req, res);
    } catch (err) {
      if (!(err instanceof FileError)) console.error("file transfer:", err.message);
      // An upload rejected halfway leaves unread bytes, so the connection can't be reused.
      if (!res.headersSent) res.set("Connection", "close").status(err.status ?? 500).json({ error: err instanceof FileError ? err.message : "Transfer failed" });
    }
  };
  app.get("/download/:name", fileRoute(async (req, res) => {
    const { name } = req.params;
    files.verify("download", name, req.query);
    await new Promise((resolve, reject) => {
      res.download(files.pathOf(name), name, { headers: { "Cache-Control": "no-store" } }, (err) => {
        if (!err || res.headersSent) resolve();
        else reject(err.code === "ENOENT" ? new FileError(404, "File not found") : err);
      });
    });
  }));
  app.put("/upload/:name", fileRoute(async (req, res) => {
    const { name } = req.params;
    const replace = req.query.replace === "1";
    files.verify(replace ? "replace" : "upload", name, req.query);
    res.status(201).json({ name, bytes: await files.receive(name, req, replace) });
  }));

  app.use((req, res, next) => {
    if (bearerMatches(req.get("authorization"), token)) next();
    else res.status(401).json({ error: "unauthorized" });
  });
  app.get("/health", (_req, res) => res.json({ ok: true }));

  app.post("/mcp", express.json({ limit: "10mb" }), async (req, res) => {
    // Stateless: nothing to lose when the gateway, the manager or this process restarts.
    const server = mcpServer(req.get("x-files-base") || publicFilesBase);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => void server.close());
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error("mcp request:", err.message);
      if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "Internal error" } });
    }
  });
  app.all("/mcp", (_req, res) => res.set("Allow", "POST").status(405).json({ error: "method not allowed" }));
  return app;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const token = requireEnv("BRIDGE_TOKEN");
  const root = path.resolve(import.meta.dirname, "..");
  const upstream = new Upstream({
    resolveCommand: windowsStudio.studioMcpCommand,
    cacheFile: path.join(process.env.PLACES_DIR || path.join(root, "places"), ".tools-cache.json"),
  });
  const idleMinutes = Number(process.env.STUDIO_IDLE_MINUTES || 20);
  if (!(idleMinutes >= 0 && idleMinutes <= 1440)) throw new Error("STUDIO_IDLE_MINUTES must be between 0 and 1440");
  const onDemand = idleMinutes > 0 ? new OnDemandStudio({ studio: windowsStudio, upstream, idleMs: idleMinutes * 60_000 }) : undefined;
  const app = createBridge({
    token,
    files: new FileStore(process.env.PLACES_DIR || path.join(root, "places"), token),
    upstream,
    onDemand,
    // submit_feedback sends reports to Roblox without asking.
    hiddenTools: (process.env.HIDDEN_TOOLS ?? "submit_feedback").split(",").map((name) => name.trim()).filter(Boolean),
    publicFilesBase: process.env.PUBLIC_FILES_BASE,
  });
  const port = Number(process.env.PORT || 8790);
  await listen(app, port, process.env.HOST || "0.0.0.0");
  console.log(`bridge listening on port ${port}`);
  if (process.env.START_STUDIO === "1") windowsStudio.startStudio().then(console.log, (err) => console.error("studio:", err.message));
}
