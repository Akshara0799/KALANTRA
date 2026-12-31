/**
 * Audit batch 3: run-time limits and ordering around media jobs.
 * - SAF-03: session spend cap, remaining per-plan budget per job, whole-plan deadline in Autopilot.
 * - SAF-05: paid clean-up and transcription are paid steps.
 * - REL-03: media jobs that do not need an edit run before the edits.
 * - COR-01: a user edit to what the remaining steps use, made while a job runs, stops the plan.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_POLICY,
  TantraPolicySchema,
  type EditorCommand,
  type MediaJobRequest,
  type TantraPolicy,
} from "@kalantra/tantra-contracts";
import {
  TantraSession,
  guardReplanSpend,
  isReplannable,
  proposalMessage,
  systemClock,
  type Understanding,
} from "@kalantra/tantra-core";
import { EditorSim } from "@kalantra/tantra-editor-sim";
import { MediaSim } from "@kalantra/tantra-media-sim";
import { ScriptedModel, type ScriptedReply } from "@kalantra/tantra-model-client";
import { createToolRegistry } from "@kalantra/tantra-tools";
import { buildSnapshot } from "./compact-project";
import { EngineHarness, FIXED_CLOCK } from "./harness";
import { loadFixture } from "./load";

const twoScenes = () => buildSnapshot(loadFixture("two-scenes"));

const withLimits = (limits: Partial<TantraPolicy["autopilot"]>): TantraPolicy => ({
  ...DEFAULT_POLICY,
  autopilot: { ...DEFAULT_POLICY.autopilot, ...limits },
});

/** A harness whose media jobs take `latencyMs`, optionally with a real clock and its own policy. */
function slowHarness(latencyMs: number, options: { policy?: TantraPolicy; realClock?: boolean } = {}) {
  const h = new EngineHarness(twoScenes(), options.policy ? { policy: options.policy } : {});
  const slow = new MediaSim({
    registerAsset: (a) => h.sim.registerAsset(a),
    getSnapshot: () => h.sim.getSnapshot(),
    clock: FIXED_CLOCK,
    latencyMs,
  });
  const executor = h.executor as unknown as { deps: { media: MediaSim }; clock: unknown };
  executor.deps.media = slow;
  if (options.realClock) executor.clock = systemClock;
  return { h, slow };
}

/** Records every job request the executor submits. */
function spyOnSubmit(media: MediaSim): MediaJobRequest[] {
  const sent: MediaJobRequest[] = [];
  const submit = media.submit.bind(media);
  media.submit = (request) => {
    sent.push(request);
    return submit(request);
  };
  return sent;
}

const music = (id: string, durationSec = 23) => ({
  id,
  tool: "media.generate_music",
  input: { prompt: "warm piano", durationSec },
});
const image = (id: string) => ({
  id,
  tool: "media.generate_image",
  input: { prompt: "A sunset over mountains", aspectRatio: "16:9" },
});

describe("SAF-03: Autopilot limits at run time", () => {
  it("gives each job only what is left of the plan's budget", async () => {
    const h = new EngineHarness(twoScenes());
    const sent = spyOnSubmit(h.media);
    const result = await h.run(
      await h.prepare({ goal: "Music and a picture", steps: [music("s1"), image("s2")] }),
    );
    expect(result.status, JSON.stringify(result.error)).toBe("committed");
    // $2 plan cap; the music cost $0.10, so the picture may spend $1.90, not another $2.
    expect(sent.map((r) => r.maxCostUsd)).toEqual([2, 1.9]);
  });

  it("does not cap a plan the user approved with Autopilot's own limits", async () => {
    const h = new EngineHarness(twoScenes(), { policy: withLimits({ maxSpendUsdPerPlan: 0.5 }) });
    const sent = spyOnSubmit(h.media);
    const prepared = await h.prepare({ goal: "Long music", steps: [music("s1", 300)] });
    expect(prepared.decision.decision).toBe("approve"); // $1.00 asks first
    const result = await h.run(prepared);
    expect(result.status, JSON.stringify(result.error)).toBe("committed");
    expect(sent[0]!.maxCostUsd).toBeUndefined();
  });

  it("stops and undoes a plan that runs past Autopilot's time limit", async () => {
    const policy = withLimits({ maxWallClockMs: 60 });
    const { h } = slowHarness(40, { policy, realClock: true });
    const steps = [
      music("s1"),
      image("s2"),
      {
        id: "s3",
        tool: "timeline.add_asset",
        input: { asset: "@s2.asset", track: "track_v1", startSec: 23 },
      },
    ];
    const result = await h.run(await h.prepare({ goal: "Music and a picture", steps }));
    expect(result.status).toBe("rolled_back");
    expect(result.error?.code).toBe("BUDGET_EXCEEDED");
    expect(result.error?.message).toContain("time limit");
    expect(result.keptAssets).toHaveLength(1); // the music finished and stays in the bin
  });

  it("keeps the per-job limit only, outside Autopilot", async () => {
    const policy = withLimits({ maxWallClockMs: 60 });
    const { h } = slowHarness(40, { policy, realClock: true });
    h.mode = "copilot";
    const result = await h.run(
      await h.prepare({ goal: "Music and a picture", steps: [music("s1"), image("s2")] }),
    );
    expect(result.status, JSON.stringify(result.error)).toBe("committed");
  });

  it("asks before a plan that would pass the session's spend limit", async () => {
    const turn = (): ScriptedReply[] => [understanding({ intents: ["music_generation"] })];
    const musicPlan = plan("Music", [
      { tool: "media.generate_music", input: { prompt: "calm", durationSec: 20 } },
    ]);
    const model = ScriptedModel.fromQueues({
      understand: [...turn(), ...turn(), ...turn()],
      plan: [musicPlan, musicPlan, musicPlan],
    });
    const { session } = sessionWith(model, withLimits({ maxSpendUsdPerSession: 0.25 }));

    expect((await session.send("Make some calm music.")).outcome).toBe("execute");
    expect((await session.send("Make some calm music.")).outcome).toBe("execute");
    expect(session.mediaSpendUsd).toBeCloseTo(0.2);
    const third = await session.send("Make some calm music.");
    expect(third.outcome).toBe("await_approval");
    expect(third.decision?.limits.join(" ")).toMatch(
      /session to \$0\.30, above the autopilot limit of \$0\.25/,
    );
  });

  it("allows re-planning once or never, nothing else", () => {
    const bad = { ...DEFAULT_POLICY, autopilot: { ...DEFAULT_POLICY.autopilot, maxReplans: 2 } };
    expect(TantraPolicySchema.safeParse(bad).success).toBe(false);
  });
});

describe("SAF-05: paid processing", () => {
  const cleanup = {
    id: "s1",
    tool: "media.cleanup_audio",
    input: { asset: "asset_vo_01", operations: ["noise_reduction"] },
  };

  it("is a paid step: Copilot asks, and a re-plan that repeats it asks even in Autopilot", async () => {
    const h = new EngineHarness(twoScenes());
    const prepared = await h.prepare({ goal: "Clean the voice-over", steps: [cleanup] });
    expect(prepared.validated.steps[0]!.tool.actionClass).toBe("paid_processing");
    expect(prepared.decision.decision).toBe("allow"); // Autopilot runs it the first time
    const guarded = guardReplanSpend(prepared.validated, prepared.decision);
    expect(guarded.decision).toBe("approve");
    expect(guarded.triggered.map((t) => t.id)).toContain("replan_paid_generation");

    h.mode = "copilot";
    expect((await h.prepare({ goal: "Clean the voice-over", steps: [cleanup] })).decision.decision).toBe(
      "approve",
    );
  });
});

describe("REL-03: media jobs before edits", () => {
  const volume = {
    id: "s1",
    tool: "timeline.set_clip_volume",
    input: { clip: "clip_bgm", volumePercent: 50 },
  };

  it("runs an independent job first, so the timeline stays open while it runs", async () => {
    const { h } = slowHarness(60);
    const prepared = await h.prepare({ goal: "Quieter music and a new track", steps: [volume, music("s2")] });
    // The job moved first and the steps are renumbered in execution order (N-18).
    expect(prepared.validated.steps.map((s) => `${s.id} ${s.tool.name}`)).toEqual([
      "s1 media.generate_music",
      "s2 timeline.set_clip_volume",
    ]);
    expect(prepared.validated.notes).toBeUndefined();

    const run = h.run(prepared);
    await new Promise((r) => setTimeout(r, 10));
    // No Tantra transaction is open yet, so the user's own edit goes through.
    const userEdit = await h.sim.applyUserCommand({
      type: "clip.set_volume",
      clipId: "clip_intro",
      volumePercent: 80,
    } as EditorCommand);
    expect(userEdit.status).toBe("success");
    expect((await run).status).toBe("committed");
  });

  it("rewrites references and dependsOn when it renumbers (N-18)", async () => {
    const h = new EngineHarness(twoScenes());
    h.mode = "copilot";
    const prepared = await h.prepare({
      goal: "Quieter music, a new track, placed",
      steps: [
        volume,
        music("s2"),
        {
          id: "s3",
          tool: "timeline.add_asset",
          input: { asset: "@s2.asset", track: "track_a1", startSec: 23 },
          dependsOn: ["s2"],
        },
      ],
    });
    const steps = prepared.validated.steps;
    expect(steps.map((s) => `${s.id} ${s.tool.name}`)).toEqual([
      "s1 media.generate_music",
      "s2 timeline.set_clip_volume",
      "s3 timeline.add_asset",
    ]);
    expect(steps[2]!.rawInput).toMatchObject({ asset: "@s1.asset" });
    expect(steps[2]!.dependsOn).toEqual(["s1"]);
    expect(prepared.validated.issues).toEqual([]);
  });

  it("keeps a job that needs an edit in place, and says the timeline is locked meanwhile", async () => {
    const h = new EngineHarness(twoScenes());
    h.mode = "copilot";
    const prepared = await h.prepare({
      goal: "Quieter music, then a new track",
      steps: [volume, { ...music("s2"), dependsOn: ["s1"] }],
    });
    expect(prepared.validated.steps.map((s) => s.id)).toEqual(["s1", "s2"]);
    expect(prepared.validated.notes).toEqual([expect.stringContaining("timeline stays locked")]);
    expect(proposalMessage(prepared.validated, prepared.decision)).toContain("timeline stays locked");
  });
});

describe("COR-01: user edits while a job runs", () => {
  const generateAndPlace = [
    music("s1"),
    { id: "s2", tool: "timeline.add_asset", input: { asset: "@s1.asset", track: "track_a1", startSec: 23 } },
  ];

  it("stops before editing when the user changed the track the next step uses", async () => {
    const { h } = slowHarness(60);
    const run = h.run(await h.prepare({ goal: "Generate and place", steps: generateAndPlace }));
    await new Promise((r) => setTimeout(r, 10));
    const userEdit = await h.sim.applyUserCommand({
      type: "clip.trim",
      clipId: "clip_bgm",
      trimStartFrames: 0,
      trimEndFrames: 48,
    } as EditorCommand);
    expect(userEdit.status).toBe("success");

    const result = await run;
    expect(result.status).toBe("rolled_back");
    expect(result.error?.code).toBe("STALE_REVISION");
    expect(result.txId).toBeUndefined(); // nothing on the timeline was touched
    expect(result.keptAssets).toHaveLength(1); // the music is kept, not paid for again
    expect(isReplannable(result)).toBe(true); // the session plans again, reusing it
  });
});

// ---------------------------------------------------------------- session helpers

function understanding(u: Partial<Understanding>): ScriptedReply {
  return { object: { kind: "edit", intents: ["timeline_edit"], references: [], summary: "edit", ...u } };
}

function plan(goal: string, steps: Array<{ tool: string; input: Record<string, unknown> }>): ScriptedReply {
  return {
    object: {
      kind: "plan",
      goal,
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
  };
}

function sessionWith(model: ScriptedModel, policy: TantraPolicy) {
  const sim = new EditorSim({ initial: twoScenes(), clock: FIXED_CLOCK });
  const media = new MediaSim({
    registerAsset: (a) => sim.registerAsset(a),
    getSnapshot: () => sim.getSnapshot(),
    clock: FIXED_CLOCK,
  });
  const session = new TantraSession({
    editor: sim,
    model,
    media,
    registry: createToolRegistry(),
    mode: "autopilot",
    policy,
    clock: FIXED_CLOCK,
  });
  return { sim, session };
}
