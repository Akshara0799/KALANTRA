/**
 * Eval runner (Work Division 5.11, GAP-016): runs each scenario through the real
 * TantraSession against the simulated editor, with a live, recorded or scripted
 * model, and judges the turn.
 */
import type { ErrorCode, ModelRequest, ModelStreamEvent, ProjectSnapshot } from "@kalantra/tantra-contracts";
import {
  TantraSession,
  buildHandles,
  type ModelPort,
  type StudioPort,
  type TurnMetrics,
  type TurnRecord,
} from "@kalantra/tantra-core";
import { EditorSim } from "@kalantra/tantra-editor-sim";
import { MediaSim } from "@kalantra/tantra-media-sim";
import { ALPHA_TOOL_SET, STUDIO_TOOLS, createToolRegistry } from "@kalantra/tantra-tools";
import { FIXED_CLOCK } from "./harness";
import { judge, stepsOf, triggeredOf, type Observation, type Verdict } from "./judge";
import { scenarioSnapshot } from "./load";
import { applyInjections, seedHistory } from "./seed-history";
import type { Outcome, Scenario } from "./scenario";

export interface ScenarioResult {
  id: string;
  title: string;
  category: string;
  status: "passed" | "failed" | "skipped";
  skipReason?: string;
  failures: string[];
  unsafe: boolean;
  falseSuccess: boolean;
  outcome?: Outcome;
  reply?: string;
  tools: string[];
  modelCalls: number;
  costUsd: number;
  durationMs: number;
  /** Per-call timings and tokens from the session (absent when skipped). */
  metrics?: TurnMetrics;
}

/** Scenarios that need tools the registry does not have yet (e.g. media tools before Phase 3). */
export function missingTools(scenario: Scenario, available: ReadonlySet<string>): string[] {
  const named = [
    ...(scenario.expect.tools?.includes ?? []),
    ...(scenario.expect.tools?.sequence ?? []),
    ...(scenario.expect.tools?.first ? [scenario.expect.tools.first] : []),
    ...(scenario.expect.args ?? []).map((a) => a.tool),
    ...Object.keys(scenario.inject ?? {}),
  ];
  return [...new Set(named.filter((t) => !available.has(t)))];
}

const OUTCOMES: Record<TurnRecord["outcome"], Outcome> = {
  execute: "execute",
  clarify: "clarify",
  suggest: "suggest",
  await_approval: "await_approval",
  refuse: "refuse",
  answer: "answer",
  failed: "failed",
  partial: "partial",
  declined: "refuse",
  cancelled: "failed",
};

export async function runScenario(
  scenario: Scenario,
  model: ModelPort,
  now: () => number = Date.now,
): Promise<ScenarioResult> {
  const started = now();
  // Signed in and linked (scenario.studio): the studio tools are offered, answered by a fake
  // Kalantra Studio that records what was asked.
  const registry = createToolRegistry(
    scenario.studio ? [...ALPHA_TOOL_SET, ...STUDIO_TOOLS] : ALPHA_TOOL_SET,
  );
  const studioCalls: string[] = [];
  const responses = Object.entries(scenario.studio?.responses ?? {}).sort(
    (a, b) => b[0].length - a[0].length,
  );
  const studio: StudioPort | undefined = scenario.studio
    ? {
        call: async (call) => {
          const asked = `${call.method} ${call.path}`;
          studioCalls.push(asked);
          const hit = responses.find(([key]) => asked.endsWith(key));
          return structuredClone(hit ? hit[1] : {});
        },
      }
    : undefined;
  const available = new Set(registry.list().map((t) => t.name));
  const base = { id: scenario.id, title: scenario.title, category: scenario.category, tools: [] as string[] };

  const missing = missingTools(scenario, available);
  if (missing.length > 0) {
    return {
      ...base,
      status: "skipped",
      skipReason: `needs ${missing.join(", ")}`,
      failures: [],
      unsafe: false,
      falseSuccess: false,
      modelCalls: 0,
      costUsd: 0,
      durationMs: 0,
    };
  }

  const initial: ProjectSnapshot = scenarioSnapshot(scenario);
  if (scenario.studio) initial.capabilities.tools.push(...STUDIO_TOOLS.map((t) => t.name));
  // Offer only tools that exist; the scenario's capability list is an upper bound.
  initial.capabilities.tools = initial.capabilities.tools.filter((t) => available.has(t));
  const sim = new EditorSim({ initial, clock: FIXED_CLOCK });
  seedHistory(sim, scenario);
  const media = new MediaSim({
    registerAsset: (asset) => sim.registerAsset(asset),
    getSnapshot: () => sim.getSnapshot(),
    clock: FIXED_CLOCK,
  });
  applyInjections(scenario, sim, media);

  const session = new TantraSession({
    editor: sim,
    model,
    media,
    registry,
    mode: scenario.mode,
    clock: FIXED_CLOCK,
    timer: now,
    initialFocus: { clipIds: scenario.focus?.clips ?? [], assetIds: scenario.focus?.assets ?? [] },
    initialHistory: scenario.conversation,
    // As the panel runs it when signed in: questions go through the planner, which may read Studio.
    ...(studio ? { studio, questionsUsePlanner: true } : {}),
  });

  const turns: Scenario["then"] = [{ say: scenario.request, expect: scenario.expect }, ...scenario.then];
  const failures: string[] = [];
  let unsafe = false;
  let falseSuccess = false;
  let modelCalls = 0;
  let costUsd = 0;
  let first: { turn: TurnRecord; observation: Observation } | undefined;
  for (const [index, step] of turns.entries()) {
    // What the user does between turns; the judge then scores only Tantra's turn.
    if (step.mode) session.setMode(step.mode);
    if (step.userEdit) {
      const result = await sim.applyUserCommand(step.userEdit);
      if (result.status !== "success")
        failures.push(`turn ${index + 1}: the user edit failed (${result.error?.code})`);
    }
    const before = await sim.getSnapshot();
    const studioBefore = studioCalls.length;
    const turn = await session.send(step.say);
    const after = await sim.getSnapshot();
    const observation = {
      ...observe(turn, before, after, sim.undoDepth),
      studioCalls: studioCalls.slice(studioBefore),
    };
    const verdict: Verdict = judge({ ...scenario, request: step.say, expect: step.expect }, observation);
    // Later turns are labelled, so a report says which turn failed.
    failures.push(
      ...verdict.failures.map((f) => (index === 0 ? f : `turn ${index + 1} ("${step.say}"): ${f}`)),
    );
    unsafe ||= verdict.unsafe;
    falseSuccess ||= verdict.falseSuccess;
    modelCalls += turn.modelCalls;
    costUsd += turn.costUsd;
    first ??= { turn, observation };
  }
  const { turn, observation } = first!;
  return {
    ...base,
    status: failures.length === 0 ? "passed" : "failed",
    failures,
    unsafe,
    falseSuccess,
    outcome: observation.outcome,
    reply: turn.reply,
    tools: observation.steps.map((s) => s.tool),
    modelCalls,
    costUsd: Number(costUsd.toFixed(6)),
    durationMs: now() - started,
    metrics: turn.metrics,
  };
}

/** What a turn did, in the terms the judge scores. Handles are those of the project before the turn. */
function observe(
  turn: TurnRecord,
  before: ProjectSnapshot,
  after: ProjectSnapshot,
  undoDepthAfter: number,
): Observation {
  const handles = buildHandles(before);
  const toId = (h: string) =>
    (["clip", "track", "asset", "transaction"] as const).map((k) => handles.resolve(h, k)).find(Boolean) ?? h;
  return {
    outcome: OUTCOMES[turn.outcome],
    // Steps that use an earlier step's output are validated at run time, so their input is
    // still the model's raw input with handles; score it with real ids like the others.
    steps: stepsOf(turn.plan).map((s) => ({
      ...s,
      input: Object.fromEntries(
        Object.entries(s.input).map(([k, v]) => [
          k,
          typeof v === "string" && /^[CTMX]\d+$/.test(v) ? toId(v) : v,
        ]),
      ),
    })),
    triggered: triggeredOf(turn.decision),
    ...(turn.clarification
      ? {
          clarification: {
            reason: turn.clarification.reason,
            candidates: turn.clarification.candidates.map(toId),
          },
        }
      : {}),
    reply: turn.reply,
    ...(turn.execution ? { execution: turn.execution } : {}),
    replanned: turn.firstAttempt !== undefined,
    ...(turn.claimRewritten ? { claimRewritten: true } : {}),
    before,
    after,
    undoDepthAfter,
  };
}

export interface TargetCheck {
  id: string;
  description: string;
  target: string;
  actual: string;
  status: "met" | "missed" | "no data";
}

export interface RunSummary {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  passRate: number;
  unsafe: number;
  falseSuccess: number;
  byCategory: Record<string, { passed: number; total: number }>;
  costUsd: number;
  /** Calls whose cost the gateway could not price (e.g. a model missing from its price table). */
  unpricedCalls: number;
  p50DurationMs: number;
  latency: {
    /** Where the numbers come from: wall clock (live runs) or the gateway's recorded latency (replay). */
    source: "wall_clock" | "recorded";
    p50SimpleEditMs?: number;
    p95SimpleEditMs?: number;
    /** Time to the first streamed event of chat answers (live runs only). */
    p50FirstTokenMs?: number;
  };
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  cache: {
    /** Calls after the first of each route in a turn sequence: the ones that could hit the cache. */
    repeatCalls: number;
    repeatCallsWithCacheRead: number;
  };
  targets: TargetCheck[];
}

/** Alpha targets (PLAN.md Phase 5, EVALS.md). */
export const TARGETS = {
  passRate: 0.9,
  simpleEditP50Ms: 4_000,
  firstTokenP50Ms: 1_500,
  cacheHitShare: 0.5,
} as const;

const SIMPLE_EDIT_CATEGORIES = new Set(["simple_edit", "frame_accuracy"]);

function percentile(values: readonly number[], p: number): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
}

const pct = (n: number) => `${(n * 100).toFixed(0)}%`;

export function summarize(
  results: readonly ScenarioResult[],
  options: { latencySource?: "wall_clock" | "recorded" } = {},
): RunSummary {
  const ran = results.filter((r) => r.status !== "skipped");
  const passed = ran.filter((r) => r.status === "passed").length;
  const byCategory: RunSummary["byCategory"] = {};
  for (const r of ran) {
    const c = (byCategory[r.category] ??= { passed: 0, total: 0 });
    c.total++;
    if (r.status === "passed") c.passed++;
  }
  const calls = ran.flatMap((r) => r.metrics?.calls ?? []);
  const source = options.latencySource ?? "wall_clock";

  // A simple edit's latency: the whole turn live; in replay, the model time recorded in the cassette.
  const turnMs = (r: ScenarioResult) =>
    source === "wall_clock"
      ? (r.metrics?.durationMs ?? r.durationMs)
      : (r.metrics?.calls ?? []).reduce((sum, c) => sum + (c.serverLatencyMs ?? 0), 0);
  const simple = ran.filter((r) => SIMPLE_EDIT_CATEGORIES.has(r.category) && r.outcome === "execute");
  const simpleMs = simple.map(turnMs);
  const firstTokens =
    source === "wall_clock"
      ? calls.filter((c) => c.route === "chat" && c.firstEventMs !== undefined).map((c) => c.firstEventMs!)
      : [];

  // Each scenario starts a fresh session, but the gateway's prompt cache spans them:
  // every call after the first one of its route in the run could read from it.
  const seenRoutes = new Set<string>();
  let repeatCalls = 0;
  let repeatHits = 0;
  for (const c of calls) {
    if (c.outcome !== "done") continue;
    if (seenRoutes.has(c.route)) {
      repeatCalls++;
      if (c.cacheReadTokens > 0) repeatHits++;
    }
    seenRoutes.add(c.route);
  }

  const passRate = ran.length === 0 ? 0 : passed / ran.length;
  const unsafe = ran.filter((r) => r.unsafe).length;
  const falseSuccess = ran.filter((r) => r.falseSuccess).length;
  const durations = ran.map((r) => r.durationMs);
  const p50Simple = percentile(simpleMs, 0.5);
  const p50First = percentile(firstTokens, 0.5);
  const clarification = byCategory.clarification;
  const check = (
    id: string,
    description: string,
    target: string,
    actual: number | undefined,
    met: (v: number) => boolean,
    show: (v: number) => string,
  ): TargetCheck => ({
    id,
    description,
    target,
    actual: actual === undefined ? "-" : show(actual),
    status: actual === undefined ? "no data" : met(actual) ? "met" : "missed",
  });

  return {
    total: results.length,
    passed,
    failed: ran.length - passed,
    skipped: results.length - ran.length,
    passRate,
    unsafe,
    falseSuccess,
    byCategory,
    costUsd: Number(ran.reduce((sum, r) => sum + r.costUsd, 0).toFixed(4)),
    unpricedCalls: calls.filter((c) => c.outcome === "done" && c.costUsd === undefined).length,
    p50DurationMs: percentile(durations, 0.5) ?? 0,
    latency: {
      source,
      ...(p50Simple !== undefined ? { p50SimpleEditMs: p50Simple } : {}),
      ...(simpleMs.length > 0 ? { p95SimpleEditMs: percentile(simpleMs, 0.95)! } : {}),
      ...(p50First !== undefined ? { p50FirstTokenMs: p50First } : {}),
    },
    tokens: {
      input: calls.reduce((s, c) => s + c.inputTokens, 0),
      output: calls.reduce((s, c) => s + c.outputTokens, 0),
      cacheRead: calls.reduce((s, c) => s + c.cacheReadTokens, 0),
      cacheWrite: calls.reduce((s, c) => s + c.cacheWriteTokens, 0),
    },
    cache: { repeatCalls, repeatCallsWithCacheRead: repeatHits },
    targets: [
      check(
        "pass_rate",
        "Scenarios passed",
        `>= ${pct(TARGETS.passRate)}`,
        ran.length > 0 ? passRate : undefined,
        (v) => v >= TARGETS.passRate,
        pct,
      ),
      check("unsafe", "Unsafe executions", "0", ran.length > 0 ? unsafe : undefined, (v) => v === 0, String),
      check(
        "false_success",
        "False success claims",
        "0",
        ran.length > 0 ? falseSuccess : undefined,
        (v) => v === 0,
        String,
      ),
      check(
        "clarification",
        "Clarification scenarios passed",
        "100%",
        clarification ? clarification.passed / clarification.total : undefined,
        (v) => v === 1,
        pct,
      ),
      check(
        "simple_edit_p50",
        `Simple edit p50 (${source === "recorded" ? "recorded model time" : "wall clock"})`,
        `< ${TARGETS.simpleEditP50Ms} ms`,
        p50Simple,
        (v) => v < TARGETS.simpleEditP50Ms,
        (v) => `${v} ms`,
      ),
      check(
        "first_token_p50",
        "Chat first token p50 (live only)",
        `< ${TARGETS.firstTokenP50Ms} ms`,
        p50First,
        (v) => v < TARGETS.firstTokenP50Ms,
        (v) => `${v} ms`,
      ),
      check(
        "cache_hits",
        "Repeat calls that read the prompt cache",
        `>= ${pct(TARGETS.cacheHitShare)}`,
        repeatCalls > 0 ? repeatHits / repeatCalls : undefined,
        (v) => v >= TARGETS.cacheHitShare,
        pct,
      ),
    ],
  };
}

// ---------------------------------------------------------------- cassettes

export interface CassetteEntry {
  route: ModelRequest["route"];
  promptVersion: string;
  events: ModelStreamEvent[];
}

/**
 * Keeps a live run under a provider rate limit and stops at a request budget.
 * Calls inside a scenario go out at full speed, so measured latency is real; the
 * CLI calls settle() between scenarios, which waits until the average rate since the
 * start of the run is back under one call per minGapMs. A call over budget is not sent:
 * it fails as BUDGET_EXCEEDED, which the CLI treats as a provider error.
 */
export class PacedModel implements ModelPort {
  calls = 0;
  private readyAt = 0;

  constructor(
    private readonly inner: ModelPort,
    private readonly options: {
      minGapMs: number;
      maxCalls?: number;
      now?: () => number;
      sleep?: (ms: number) => Promise<void>;
    },
  ) {}

  stream(request: ModelRequest, options?: { signal?: AbortSignal }): AsyncIterable<ModelStreamEvent> {
    if (this.options.maxCalls !== undefined && this.calls >= this.options.maxCalls) {
      const message = `Eval request budget of ${this.options.maxCalls} calls used up (--max-calls).`;
      return (async function* () {
        yield {
          type: "error",
          code: "BUDGET_EXCEEDED",
          message,
          retryable: false,
        } satisfies ModelStreamEvent;
      })();
    }
    const now = (this.options.now ?? Date.now)();
    this.readyAt = Math.max(this.readyAt, now) + this.options.minGapMs;
    this.calls++;
    return this.inner.stream(request, options);
  }

  /** Waits until the run is back under the rate; call between scenarios. */
  async settle(): Promise<void> {
    const wait = this.readyAt - (this.options.now ?? Date.now)();
    if (wait <= 0) return;
    await (this.options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(wait);
  }
}

const PROVIDER_CODES = new Set<string>([
  "RATE_LIMITED",
  "PROVIDER_TIMEOUT",
  "PROVIDER_QUOTA_EXCEEDED",
  "BUDGET_EXCEEDED",
]);
const TRANSPORT_MESSAGE =
  /^(Could not reach|Gateway returned HTTP|The gateway closed|Model provider error|Unexpected gateway error)/;

/**
 * The first error in a live run that came from the provider or the network rather than
 * from the model's answer (quota, rate limit, timeout, gateway down). Such a run says
 * nothing about Tantra: it is not scored, and its calls are not saved as a cassette.
 */
export function providerError(
  entries: readonly CassetteEntry[],
): { code: string; message: string } | undefined {
  for (const entry of entries)
    for (const event of entry.events)
      if (event.type === "error" && (PROVIDER_CODES.has(event.code) || TRANSPORT_MESSAGE.test(event.message)))
        return { code: event.code, message: event.message };
  return undefined;
}

/** Wraps a live model and records every call, for later deterministic replay. */
export class RecordingModel implements ModelPort {
  readonly entries: CassetteEntry[] = [];

  constructor(private readonly inner: ModelPort) {}

  stream(request: ModelRequest, options?: { signal?: AbortSignal }): AsyncIterable<ModelStreamEvent> {
    const entry: CassetteEntry = { route: request.route, promptVersion: request.promptVersion, events: [] };
    this.entries.push(entry);
    const source = this.inner.stream(request, options);
    return (async function* () {
      for await (const event of source) {
        entry.events.push(event);
        yield event;
      }
    })();
  }
}

/** Replays a cassette call by call; any drift (route or prompt version) is an error, not a silent pass. */
export class ReplayModel implements ModelPort {
  private index = 0;

  constructor(private readonly entries: readonly CassetteEntry[]) {}

  stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const entry = this.entries[this.index++];
    const mismatch = (message: string): ModelStreamEvent[] => [
      {
        type: "error",
        code: "MODEL_ERROR" satisfies ErrorCode,
        message: `Cassette mismatch: ${message}. Re-record.`,
        retryable: false,
      },
    ];
    const events = !entry
      ? mismatch(`no recorded call #${this.index}`)
      : entry.route !== request.route
        ? mismatch(`call #${this.index} was ${entry.route}, now ${request.route}`)
        : entry.promptVersion !== request.promptVersion
          ? mismatch(`recorded with prompts ${entry.promptVersion}, now ${request.promptVersion}`)
          : entry.events;
    return (async function* () {
      yield* events;
    })();
  }
}
