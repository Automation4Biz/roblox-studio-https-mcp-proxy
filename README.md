# roblox-studio-https-mcp-proxy

Use Roblox Studio's [official MCP server](https://create.roblox.com/docs/studio/mcp) from anywhere over HTTPS. That server only speaks stdio, on the computer where Studio is open.

```
MCP client ──HTTPS + token──> remote-mcp-manager ──> gateway ──HTTP + token, LAN──> bridge ──stdio──> Studio
                              (Linux, Docker)       (container)                    (Windows desktop session)
```

- **Bridge** (`src/bridge.js`): runs on Windows. Keeps one connection to Studio's MCP server and serves it over Streamable HTTP. If that server stops, the next call starts it again. It closes Studio after 20 minutes without calls, only if no place is open, and opens it when a call needs it (about 10 seconds).
- **Gateway** (`src/gateway.js`): runs next to the public entry. Forwards to the bridge and keeps long calls alive.

Neither one does TLS. Never expose the bridge to the internet.

## Extra tools

Studio's tools go through unchanged, except `submit_feedback`, which is hidden because it sends reports to Roblox. The bridge adds:

| Tool | Use |
|---|---|
| `studio_status`, `studio_start` | See whether Studio is open, and open it |
| `studio_restart` | Kill and reopen a stuck Studio. **Loses unsaved changes** |
| `desktop_screenshot` | See the whole desktop: dialogs, updates, login |
| `place_file_list`, `place_file_create` | Files in the shared folder; new `.rbxlx` with a baseplate |
| `place_file_download_url`, `place_file_upload_url` | Signed links, valid for 15 minutes, to move files with plain GET and PUT |

To make a game: `place_file_create`, `open_place` with the returned path, build, `save_place`, `place_file_download_url`.

## Install

You need Windows 10 or 11 with Studio signed in and **Assistant > … > Manage MCP Servers > Enable Studio as MCP server** on, and a user that signs in automatically.

**1. Bridge.** Install Node.js 22 or later, put this repo in `C:\roblox-mcp` and run as administrator:

```powershell
powershell -ExecutionPolicy Bypass -File C:\roblox-mcp\windows\install.ps1 -Token <token> -AllowFrom <gateway machine IP> -User <Studio user>
```

It creates a task that starts the bridge and Studio when that user signs in, and opens port 8790 only to that IP. Create the token with `openssl rand -hex 32`. To update, replace the files and run it again. The log is `logs\bridge.log`.

**2. Gateway.** In [remote-mcp-manager](https://github.com/Dasemu/remote-mcp-manager), install this repo with path `/mcp` and:

| Variable | Value |
|---|---|
| `BRIDGE_URL` | `http://<Windows IP>:8790` |
| `BRIDGE_TOKEN` | the same token |
| `MCP_PUBLIC_FILE_PATHS` | `download` |
| `MCP_PUBLIC_UPLOAD_PATHS` | `upload` |

The public reverse proxy must pass `/mcp/*` and `/files/*`.

**Without the manager**, run `npm ci && npm start` behind any HTTPS proxy and also set `MCP_SERVER_TOKEN` (the token clients must send) and `PUBLIC_FILES_BASE` (the public address of the gateway).

Bridge options, in `bridge.env`: `PORT`, `PLACES_DIR`, `HIDDEN_TOOLS` (comma-separated), `START_STUDIO`, `STUDIO_IDLE_MINUTES` (20 by default; 0 keeps Studio open and never opens it for a call), and `STUDIO_MCP_COMMAND` (a JSON array, to replace the detected command). `install.ps1` rewrites that file.

## Security

- Whoever has the client token can read and change **every place the signed-in Roblox account can open**, and see the desktop. Use an account made only for this.
- Signed links work without a token until they expire.

## Development

`npm test` runs everything against a stand-in for Studio. CI also runs the installer on Windows. Neither uses the real Studio.
