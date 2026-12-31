/**
 * The alpha demo (Phase 6): workflows A to E as one conversation on a fresh
 * project, run by the real TantraSession against the editor and media
 * simulators. Every plan waiting for approval is approved, as the presenter
 * would click Approve; a question, or a refusal that offers another way, gets the
 * scripted answer.
 *
 * The same script is the rehearsal (pnpm demo, replaying a recorded cassette),
 * a CI check, and the order of the live demo in the playground (DEMO.md).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { framesToSeconds, type ProjectSnapshot } from "@kalantra/tantra-contracts";
import { TantraSession, type ModelPort, type TurnRecord } from "@kalantra/tantra-core";
import { EditorSim } from "@kalantra/tantra-editor-sim";
import { MediaSim } from "@kalantra/tantra-media-sim";
import { createToolRegistry } from "@kalantra/tantra-tools";
import { buildSnapshot } from "./compact-project";
import { FIXED_CLOCK } from "./harness";
import { SCENARIOS_DIR, loadFixture } from "./load";

const OutcomeSchema = z.enum([
  "execute",
  "partial",
  "clarify",
  "await_approval",
  "answer",
  "refuse",
  "failed",
]);

export const DemoTurnSchema = z.object({
  workflow: z.enum(["A", "B", "C", "D", "E"]),
  say: z.string().min(1),
  /** Clip ids to select before the turn, as the presenter would click them. */
  select: z.array(z.string()).optional(),
  /** Reply to send if Tantra asks a question, or declines and offers another way. */
  answer: z.string().optional(),
  expect: z.array(OutcomeSchema).min(1),
  check: z
    .object({
      clipDurationSec: z.object({ clip: z.string(), sec: z.number() }).optional(),
      newAssetType: z.enum(["image", "audio", "video"]).optional(),
      timelineChanged: z.boolean().optional(),
      timelineRestored: z.boolean().optional(),
    })
    .default({}),
});
export type DemoTurn = z.infer<typeof DemoTurnSchema>;

export const DemoScriptSchema = z.object({
  title: z.string(),
  fixture: z.string(),
  mode: z.enum(["assistant", "copilot", "autopilot"]),
  notes: z.string().optional(),
  turns: z.array(DemoTurnSchema).min(1),
});
export type DemoScript = z.infer<typeof DemoScriptSchema>;

export const DEMO_FILE = join(SCENARIOS_DIR, "..", "demo", "workflows.json");

export function loadDemoScript(file = DEMO_FILE): DemoScript {
  return DemoScriptSchema.parse(JSON.parse(readFileSync(file, "utf8")));
}

export interface DemoTurnResult {
  workflow: DemoTurn["workflow"];
  say: string;
  /** What the presenter did after Tantra's first reply. */
  actions: Array<"answered" | "approved">;
  outcome: TurnRecord["outcome"];
  /** Tantra's replies, in order (question, plan summary, final report). */
  replies: string[];
  problems: string[];
  modelCalls: number;
  durationMs: number;
}

export interface DemoResult {
  title: string;
  passed: boolean;
  turns: DemoTurnResult[];
  /** Where the run stopped early, if it did (a turn failed its checks). */
  stoppedAt?: number;
}

const tracksOf = (s: ProjectSnapshot) => JSON.stringify(s.sequence.tracks.map((t) => t.clips));

function checkTurn(
  turn: DemoTurn,
  before: ProjectSnapshot,
  after: ProjectSnapshot,
  previous?: ProjectSnapshot,
) {
  const problems: string[] = [];
  const { check } = turn;
  if (check.clipDurationSec) {
    const clip = after.sequence.tracks
      .flatMap((t) => t.clips)
      .find((c) => c.id === check.clipDurationSec!.clip);
    const sec = clip ? framesToSeconds(clip.durationFrames, after.sequence.rate) : undefined;
    if (sec === undefined || Math.abs(sec - check.clipDurationSec.sec) > 0.05) {
      problems.push(
        `${check.clipDurationSec.clip} should be ${check.clipDurationSec.sec} s, is ${sec ?? "missing"}`,
      );
    }
  }
  if (check.newAssetType) {
    const known = new Set(before.assets.map((a) => a.id));
    const added = after.assets.filter((a) => !known.has(a.id) && a.mediaType === check.newAssetType);
    if (added.length === 0) problems.push(`no new ${check.newAssetType} asset`);
  }
  if (check.timelineChanged && tracksOf(before) === tracksOf(after))
    problems.push("the timeline did not change");
  if (check.timelineRestored && previous && tracksOf(previous) !== tracksOf(after)) {
    problems.push("the timeline is not back to how it was before the previous turn");
  }
  return problems;
}

/**
 * Runs the script. Stops at the first turn that misses its expectation, because
 * later turns build on it. `between` runs before each turn (pacing live calls).
 */
export async function runDemo(
  script: DemoScript,
  model: ModelPort,
  options: { now?: () => number; between?: () => Promise<void>; log?: (line: string) => void } = {},
): Promise<DemoResult> {
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => undefined);
  const sim = new EditorSim({ initial: buildSnapshot(loadFixture(script.fixture)), clock: FIXED_CLOCK });
  const media = new MediaSim({
    registerAsset: (asset) => sim.registerAsset(asset),
    getSnapshot: () => sim.getSnapshot(),
    clock: FIXED_CLOCK,
  });
  const session = new TantraSession({
    editor: sim,
    model,
    media,
    registry: createToolRegistry(),
    mode: script.mode,
    clock: FIXED_CLOCK,
    timer: now,
  });

  const turns: DemoTurnResult[] = [];
  let previous: ProjectSnapshot | undefined;
  for (const [index, turn] of script.turns.entries()) {
    await options.between?.();
    if (turn.select) sim.setSelection(turn.select);
    const before = await sim.getSnapshot();
    const started = now();
    log(`\n[${turn.workflow}] You: ${turn.say}`);

    let record = await session.send(turn.say);
    const replies = [record.reply];
    const actions: DemoTurnResult["actions"] = [];
    let calls = record.modelCalls;
    log(`    Tantra: ${record.reply}`);
    // The presenter replies once to a question (or a refusal that offers
    // another way), before or after approving, and approves every plan.
    const step = async (action: "answered" | "approved", said: string, next: () => Promise<TurnRecord>) => {
      log(`    You: ${said}`);
      record = await next();
      actions.push(action);
      replies.push(record.reply);
      calls += record.modelCalls;
      log(`    Tantra: ${record.reply}`);
    };
    for (let i = 0; i < 4; i++) {
      const answer = turn.answer;
      if (
        (record.outcome === "clarify" || record.outcome === "refuse") &&
        answer &&
        !actions.includes("answered")
      ) {
        await step("answered", answer, () => session.send(answer));
      } else if (record.outcome === "await_approval") {
        await step("approved", "(approve)", () => session.approve());
      } else break;
    }

    const after = await sim.getSnapshot();
    const problems = turn.expect.includes(record.outcome as (typeof turn.expect)[number])
      ? checkTurn(turn, before, after, previous)
      : [`ended as "${record.outcome}", expected ${turn.expect.join(" or ")}`];
    turns.push({
      workflow: turn.workflow,
      say: turn.say,
      actions,
      outcome: record.outcome,
      replies,
      problems,
      modelCalls: calls,
      durationMs: Math.round(now() - started),
    });
    for (const p of problems) log(`    PROBLEM: ${p}`);
    if (problems.length > 0)
      for (const i of record.plan?.issues ?? [])
        log(`    plan issue: ${i.stepId ?? "plan"}: ${i.code}: ${i.message}`);
    if (problems.length > 0) return { title: script.title, passed: false, turns, stoppedAt: index };
    previous = before;
  }
  return { title: script.title, passed: true, turns };
}
