// Opens Studio when a call needs it and closes it when nobody does: idle, it takes several CPU cores without a GPU.
import { setTimeout as sleep } from "node:timers/promises";

const LIST_TIMEOUT_MS = 30_000;

export class OnDemandStudio {
  #active = 0;
  #closing;
  #starting;
  #timer;
  #stopped = false;

  constructor({ studio, upstream, idleMs, startTimeoutMs = 120_000, pollMs = 1_000 }) {
    Object.assign(this, { studio, upstream, idleMs, startTimeoutMs, pollMs });
    this.#arm();
  }

  /** Runs `call` with Studio kept open, opening it first if the call needs it. */
  async use(call, needsStudio) {
    // Counted before any wait, so an idle check can't start from here on; one already running is waited for.
    this.#active++;
    try {
      await this.#closing;
      if (needsStudio) await this.open();
      return await call();
    } finally {
      this.#active--;
      this.#arm();
    }
  }

  /** Shared by simultaneous calls. Resolves when Studio's MCP server sees the Studio that was opened. */
  open() {
    this.#starting ??= this.#open().finally(() => {
      this.#starting = undefined;
    });
    return this.#starting;
  }

  stop() {
    this.#stopped = true;
    clearTimeout(this.#timer);
  }

  async #open() {
    if (await this.studio.isStudioRunning()) return;
    console.log("opening Studio for a call");
    await this.studio.startStudio();
    const deadline = Date.now() + this.startTimeoutMs;
    while (!(await this.#studios())?.length) {
      if (Date.now() > deadline) throw new Error("Studio is still starting. Try again in a minute; desktop_screenshot shows what it is doing");
      await sleep(this.pollMs);
    }
  }

  /** The Studios that MCP sees, or undefined if it does not answer something known. */
  async #studios() {
    try {
      const result = await this.upstream.callTool({ name: "list_roblox_studios", arguments: {} }, AbortSignal.timeout(LIST_TIMEOUT_MS));
      const { studios } = JSON.parse(result.content[0].text);
      return Array.isArray(studios) ? studios : undefined;
    } catch {
      return undefined;
    }
  }

  #arm() {
    clearTimeout(this.#timer);
    if (this.#stopped) return;
    this.#timer = setTimeout(() => {
      if (this.#active > 0) return; // The end of that call arms it again.
      this.#closing = this.#closeIfUnused()
        .catch((err) => console.error("closing idle Studio:", err.message))
        .finally(() => {
          this.#closing = undefined;
          if (this.#active === 0) this.#arm();
        });
    }, this.idleMs);
    this.#timer.unref();
  }

  // Killing Studio loses unsaved changes, so only when every Studio says that it has no place open.
  async #closeIfUnused() {
    if (this.#starting || !(await this.studio.isStudioRunning())) return;
    const studios = await this.#studios();
    if (!studios?.length || !studios.every((one) => one.state === "Place is not open")) return;
    await this.studio.killStudio();
    console.log("closed idle Studio");
  }
}
