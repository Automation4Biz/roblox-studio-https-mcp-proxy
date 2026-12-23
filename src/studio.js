// Everything that touches the Windows desktop: finding, starting and killing Studio, and taking a screenshot.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const STUDIO_EXE = "RobloxStudioBeta.exe";
const robloxDir = () => path.join(process.env.LOCALAPPDATA ?? "", "Roblox");

/** Newest copy of `file` among the installed Studio versions (Roblox keeps one folder per version). */
export function newestInVersions(file, dir = path.join(robloxDir(), "Versions")) {
  if (!fs.existsSync(dir)) return undefined;
  return fs.readdirSync(dir)
    .map((version) => path.join(dir, version, file))
    .filter((candidate) => fs.existsSync(candidate))
    .map((candidate) => ({ candidate, time: fs.statSync(candidate).mtimeMs }))
    .sort((a, b) => b.time - a.time)[0]?.candidate;
}

/** Command that starts Studio's stdio MCP server, resolved each time because updates move it. */
export function studioMcpCommand() {
  if (process.env.STUDIO_MCP_COMMAND) {
    const [command, ...args] = JSON.parse(process.env.STUDIO_MCP_COMMAND);
    return { command, args };
  }
  const launcher = path.join(robloxDir(), "mcp.bat");
  if (fs.existsSync(launcher)) return { command: "cmd.exe", args: ["/c", launcher] };
  const exe = newestInVersions("StudioMCP.exe");
  if (exe) return { command: exe, args: [] };
  throw new Error("Roblox Studio's MCP server was not found. Install Studio and turn on Assistant > ... > Manage MCP Servers > Enable Studio as MCP server");
}

export async function isStudioRunning() {
  if (process.platform !== "win32") return false;
  const { stdout } = await run("tasklist.exe", ["/FI", `IMAGENAME eq ${STUDIO_EXE}`, "/FO", "CSV", "/NH"]);
  return stdout.toLowerCase().includes(STUDIO_EXE.toLowerCase());
}

export async function startStudio() {
  if (await isStudioRunning()) return "Studio was already running";
  const exe = newestInVersions(STUDIO_EXE);
  if (!exe) throw new Error("Roblox Studio is not installed for this Windows user");
  await new Promise((resolve, reject) => {
    const child = spawn(exe, [], { detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
  return "Studio is starting; it can take a minute. Check with studio_status and list_roblox_studios";
}

export async function killStudio() {
  if (await isStudioRunning()) await run("taskkill.exe", ["/F", "/T", "/IM", STUDIO_EXE]);
}

export async function desktopScreenshot() {
  if (process.platform !== "win32") throw new Error("Only available on Windows");
  const script = fileURLToPath(new URL("../windows/screenshot.ps1", import.meta.url));
  const file = path.join(os.tmpdir(), `desktop-${process.pid}-${Date.now()}.jpg`);
  try {
    await run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, "-Path", file], { timeout: 30_000 });
    return fs.readFileSync(file).toString("base64");
  } finally {
    fs.rmSync(file, { force: true });
  }
}
