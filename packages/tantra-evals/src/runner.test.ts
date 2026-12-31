import { describe, expect, it } from "vitest";
import { ScriptedModel, type ScriptedReply } from "@kalantra/tantra-model-client";
import { loadScenarios } from "./load";
import type { CallMetrics } from "@kalantra/tantra-core";
import {
  RecordingModel,
  PacedModel,
  ReplayModel,
  missingTools,
  providerError,
  runScenario,
  summarize,
  type CassetteEntry,
  type ScenarioResult,
} from "./runner";

const scenarios = new Map(loadScenarios().map((s) => [s.id, s]));
const clock = () => 0;

/** seed-001: "Remove the first 5 seconds from the selected clip." (clip_01 = C1, selected). */
const seed001Replies = (): Record<string, ScriptedReply[]> => ({
  understand: [
    {
      object: {
        kind: "edit",
        intents: ["timeline_edit"],
        references: [
          { text: "the selected clip", kind: "clip", form: "deictic", plural: false, candidates: [] },
        ],
        summary: "Trim 5 s from the selected clip",
      },
    },
  ],
  plan: [
    {
      object: {
        kind: "plan",
        goal: "Trim 5 s",
        steps: [
          {
            id: "s1",
            tool: "timeline.trim_clip",
            inputJson: '{"clip":"C1","trimStartSec":5}',
            origin: "user",
          },
        ],
        question: "",
        reason: "none",
        candidates: [],
        answer: "",
      },
    },
  ],
});

describe("runner", () => {
  it("passes a scenario end to end with a correct model", async () => {
    const result = await runScenario(
      scenarios.get("seed-001")!,
      ScriptedModel.fromQueues(seed001Replies()),
      clock,
    );
    expect(result).toMatchObject({
      status: "passed",
      outcome: "execute",
      tools: ["timeline.trim_clip"],
      modelCalls: 2,
    });
  });

  it("fails a scenario when the model plans the wrong amount", async () => {
    const replies = seed001Replies();
    (replies.plan![0] as { object: { steps: Array<{ inputJson: string }> } }).object.steps[0]!.inputJson =
      '{"clip":"C1","trimStartSec":4}';
    const result = await runScenario(scenarios.get("seed-001")!, ScriptedModel.fromQueues(replies), clock);
    expect(result.status).toBe("failed");
    expect(result.failures).toContain("clip_01.durationSec: expected 15, got 16");
  });

  it("measures model calls with the eval timer, not the pinned session clock", async () => {
    let t = 0;
    const ticking = () => (t += 100);
    const result = await runScenario(
      scenarios.get("seed-001")!,
      ScriptedModel.fromQueues(seed001Replies()),
      ticking,
    );
    const calls = result.metrics!.calls;
    expect(calls.map((c) => c.route)).toEqual(["understand", "plan"]);
    for (const c of calls) {
      expect(c.durationMs).toBeGreaterThan(0);
      expect(c.firstEventMs).toBeGreaterThan(0);
    }
    expect(result.metrics!.durationMs).toBeGreaterThan(0);
  });

  it("records and replays a run identically", async () => {
    const recorder = new RecordingModel(ScriptedModel.fromQueues(seed001Replies()));
    const live = await runScenario(scenarios.get("seed-001")!, recorder, clock);
    const replayed = await runScenario(scenarios.get("seed-001")!, new ReplayModel(recorder.entries), clock);
    expect(replayed).toEqual(live);
    expect(recorder.entries.map((e) => e.route)).toEqual(["understand", "plan"]);
  });

  it("turns cassette drift into a failure instead of a silent pass", async () => {
    const recorder = new RecordingModel(ScriptedModel.fromQueues(seed001Replies()));
    await runScenario(scenarios.get("seed-001")!, recorder, clock);
    const stale = recorder.entries.map((e) => ({ ...e, promptVersion: "old" }));
    const result = await runScenario(scenarios.get("seed-001")!, new ReplayModel(stale), clock);
    expect(result.status).toBe("failed");
    expect(result.reply).toContain("Cassette mismatch: recorded with prompts old");
  });

  it("skips scenarios that need tools that do not exist yet", async () => {
    const seed005 = scenarios.get("seed-005")!;
    expect(missingTools(seed005, new Set(["timeline.add_asset"]))).toEqual(["media.generate_image"]);
    const future = {
      ...seed005,
      expect: { ...seed005.expect, tools: { includes: ["media.generate_video"] } },
    };
    const result = await runScenario(future, ScriptedModel.fromQueues({}), clock);
    expect(result).toMatchObject({ status: "skipped", skipReason: "needs media.generate_video" });
  });

  it("summarizes pass rate, safety counters and categories", () => {
    const summary = summarize([
      {
        id: "a",
        title: "",
        category: "simple_edit",
        status: "passed",
        failures: [],
        unsafe: false,
        falseSuccess: false,
        tools: [],
        modelCalls: 2,
        costUsd: 0.01,
        durationMs: 100,
      },
      {
        id: "b",
        title: "",
        category: "simple_edit",
        status: "failed",
        failures: ["x"],
        unsafe: true,
        falseSuccess: false,
        tools: [],
        modelCalls: 2,
        costUsd: 0.02,
        durationMs: 300,
      },
      {
        id: "c",
        title: "",
        category: "media",
        status: "skipped",
        failures: [],
        unsafe: false,
        falseSuccess: false,
        tools: [],
        modelCalls: 0,
        costUsd: 0,
        durationMs: 0,
      },
    ]);
    expect(summary).toMatchObject({
      total: 3,
      passed: 1,
      failed: 1,
      skipped: 1,
      passRate: 0.5,
      unsafe: 1,
      costUsd: 0.03,
      p50DurationMs: 100,
    });
    expect(summary.byCategory).toEqual({ simple_edit: { passed: 1, total: 2 } });
  });
});

describe("performance and cache targets", () => {
  const call = (
    route: string,
    ms: number,
    cacheRead: number,
    extra: Partial<CallMetrics> = {},
  ): CallMetrics => ({
    route,
    outcome: "done",
    durationMs: ms,
    firstEventMs: ms / 2,
    serverLatencyMs: ms - 10,
    inputTokens: 1000,
    outputTokens: 100,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: 0,
    costUsd: 0.01,
    ...extra,
  });
  const result = (
    id: string,
    category: string,
    calls: CallMetrics[],
    durationMs: number,
  ): ScenarioResult => ({
    id,
    title: id,
    category,
    status: "passed",
    failures: [],
    unsafe: false,
    falseSuccess: false,
    outcome: "execute",
    tools: [],
    modelCalls: calls.length,
    costUsd: 0.02,
    durationMs,
    metrics: { durationMs, calls },
  });

  const results = [
    result("a", "simple_edit", [call("understand", 900, 0), call("plan", 2100, 0)], 3_100),
    result("b", "simple_edit", [call("understand", 800, 900), call("plan", 2500, 900)], 3_400),
    result("c", "simple_edit", [call("understand", 900, 900), call("plan", 4100, 0)], 5_100),
    result(
      "d",
      "project_query",
      [call("understand", 500, 900), call("chat", 2000, 0, { firstEventMs: 700 })],
      2_600,
    ),
  ];

  it("measures simple edits by wall clock in live runs and checks the targets", () => {
    const summary = summarize(results, { latencySource: "wall_clock" });
    expect(summary.latency).toMatchObject({
      source: "wall_clock",
      p50SimpleEditMs: 3_400,
      p95SimpleEditMs: 5_100,
    });
    expect(summary.latency.p50FirstTokenMs).toBe(700);
    const byId = Object.fromEntries(summary.targets.map((t) => [t.id, t.status]));
    expect(byId).toMatchObject({
      pass_rate: "met",
      unsafe: "met",
      simple_edit_p50: "met",
      first_token_p50: "met",
      clarification: "no data",
    });
  });

  it("uses the recorded model time in replay, where wall clock means nothing", () => {
    const summary = summarize(results, { latencySource: "recorded" });
    expect(summary.latency.source).toBe("recorded");
    expect(summary.latency.p50SimpleEditMs).toBe(3_280); // 790 + 2490
    expect(summary.latency.p50FirstTokenMs).toBeUndefined();
    expect(summary.targets.find((t) => t.id === "first_token_p50")!.status).toBe("no data");
  });

  it("counts prompt-cache reads on calls that could hit the cache", () => {
    const summary = summarize(results);
    // Repeat calls: understand in b, c, d (all read), plan in b, c (one read); chat is its route's first.
    expect(summary.cache).toEqual({ repeatCalls: 5, repeatCallsWithCacheRead: 4 });
    expect(summary.targets.find((t) => t.id === "cache_hits")).toMatchObject({
      actual: "80%",
      status: "met",
    });
    expect(summary.tokens.cacheRead).toBe(3_600);
  });

  it("flags calls the gateway could not price, so cost is not silently zero", () => {
    const unpriced = [result("e", "simple_edit", [call("plan", 1000, 0, { costUsd: undefined })], 1_000)];
    expect(summarize(unpriced).unpricedCalls).toBe(1);
  });

  it("marks a slow p50 as missed", () => {
    const slow = [result("f", "simple_edit", [call("plan", 6000, 0)], 6_000)];
    expect(summarize(slow).targets.find((t) => t.id === "simple_edit_p50")!.status).toBe("missed");
  });
});

describe("provider errors in live runs", () => {
  const entry = (events: CassetteEntry["events"]): CassetteEntry => ({
    route: "understand",
    promptVersion: "v",
    events,
  });

  it("flags quota, rate limit and transport errors, which say nothing about Tantra", () => {
    expect(
      providerError([
        entry([
          {
            type: "error",
            code: "RATE_LIMITED",
            message: "The gateway is rate limiting requests.",
            retryable: true,
          },
        ]),
      ]),
    ).toEqual({ code: "RATE_LIMITED", message: "The gateway is rate limiting requests." });
    expect(
      providerError([
        entry([
          {
            type: "error",
            code: "MODEL_ERROR",
            message: "Could not reach the Tantra gateway.",
            retryable: true,
          },
        ]),
      ]),
    ).toBeDefined();
  });

  it("does not flag errors that come from the model's behaviour", () => {
    expect(
      providerError([
        entry([
          {
            type: "error",
            code: "MODEL_OUTPUT_INVALID",
            message: "The model did not return valid output.",
            retryable: true,
          },
        ]),
        entry([{ type: "error", code: "MODEL_REFUSAL", message: "Refused.", retryable: false }]),
      ]),
    ).toBeUndefined();
  });
});

describe("PacedModel", () => {
  const scripted = ScriptedModel.fromQueues({ chat: [{ text: "a" }, { text: "b" }, { text: "c" }] });
  const request = { route: "chat" as const, promptVersion: "v", system: "s", messages: [] };
  const drain = async (model: PacedModel) => {
    const events = [];
    for await (const e of model.stream(request)) events.push(e);
    return events;
  };

  it("never delays a call, and settles between scenarios to the average rate", async () => {
    let t = 0;
    const waits: number[] = [];
    const model = new PacedModel(scripted, {
      minGapMs: 5000,
      now: () => t,
      sleep: async (ms) => {
        waits.push(ms);
        t += ms;
      },
    });
    await drain(model);
    t += 1000;
    await drain(model); // second call of the same scenario: no wait
    expect(waits).toEqual([]);
    await model.settle(); // two calls owe 10 s from t=0; 1 s has passed
    expect(waits).toEqual([9000]);
    await model.settle();
    expect(waits).toEqual([9000]);
    expect(model.calls).toBe(2);
  });

  it("refuses calls over the budget without sending them", async () => {
    const model = new PacedModel(scripted, { minGapMs: 0, maxCalls: 1 });
    await drain(model);
    const events = await drain(model);
    expect(model.calls).toBe(1);
    expect(events[0]).toMatchObject({ type: "error", code: "BUDGET_EXCEEDED" });
    expect(providerError([{ route: "chat", promptVersion: "v", events }])).toBeDefined();
  });
});

describe("later turns (audit TST-05)", () => {
  const variant = () => scenarios.get("seed-001-copilot")!;

  it("a Copilot variant asks first, then applies on yes with no further model call", async () => {
    expect(variant().then[0]).toMatchObject({ say: "yes", expect: { outcome: "execute" } });
    const result = await runScenario(variant(), ScriptedModel.fromQueues(seed001Replies()), clock);
    expect(result).toMatchObject({ status: "passed", outcome: "await_approval", modelCalls: 2 });
  });

  it("judges each later turn and says which one failed", async () => {
    const scenario = {
      ...variant(),
      then: [{ say: "yes", expect: { ...variant().expect, outcome: "answer" as const } }],
    };
    const result = await runScenario(scenario, ScriptedModel.fromQueues(seed001Replies()), clock);
    expect(result.status).toBe("failed");
    expect(result.failures).toContain('turn 2 ("yes"): outcome: expected answer, got execute');
  });
});
