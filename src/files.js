import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";

export const MAX_FILE_BYTES = 100 * 1024 * 1024;
const LINK_TTL_SECONDS = 15 * 60;

// No spaces, separators or leading dot: the name travels in a URL that remote-mcp-manager only
// forwards when it has none of them, and it can't climb out of the folder.
const NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}\.(rbxl|rbxlx|rbxm|rbxmx|lua|luau|png|jpg|jpeg)$/i;
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com\d|lpt\d)\./i;

export class FileError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export class FileStore {
  constructor(dir, secret) {
    this.dir = path.resolve(dir);
    this.secret = secret;
    fs.mkdirSync(this.dir, { recursive: true });
  }

  pathOf(name) {
    if (typeof name !== "string" || !NAME.test(name) || WINDOWS_DEVICE.test(name)) {
      throw new FileError(400, "Invalid file name: use letters, digits, - _ . and a .rbxl, .rbxlx, .rbxm, .rbxmx, .lua, .luau, .png or .jpg extension, without spaces");
    }
    return path.join(this.dir, name);
  }

  async list() {
    const files = [];
    for (const entry of await fsp.readdir(this.dir, { withFileTypes: true })) {
      if (!entry.isFile() || !NAME.test(entry.name)) continue;
      const stat = await fsp.stat(path.join(this.dir, entry.name));
      files.push({ name: entry.name, path: path.join(this.dir, entry.name), bytes: stat.size, modified: stat.mtime.toISOString() });
    }
    return files.sort((a, b) => b.modified.localeCompare(a.modified));
  }

  async create(name, content, overwrite = false) {
    const target = this.pathOf(name);
    try {
      await fsp.writeFile(target, content, { flag: overwrite ? "w" : "wx" });
    } catch (err) {
      if (err.code === "EEXIST") throw new FileError(409, `${name} already exists`);
      throw err;
    }
    return target;
  }

  signature(action, name, expires) {
    return crypto.createHmac("sha256", this.secret).update(`${action}\n${name}\n${expires}`).digest("base64url");
  }

  /** action: "download", "upload" (new files only) or "replace" (upload that may overwrite). */
  link(base, action, name) {
    this.pathOf(name);
    const expires = Math.floor(Date.now() / 1000) + LINK_TTL_SECONDS;
    const route = action === "download" ? "download" : "upload";
    const query = new URLSearchParams({ expires, sig: this.signature(action, name, expires) });
    if (action === "replace") query.set("replace", "1");
    return { url: `${base.replace(/\/+$/, "")}/${route}/${name}?${query}`, expiresAt: new Date(expires * 1000).toISOString() };
  }

  verify(action, name, query) {
    const expected = Buffer.from(this.signature(action, name, String(query.expires)));
    const provided = Buffer.from(String(query.sig ?? ""));
    const valid = expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
    if (!valid || !(Number(query.expires) > Date.now() / 1000)) throw new FileError(403, "Invalid or expired link");
  }

  async receive(name, stream, overwrite) {
    const target = this.pathOf(name);
    if (!overwrite && fs.existsSync(target)) throw new FileError(409, `${name} already exists`);
    const temporary = path.join(this.dir, `.${crypto.randomUUID()}.tmp`);
    let bytes = 0;
    const limit = new Transform({
      transform(chunk, _encoding, done) {
        bytes += chunk.length;
        done(bytes > MAX_FILE_BYTES ? new FileError(413, "File too large") : null, chunk);
      },
    });
    try {
      await pipeline(stream, limit, fs.createWriteStream(temporary));
      if (bytes === 0) throw new FileError(400, "Empty file");
      // link() fails if the target appeared meanwhile; rename() would silently replace it.
      if (overwrite) await fsp.rename(temporary, target);
      else await fsp.link(temporary, target);
    } catch (err) {
      if (err.code === "EEXIST") throw new FileError(409, `${name} already exists`);
      throw err;
    } finally {
      await fsp.rm(temporary, { force: true });
    }
    return bytes;
  }
}
