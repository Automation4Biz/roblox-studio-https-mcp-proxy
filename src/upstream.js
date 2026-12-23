import fs from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema, ListToolsResultSchema } from "@modelcontextprotocol/sdk/types.js";

const CONNECT_TIMEOUT_MS = 30_000;

/** One long-lived connection to Studio's stdio MCP server, shared by every HTTP request. */
export class Upstream {
  constructor({ resolveCommand, cacheFile, callTimeoutMs = 280_000 }) {
    this.resolveCommand = resolveCommand;
    this.cacheFile = cacheFile;
    this.callTimeoutMs = callTimeoutMs;
    this.connection = undefined;
  }

  /** Reuses the live connection, or starts one. A failed or closed one is forgotten, so the next call retries. */
  client() {
    if (!this.connection) {
      const connection = this.#connect(() => {
        if (this.connection === connection) this.connection = undefined;
      });
      this.connection = connection;
      connection.catch(() => {
        if (this.connection === connection) this.connection = undefined;
      });
    }
    return this.connection;
  }

  async #connect(onClose) {
    const { command, args } = this.resolveCommand();
    // Studio's server has no use for the bridge's own secret.
    const { BRIDGE_TOKEN: _secret, ...env } = process.env;
    const transport = new StdioClientTransport({ command, args, env, stderr: "inherit" });
    const client = new Client({ name: "roblox-studio-https-mcp-proxy", version: "0.1.0" });
    client.onclose = onClose;
    client.onerror = (err) => console.error("studio mcp:", err.message);
    try {
      await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
    } catch (err) {
      await client.close().catch(() => {});
      throw err;
    }
    return client;
  }

  /** Studio's tools. While Studio's server is unavailable, the last list seen, so clients keep their tools. */
  async listTools() {
    try {
      const client = await this.client();
      const tools = [];
      let cursor;
      do {
        const page = await client.request({ method: "tools/list", params: cursor ? { cursor } : {} }, ListToolsResultSchema, { timeout: CONNECT_TIMEOUT_MS });
        tools.push(...page.tools);
        cursor = page.nextCursor;
      } while (cursor);
      if (tools.length > 0) {
        fs.writeFileSync(this.cacheFile, JSON.stringify(tools));
        return tools;
      }
    } catch (err) {
      console.error("could not list Studio's tools:", err.message);
    }
    return this.cachedTools();
  }

  cachedTools() {
    try {
      return JSON.parse(fs.readFileSync(this.cacheFile, "utf8"));
    } catch {
      return [];
    }
  }

  // Never retried here: a call that was cut may already have changed the place.
  async callTool(params, signal) {
    const client = await this.client();
    return client.request({ method: "tools/call", params }, CallToolResultSchema, { timeout: this.callTimeoutMs, signal });
  }

  async close() {
    const connection = this.connection;
    this.connection = undefined;
    await (await connection?.catch(() => undefined))?.close();
  }
}
