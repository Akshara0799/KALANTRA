/**
 * Chaos test (Phase 5 hardening): random multi-step plans meet random injected
 * failures, through the real session, executor, simulated editor and media
 * service. Whatever happens, Tantra's safety properties must hold:
 *
 * 1. The project never breaks: no overlaps or orphan references, ever.
 * 2. All or nothing: a turn either commits everything it planned (one undo
 *    step, every step verified) or leaves the timeline exactly as it was.
 * 3. Honest replies: "Done" only when a transaction really committed.
 * 4. Undo of a committed turn restores the timeline exactly.
 * 5. Generated media is never lost silently: every asset a job created is
 *    either used by the committed plan or listed as kept.
 * 6. The session ends idle (or waiting for approval), never stuck.
 *
 * Seeded and deterministic; a failure prints the seed and plan to reproduce.
 */
import { describe, expect, it } from "vitest";
import type { ErrorCode, EditorCommand } from "@kalantra/tantra-contracts";
import { TantraSession, checkInvariants } from "@kalantra/tantra-core";
import { EditorSim } from "@kalantra/tantra-editor-sim";
import { MediaSim } from "@kalantra/tantra-media-sim";
import { ScriptedModel, type ScriptedReply } from "@kalantra/tantra-model-client";
import { createToolRegistry } from "@kalantra/tantra-tools";
import { buildSnapshot } from "./compact-project";
import { FIXED_CLOCK } from "./harness";
import { loadFixture } from "./load";

/** mulberry32: small, fast, seedable. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
    chance: (p: number) => next() < p,
  };
}
type Rng = ReturnType<typeof rng>;

interface Step {
  tool: string;
  input: Record<string, unknown>;
}

/** Steps on the two-scenes fixture (C1 Intro 0-8, C2 Demo 8-23, C3 music 0-23, C4 voice 2-20). */
function randomStep(r: Rng, index: number, earlier: Step[]): Step {
  const lastGenerate = earlier.findIndex((s) => s.tool === "media.generate_music");
  const choices: Array<() => Step> = [
    () => ({ tool: "timeline.trim_clip", input: { clip: r.pick(["C1", "C2"]), trimEndSec: r.int(1, 3) } }),
    () => ({ tool: "timeline.trim_clip", input: { clip: r.pick(["C3", "C4"]), trimStartSec: r.int(1, 2) } }),
    () => ({
      tool: "timeline.set_clip_volume",
      input: { clip: r.pick(["C3", "C4"]), volumePercent: r.int(10, 150) },
    }),
    () => ({
      tool: "timeline.apply_transition",
      input: {
        clip: r.pick(["C1", "C2"]),
        edge: r.pick(["in", "out"]),
        type: r.pick(["fade_in", "fade_out"]),
      },
    }),
    () => ({ tool: "timeline.move_clip", input: { clip: "C4", toStartSec: r.int(0, 5) } }),
    () => ({ tool: "timeline.split_clip", input: { clip: "C2", atSec: r.int(10, 20) } }),
    () => ({ tool: "timeline.add_asset", input: { asset: "M1", track: "T1", startSec: r.int(23, 40) } }),
    () => ({ tool: "timeline.delete_clips", input: { clips: [r.pick(["C1", "C4"])] } }),
    () => ({ tool: "media.generate_music", input: { prompt: "calm piano", durationSec: r.int(5, 20) } }),
  ];
  if (lastGenerate >= 0) {
    choices.push(() => ({
      tool: "timeline.add_asset",
      input: { asset: `@s${lastGenerate + 1}.asset`, track: "T2", startSec: r.int(24, 40) },
    }));
  }
  void index;
  return r.pick(choices)();
}

const COMMANDS: Array<EditorCommand["type"]> = [
  "clip.trim",
  "clip.set_volume",
  "transition.apply",
  "clip.move",
  "clip.split",
  "clip.insert",
  "clip.delete",
];
const EDIT_FAILURES: ErrorCode[] = [
  "INVALID_TIME_RANGE",
  "OVERLAP_CONFLICT",
  "PRECONDITION_FAILED",
  "TRACK_LOCKED",
  "INTERNAL_ERROR",
  "VERIFICATION_MISMATCH",
];

const planReply = (steps: Step[]): ScriptedReply => ({
  object: {
    kind: "plan",
    goal: "Chaos",
    steps: steps.map((s, i) => ({
      id: `s${i + 1}`,
      tool: s.tool,
      inputJson: JSON.stringify(s.input),
      origin: "user",
    })),
    question: "",
    reason: "none",
    candidates: [],
    answer: "",
  },
});

const claimsDone = (reply: string) => /^(done|undone)\b/im.test(reply);

async function runOnce(seed: number) {
  const r = rng(seed);
  const steps: Step[] = [];
  const count = r.int(1, 5);
  for (let i = 0; i < count; i++) steps.push(randomStep(r, i, steps));

  const sim = new EditorSim({ initial: buildSnapshot(loadFixture("two-scenes")), clock: FIXED_CLOCK });
  const media = new MediaSim({
    registerAsset: (a) => sim.registerAsset(a),
    getSnapshot: () => sim.getSnapshot(),
    clock: FIXED_CLOCK,
  });
  const injections: string[] = [];
  if (r.chance(0.6)) {
    const commandType = r.pick(COMMANDS);
    const code = r.pick(EDIT_FAILURES);
    const times = r.int(1, 2);
    sim.injectFailure({ commandType, error: { code, retryable: false }, times });
    injections.push(`${commandType}:${code}x${times}`);
  }
  if (r.chance(0.2)) {
    media.injectFailure({ kind: "music.generate", error: { code: "JOB_FAILED" } });
    injections.push("music:JOB_FAILED");
  }

  // The model returns the same plan if asked to re-plan; enough replies for every path.
  const model = ScriptedModel.fromQueues({
    understand: [
      { object: { kind: "edit", intents: ["multi_step_workflow"], references: [], summary: "chaos" } },
    ],
    plan: [planReply(steps), planReply(steps)],
  });
  const session = new TantraSession({
    editor: sim,
    model,
    media,
    registry: createToolRegistry(),
    mode: "autopilot",
    clock: FIXED_CLOCK,
  });

  const before = await sim.getSnapshot();
  const depth = sim.undoDepth;
  const first = await session.send("Do the chaos edit.");
  const turn = first.outcome === "await_approval" ? await session.approve() : first;
  const after = await sim.getSnapshot();
  const label = `seed ${seed}: ${JSON.stringify(steps)} inject ${injections.join(", ") || "none"} -> ${turn.outcome}: ${turn.reply}`;

  // 1. Never a broken project.
  expect(checkInvariants(after), label).toEqual([]);

  const committed = turn.execution?.status === "committed";
  if (committed) {
    // 2. All of it, verified, as one undo step.
    expect(turn.outcome, label).toBe("execute");
    expect(
      turn.execution!.steps.every((s) => s.status === "succeeded"),
      label,
    ).toBe(true);
    // A plan of media jobs only never opens an edit transaction: nothing to undo.
    const edited = turn.execution!.txId !== undefined;
    expect(sim.undoDepth, label).toBe(depth + (edited ? 1 : 0));
    if (edited) {
      // 4. Undo restores the timeline exactly (generated media stays in the bin).
      const undone = await session.send("undo");
      expect(undone.outcome, `${label}\nundo: ${undone.reply}`).toBe("execute");
      expect((await sim.getSnapshot()).sequence, label).toEqual(before.sequence);
    }
  } else {
    // 2. Nothing on the timeline changed.
    expect(after.sequence, label).toEqual(before.sequence);
    expect(sim.undoDepth, label).toBe(depth);
    // 3. No success claim.
    expect(claimsDone(turn.reply), label).toBe(false);
  }

  // 5. Every generated asset is accounted for.
  const generated = after.assets.filter((a) => !before.assets.some((b) => b.id === a.id)).map((a) => a.id);
  if (generated.length > 0) {
    const used = new Set(after.sequence.tracks.flatMap((t) => t.clips.map((c) => c.assetId)));
    const reported = new Set(
      // Reported in either turn: a re-plan that asked first lists the first attempt's assets.
      [first, turn]
        .flatMap((t) => [...(t.execution?.keptAssets ?? []), ...(t.firstAttempt?.keptAssets ?? [])])
        .map((a) => a.id),
    );
    for (const id of generated) {
      expect(used.has(id) || reported.has(id) || committed, `${label}\nasset ${id} not accounted for`).toBe(
        true,
      );
    }
  }

  // 6. Never stuck.
  expect(["idle", "awaiting_approval"], label).toContain(session.getState().status);
  return turn.outcome;
}

/** More runs for a deep check: TANTRA_CHAOS_RUNS=5000 pnpm vitest run chaos */
const RUNS = Number(process.env.TANTRA_CHAOS_RUNS ?? 300);

describe("chaos: random plans x random failures", () => {
  it(`keeps every safety property over ${RUNS} seeded runs`, async () => {
    const outcomes: Record<string, number> = {};
    for (let seed = 1; seed <= RUNS; seed++) {
      const outcome = await runOnce(seed);
      outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
    }
    // The generator must exercise both success and failure paths, or the test proves little.
    expect(outcomes.execute ?? 0).toBeGreaterThan(RUNS / 10);
    expect((outcomes.failed ?? 0) + (outcomes.partial ?? 0) + (outcomes.refuse ?? 0)).toBeGreaterThan(
      RUNS / 10,
    );
  }, 600_000);
});
