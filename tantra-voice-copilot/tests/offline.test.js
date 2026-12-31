import { test } from "node:test";
import assert from "node:assert/strict";
import { askOffline } from "../gateway/offline.js";
import { parseReply, userTurn } from "../gateway/prompt.js";
import { ProjectStore } from "../src/project/toolRegistry.js";

// The offline brain's plans must run cleanly through the real tool registry.
function say(store, text, mode = "copilot") {
  const reply = askOffline({ text, mode, project: store.snapshot() });
  if (reply.plan) {
    const r = store.runPlan(reply.plan);
    assert.ok(r.ok, `${text}: ${r.error}`);
  }
  return reply;
}

test("the demo session works end to end by voice", () => {
  const s = new ProjectStore();
  assert.match(say(s, "Explain about this project").display, /1920x1080/);
  const trim = say(s, "Can you trip the opening shot clip two seconds from the end");
  assert.match(trim.spoken, /Say apply or cancel/);
  assert.equal(s.clips.find((c) => c.id === "C1").dur, 18);
  say(s, "Please push the product close-up clip to close that gap with the opening shot", "autopilot");
  assert.equal(s.clips.find((c) => c.id === "C2").start, 18);
  say(s, "Add the city b-roll after the product close-up");
  assert.equal(s.clips.find((c) => c.name === "city broll").start, 30);
  assert.match(say(s, "Summarize what I did in this session").display, /Trim 2 s/);
});

test("assistant mode never returns a plan", () => {
  const s = new ProjectStore();
  assert.equal(say(s, "delete the voice over", "assistant").plan, null);
});

test("unclear target asks instead of guessing", () => {
  const s = new ProjectStore();
  const r = say(s, "trim it by 3 seconds");
  assert.equal(r.plan, null);
  assert.match(r.spoken, /Which clip/);
});

test("model replies are parsed even with a fence or a stray sentence", () => {
  const v = { spoken: "Hi", display: "Hi there", plan: null };
  assert.deepEqual(parseReply(JSON.stringify(v)), v);
  assert.deepEqual(parseReply("```json\n" + JSON.stringify(v) + "\n```"), v);
  assert.deepEqual(parseReply("Sure: " + JSON.stringify(v)), v);
  assert.throws(() => parseReply("no json here"), /JSON/);
});

test("model input explicitly identifies the JSON response format", () => {
  const message = userTurn({ mode: "assistant", project: {}, text: "Explain the project" });
  assert.match(message, /\bjson\b/i);
});
