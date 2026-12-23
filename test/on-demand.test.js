import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { OnDemandStudio } from "../src/on-demand.js";

const NO_PLACE = { id: "1", mode: "Unavailable", name: null, state: "Place is not open" };
const OPEN_PLACE = { id: "1", mode: "Edit", name: "obby.rbxlx", state: "Edit" };

/** A Studio that needs a few polls after starting before its MCP server sees it. */
function machine({ running = false, studios = [NO_PLACE], pollsUntilReady = 2, answer } = {}) {
  const state = { running, studios, events: [], polls: 0 };
  state.studio = {
    isStudioRunning: async () => state.running,
    startStudio: async () => {
      state.events.push("start");
      state.running = true;
      state.polls = 0;
      return "starting";
    },
    killStudio: async () => {
      await sleep(10);
      state.events.push("kill");
      state.running = false;
    },
  };
  state.upstream = {
    callTool: async ({ name }) => {
      assert.equal(name, "list_roblox_studios");
      const ready = state.running && ++state.polls > pollsUntilReady;
      return { content: [{ type: "text", text: answer ?? JSON.stringify({ studios: ready ? state.studios : [] }) }] };
    },
    close: async () => {},
  };
  return state;
}
const onDemand = (state, options = {}) => new OnDemandStudio({ ...state, idleMs: 40, startTimeoutMs: 500, pollMs: 2, ...options });

test("a call that needs Studio opens it and waits until it is ready", async () => {
  const state = machine();
  const demand = onDemand(state);
  assert.equal(await demand.use(async () => (state.events.push("call"), state.polls > 2), true), true);
  assert.deepEqual(state.events, ["start", "call"]);
  demand.stop();
});

test("simultaneous calls open Studio only once", async () => {
  const state = machine();
  const demand = onDemand(state);
  await Promise.all([1, 2, 3].map(() => demand.use(async () => {}, true)));
  assert.deepEqual(state.events, ["start"]);
  demand.stop();
});

test("a call that does not need Studio leaves it closed", async () => {
  const state = machine();
  const demand = onDemand(state);
  assert.equal(await demand.use(async () => "files", false), "files");
  assert.deepEqual(state.events, []);
  demand.stop();
});

test("gives up with an explanation when Studio never becomes ready", async () => {
  const demand = onDemand(machine({ pollsUntilReady: Infinity }), { startTimeoutMs: 20 });
  await assert.rejects(demand.use(async () => {}, true), /still starting/);
  demand.stop();
});

test("closes Studio once nobody has used it for a while", async () => {
  const state = machine({ running: true, pollsUntilReady: 0 });
  const demand = onDemand(state);
  await demand.use(async () => {}, true);
  await sleep(20);
  assert.deepEqual(state.events, []);
  await sleep(100);
  assert.deepEqual(state.events, ["kill"]);
  demand.stop();
});

test("closes a Studio that was open and never used", async () => {
  const state = machine({ running: true, pollsUntilReady: 0 });
  const demand = onDemand(state);
  await sleep(120);
  assert.deepEqual(state.events, ["kill"]);
  demand.stop();
});

for (const [why, options] of [
  ["a place is open", { studios: [OPEN_PLACE] }],
  ["one of several Studios has a place open", { studios: [NO_PLACE, OPEN_PLACE] }],
  ["no Studio reports its state", { studios: [] }],
  ["the answer is not understood", { answer: "something else" }],
]) {
  test(`never closes Studio when ${why}`, async () => {
    const state = machine({ running: true, pollsUntilReady: 0, ...options });
    const demand = onDemand(state);
    await sleep(120);
    assert.deepEqual(state.events, []);
    demand.stop();
  });
}

test("does not close Studio during a call longer than the idle time", async () => {
  const state = machine({ running: true, pollsUntilReady: 0 });
  const demand = onDemand(state);
  await demand.use(() => sleep(120), true);
  assert.deepEqual(state.events, []);
  demand.stop();
});

test("a call that arrives while Studio closes waits and opens it again", async () => {
  const state = machine({ running: true, pollsUntilReady: 0 });
  const demand = onDemand(state);
  const kill = state.studio.killStudio;
  let second;
  state.studio.killStudio = async () => {
    second = demand.use(async () => state.events.push("call"), true);
    await kill();
  };
  await sleep(120);
  await second;
  assert.deepEqual(state.events.slice(0, 3), ["kill", "start", "call"]);
  demand.stop();
});
