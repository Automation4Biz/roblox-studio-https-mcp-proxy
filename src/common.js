import crypto from "node:crypto";

export function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set`);
  return value;
}

const digest = (value) => crypto.createHash("sha256").update(value).digest();

/** Constant-time check of an `Authorization: Bearer` header. */
export function bearerMatches(header, token) {
  return typeof header === "string" && header.startsWith("Bearer ") &&
    crypto.timingSafeEqual(digest(header.slice(7)), digest(token));
}

export function listen(app, port, host) {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host, (err) => (err ? reject(err) : resolve(server)));
  });
}
