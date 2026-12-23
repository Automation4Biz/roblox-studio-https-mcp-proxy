// Stands in for StudioMCP.exe: same transport, a few tools.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const server = new McpServer({ name: "fake-studio", version: "1" });
const reply = (text) => ({ content: [{ type: "text", text }] });
server.registerTool("list_roblox_studios", { description: "list" }, async () => reply("studio-1"));
server.registerTool("submit_feedback", { description: "feedback" }, async () => reply("sent"));
server.registerTool("screen_capture", { description: "capture" }, async () => ({ content: [{ type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }] }));
server.registerTool("slow", { description: "slow" }, async () => {
  await new Promise((resolve) => setTimeout(resolve, 600));
  return reply("done");
});
server.registerTool("crash", { description: "crash" }, async () => process.exit(1));
server.registerTool("env", { description: "env" }, async () => reply(String(process.env.BRIDGE_TOKEN)));
await server.connect(new StdioServerTransport());
