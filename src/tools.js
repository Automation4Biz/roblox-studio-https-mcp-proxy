// Tools the bridge adds to Studio's own: they cover what Studio's MCP server can't do from a distance.
import { BASEPLATE_RBXLX } from "./template.js";

const text = (value) => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] });
const object = (properties = {}, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const NAME = { type: "string", description: "File name without spaces, e.g. 2027-01-11-obby.rbxlx" };
const readOnly = { readOnlyHint: true };

export function bridgeTools({ files, studio, upstream }) {
  const link = (action, name, filesBase) => {
    if (!filesBase) throw new Error("No public address for files: the gateway did not send one and PUBLIC_FILES_BASE is not set");
    return files.link(filesBase, action, name);
  };
  return [
    {
      name: "studio_status",
      description: "Whether Roblox Studio is running on the remote Windows machine and its MCP server answers. Does not open it.",
      inputSchema: object(),
      annotations: readOnly,
      handler: async () => {
        const status = { studioRunning: await studio.isStudioRunning(), filesFolder: files.dir };
        try {
          await (await upstream.client()).ping({ timeout: 10_000 });
          status.mcpServer = "ok";
        } catch (err) {
          status.mcpServer = err.message;
        }
        return text(status);
      },
    },
    {
      name: "studio_start",
      description: "Starts Roblox Studio on the remote machine if it is not running. Any call that needs Studio also does it.",
      inputSchema: object(),
      handler: async () => text(await studio.startStudio()),
    },
    {
      name: "studio_restart",
      description: "Kills Roblox Studio and starts it again. Every unsaved change in every open place is lost: only for a Studio that no longer answers.",
      inputSchema: object(),
      annotations: { destructiveHint: true },
      handler: async () => {
        await studio.killStudio();
        await upstream.close();
        return text(await studio.startStudio());
      },
    },
    {
      name: "desktop_screenshot",
      description: "Captures the whole Windows desktop. Use it when Studio does not answer, to see dialogs, updates or a login screen. For the 3D view use screen_capture.",
      inputSchema: object(),
      annotations: readOnly,
      handler: async () => ({ content: [{ type: "image", mimeType: "image/jpeg", data: await studio.desktopScreenshot() }] }),
    },
    {
      name: "place_file_list",
      description: "Lists the files in the remote machine's shared folder, with the absolute path that open_place needs.",
      inputSchema: object(),
      annotations: readOnly,
      handler: async () => text(await files.list()),
    },
    {
      name: "place_file_create",
      description: "Creates a new place file (.rbxlx) with a baseplate and a spawn. Then open_place with the returned path, build, and save_place writes back to it.",
      inputSchema: object({ name: NAME, overwrite: { type: "boolean", default: false } }, ["name"]),
      handler: async ({ name, overwrite }) => {
        if (!/\.rbxlx$/i.test(name ?? "")) throw new Error("The name must end in .rbxlx");
        return text({ path: await files.create(name, BASEPLATE_RBXLX, overwrite === true) });
      },
    },
    {
      name: "place_file_download_url",
      description: "Temporary link (15 minutes, no login) to download a file from the shared folder with a plain GET. Call save_place first.",
      inputSchema: object({ name: NAME }, ["name"]),
      annotations: readOnly,
      handler: async ({ name }, { filesBase }) => {
        if (!(await files.list()).some((file) => file.name === name)) throw new Error(`${name} does not exist; see place_file_list`);
        return text(link("download", name, filesBase));
      },
    },
    {
      name: "place_file_upload_url",
      description: "Temporary link (15 minutes, no login) to send a file to the shared folder with a plain PUT, e.g. curl -T game.rbxl '<url>'. Maximum 100 MB.",
      inputSchema: object({ name: NAME, overwrite: { type: "boolean", default: false } }, ["name"]),
      handler: async ({ name, overwrite }, { filesBase }) =>
        text({ ...link(overwrite === true ? "replace" : "upload", name, filesBase), path: files.pathOf(name) }),
    },
  ];
}
