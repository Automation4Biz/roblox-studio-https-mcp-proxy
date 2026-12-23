import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createBridge } from "../src/bridge.js";
import { listen } from "../src/common.js";
import { FileStore } from "../src/files.js";
import { createGateway, filesBaseFrom } from "../src/gateway.js";
import { OnDemandStudio } from "../src/on-demand.js";
import { newestInVersions, waitForExit } from "../src/studio.js";
import { Upstream } from "../src/upstream.js";

const TOKEN = "t".repeat(64);
const CLIENT_TOKEN = "c".repeat(64);
const fake = fileURLToPath(new URL("fake-studio-mcp.js", import.meta.url));
process.env.BRIDGE_TOKEN = TOKEN;

let dir, files, upstream, bridge, gateway, bridgeUrl, gatewayUrl, client;
let command = { command: process.execPath, args: [fake] };
const studioCalls = [];
const studio = {
  isStudioRunning: async () => true,
  startStudio: async () => (studioCalls.push("start"), "starting"),
  killStudio: async () => void studioCalls.push("kill"),
  desktopScreenshot: async () => "AAAA",
};
const url = (server) => `http://127.0.0.1:${server.address().port}`;
const call = (name, args = {}) => client.callTool({ name, arguments: args });
const json = (result) => JSON.parse(result.content[0].text);

async function connect(base, token) {
  const c = new Client({ name: "test", version: "1" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  return c;
}

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-"));
  files = new FileStore(path.join(dir, "places"), TOKEN);
  upstream = new Upstream({ resolveCommand: () => command, cacheFile: path.join(dir, "cache.json") });
  bridge = await listen(createBridge({ token: TOKEN, files, upstream, studio, hiddenTools: ["submit_feedback"] }), 0, "127.0.0.1");
  bridgeUrl = url(bridge);
  // The links must point at the gateway, whose port is only known once it listens.
  const options = { bridgeUrl, bridgeToken: TOKEN, clientToken: CLIENT_TOKEN, keepAliveMs: 100 };
  const probe = await listen(createGateway(options), 0, "127.0.0.1");
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  gatewayUrl = `http://127.0.0.1:${port}`;
  gateway = await listen(createGateway({ ...options, filesBase: gatewayUrl }), port, "127.0.0.1");
  client = await connect(gatewayUrl, CLIENT_TOKEN);
});

after(async () => {
  await client?.close();
  await upstream.close();
  for (const server of [gateway, bridge]) {
    server?.closeAllConnections();
    server?.close();
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test("both ends refuse a missing or wrong token", async () => {
  for (const base of [gatewayUrl, bridgeUrl]) {
    for (const headers of [{}, { authorization: "Bearer nope" }]) {
      assert.equal((await fetch(`${base}/mcp`, { method: "POST", headers, body: "{}" })).status, 401);
    }
  }
  assert.equal((await fetch(`${bridgeUrl}/health`)).status, 401);
  assert.equal((await fetch(`${bridgeUrl}/health`, { headers: { authorization: `Bearer ${TOKEN}` } })).status, 200);
});

test("lists Studio's tools with the bridge's own, without the hidden ones", async () => {
  const names = (await client.listTools()).tools.map((tool) => tool.name);
  for (const name of ["list_roblox_studios", "screen_capture", "studio_status", "place_file_create"]) assert.ok(names.includes(name), name);
  assert.ok(!names.includes("submit_feedback"));
  assert.equal((await call("submit_feedback")).isError, true);
});

test("relays calls and images, and keeps the token from Studio", async () => {
  assert.equal((await call("list_roblox_studios")).content[0].text, "studio-1");
  assert.equal((await call("screen_capture")).content[0].mimeType, "image/png");
  assert.equal((await call("env")).content[0].text, "undefined");
  assert.equal(json(await call("studio_status")).mcpServer, "ok");
});

test("keeps a slow call's stream alive", async () => {
  const response = await fetch(`${gatewayUrl}/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${CLIENT_TOKEN}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "slow", arguments: {} } }),
  });
  const body = await response.text();
  assert.ok(body.split(": keepalive\n\n").length > 3, body);
  assert.match(body, /done/);
});

test("recovers after Studio's server dies, and lists the last known tools meanwhile", async () => {
  assert.equal((await call("crash")).isError, true);
  assert.equal((await call("list_roblox_studios")).content[0].text, "studio-1");

  await upstream.close();
  const working = command;
  command = { command: path.join(dir, "missing"), args: [] };
  assert.ok((await client.listTools()).tools.some((tool) => tool.name === "list_roblox_studios"));
  assert.equal((await call("list_roblox_studios")).isError, true);
  assert.notEqual(json(await call("studio_status")).mcpServer, "ok");
  command = working;
  assert.equal((await call("list_roblox_studios")).content[0].text, "studio-1");
});

test("restart kills Studio before starting it", async () => {
  await call("studio_restart");
  assert.deepEqual(studioCalls, ["kill", "start"]);
});

test("waits until Studio is gone, but not forever", async () => {
  let checks = 0;
  await waitForExit(async () => ++checks < 4, { intervalMs: 1 });
  assert.equal(checks, 4);
  await assert.rejects(waitForExit(async () => true, { timeoutMs: 20, intervalMs: 1 }), /did not close/);
});

test("with Studio closed, only the calls that need it open it", async () => {
  const events = [];
  let running = false;
  const closed = {
    ...studio,
    isStudioRunning: async () => running,
    startStudio: async () => {
      if (running) return "Studio was already running";
      events.push("start");
      running = true;
      return "starting";
    },
  };
  const asked = [];
  const fakeUpstream = {
    cachedTools: () => [{ name: "from_cache", inputSchema: { type: "object" } }],
    listTools: async () => (asked.push("list"), []),
    client: async () => ({ ping: async () => ({}) }),
    callTool: async ({ name }) => {
      if (name !== "list_roblox_studios") assert.ok(running);
      return { content: [{ type: "text", text: name === "list_roblox_studios" ? '{"studios":[{"state":"Place is not open"}]}' : name }] };
    },
  };
  const onDemand = new OnDemandStudio({ studio: closed, upstream: fakeUpstream, idleMs: 60_000, pollMs: 1 });
  const server = await listen(createBridge({ token: TOKEN, files, upstream: fakeUpstream, studio: closed, onDemand }), 0, "127.0.0.1");
  const c = await connect(url(server), TOKEN);
  try {
    assert.ok((await c.listTools()).tools.some((tool) => tool.name === "from_cache"));
    assert.deepEqual(asked, []);
    assert.equal(json(await c.callTool({ name: "studio_status" })).studioRunning, false);
    await c.callTool({ name: "place_file_list" });
    assert.deepEqual(events, []);
    assert.equal((await c.callTool({ name: "open_place" })).content[0].text, "open_place");
    assert.deepEqual(events, ["start"]);
    running = false;
    assert.notEqual((await c.callTool({ name: "studio_start" })).isError, true);
    assert.deepEqual(events, ["start", "start"]);
  } finally {
    await c.close();
    onDemand.stop();
    server.closeAllConnections();
    server.close();
  }
});

test("creates, downloads, uploads and replaces place files through signed links", async () => {
  const created = json(await call("place_file_create", { name: "obby.rbxlx" }));
  assert.equal(created.path, path.join(files.dir, "obby.rbxlx"));
  assert.equal((await call("place_file_create", { name: "obby.rbxlx" })).isError, true);

  const { url: download } = json(await call("place_file_download_url", { name: "obby.rbxlx" }));
  const response = await fetch(download);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-disposition"), /attachment/);
  assert.match(await response.text(), /SpawnLocation/);
  assert.equal((await fetch(download.replace("obby", "otro"))).status, 403);
  assert.equal((await fetch(download.replace(/expires=\d+/, "expires=9999999999"))).status, 403);

  const data = Buffer.alloc(3_000_000, 7);
  const { url: upload } = json(await call("place_file_upload_url", { name: "base.rbxl" }));
  assert.equal((await fetch(upload, { method: "PUT", body: data })).status, 201);
  assert.deepEqual(fs.readFileSync(path.join(files.dir, "base.rbxl")), data);
  assert.equal((await fetch(upload, { method: "PUT", body: "again" })).status, 409);
  assert.equal((await fetch(`${upload}&replace=1`, { method: "PUT", body: "again" })).status, 403);
  const { url: replace } = json(await call("place_file_upload_url", { name: "base.rbxl", overwrite: true }));
  assert.equal((await fetch(replace, { method: "PUT", body: "new" })).status, 201);
  assert.deepEqual(json(await call("place_file_list")).map((file) => file.name).sort(), ["base.rbxl", "obby.rbxlx"]);
});

test("refuses unsafe names and expired links", () => {
  for (const name of ["../x.rbxl", "a/b.rbxl", "a\\b.rbxl", ".x.rbxl", "x.exe", "con.rbxl", "con espacio.rbxl", ""]) assert.throws(() => files.pathOf(name), name);
  const expired = Math.floor(Date.now() / 1000) - 1;
  assert.throws(() => files.verify("download", "x.rbxl", { expires: expired, sig: files.signature("download", "x.rbxl", expired) }), /expired/);
});

test("says so when the Windows machine is off", async () => {
  const lonely = await listen(createGateway({ bridgeUrl: "http://127.0.0.1:1", bridgeToken: TOKEN }), 0, "127.0.0.1");
  const response = await fetch(`${url(lonely)}/mcp`, { method: "POST", body: "{}" });
  assert.equal(response.status, 502);
  assert.match(await response.text(), /does not answer/);
  lonely.close();
});

test("derives the files address from the manager's and finds the newest Studio", () => {
  assert.equal(filesBaseFrom("https://mcp.example.com/mcp/roblox-studio"), "https://mcp.example.com/files/roblox-studio");
  const versions = path.join(dir, "Versions");
  for (const [name, age] of [["version-a", 100], ["version-b", 10]]) {
    fs.mkdirSync(path.join(versions, name), { recursive: true });
    fs.writeFileSync(path.join(versions, name, "StudioMCP.exe"), "");
    fs.utimesSync(path.join(versions, name, "StudioMCP.exe"), Date.now() / 1000 - age, Date.now() / 1000 - age);
  }
  assert.equal(newestInVersions("StudioMCP.exe", versions), path.join(versions, "version-b", "StudioMCP.exe"));
  assert.equal(newestInVersions("StudioMCP.exe", path.join(dir, "none")), undefined);
});
