import { test } from "node:test";
import assert from "node:assert/strict";
import { ProjectStore } from "../src/project/toolRegistry.js";

const plan = (...steps) => ({ title: "t", steps: steps.map(([op, args]) => ({ op, args })) });

test("demo flow: trim the opening shot, then close the gap", () => {
  const s = new ProjectStore();
  let r = s.runPlan(plan(["trim_end", { clip: "C1", seconds: 2 }]));
  assert.ok(r.ok);
  assert.equal(s.clips.find((c) => c.id === "C1").dur, 18);
  r = s.runPlan(plan(["move", { clip: "Product close-up", start: 18 }]));
  assert.ok(r.ok);
  assert.equal(s.duration(), 30);
  assert.equal(s.rev, 2);
});

test("a step that fails rolls back the whole plan", () => {
  const s = new ProjectStore();
  const before = structuredClone(s.clips);
  const r = s.runPlan(plan(["trim_end", { clip: "C1", seconds: 2 }], ["move", { clip: "C2", start: 5 }]));
  assert.equal(r.ok, false);
  assert.match(r.error, /overlap/);
  assert.deepEqual(s.clips, before);
  assert.equal(s.rev, 0);
});

test("unknown clips and actions are rejected", () => {
  const s = new ProjectStore();
  assert.match(s.runPlan(plan(["delete", { clip: "C9" }])).error, /No clip/);
  assert.match(s.runPlan(plan(["explode", { clip: "C1" }])).error, /Unsupported/);
  assert.match(s.runPlan(plan(["extend_end", { clip: "C3", seconds: 5 }])).error, /source media/);
});

test("add, split, close gaps", () => {
  const s = new ProjectStore();
  assert.ok(s.runPlan(plan(["add", { asset: "A4", track: "V1", start: 32 }])).ok);
  assert.ok(s.runPlan(plan(["split", { clip: "C1", at: 10 }])).ok);
  assert.equal(s.clips.filter((c) => c.track === "V1").length, 4);
  assert.match(s.runPlan(plan(["add", { asset: "A5", track: "V1", start: 0 }])).error, /audio track/);
});

test("undo and redo restore exact states", () => {
  const s = new ProjectStore();
  const start = structuredClone(s.clips);
  s.runPlan(plan(["delete", { clip: "C3" }]));
  assert.equal(s.clips.length, 2);
  assert.ok(s.undo());
  assert.deepEqual(s.clips, start);
  assert.ok(s.redo());
  assert.equal(s.clips.length, 2);
  assert.equal(s.undo() && s.undo(), null);
});

test("deleting is risky, trimming is not", () => {
  const s = new ProjectStore();
  assert.equal(s.isRisky(plan(["delete", { clip: "C1" }])), true);
  assert.equal(s.isRisky(plan(["trim_end", { clip: "C1", seconds: 1 }])), false);
});
