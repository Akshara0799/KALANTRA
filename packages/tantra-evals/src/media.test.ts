import { describe, expect, it } from "vitest";
import { findAsset, type EditorCommand, type TantraPolicy } from "@kalantra/tantra-contracts";
import { MediaSim } from "@kalantra/tantra-media-sim";
import { ALPHA_TOOL_SET, VIDEO_TOOLS } from "@kalantra/tantra-tools";
import { buildSnapshot } from "./compact-project";
import { EngineHarness, FIXED_CLOCK } from "./harness";
import { loadFixture } from "./load";

const twoScenes = () => buildSnapshot(loadFixture("two-scenes"));

/** A harness whose media jobs take `latencyMs` to finish. */
function slowHarness(latencyMs: number) {
  const h = new EngineHarness(twoScenes());
  const slow = new MediaSim({
    registerAsset: (a) => h.sim.registerAsset(a),
    getSnapshot: () => h.sim.getSnapshot(),
    clock: FIXED_CLOCK,
    latencyMs,
  });
  // Swap the executor's media port for the slow one.
  (h.executor as unknown as { deps: { media: MediaSim } }).deps.media = slow;
  return { h, slow };
}

const musicStep = {
  id: "s1",
  tool: "media.generate_music",
  input: { prompt: "warm piano", durationSec: 23, mood: "warm" },
};

describe("video generation (offered only with real media)", () => {
  const videoStep = {
    id: "s1",
    tool: "media.generate_video",
    // 8 s at about $0.07 a second: $0.56, above the $0.50 auto-approve limit.
    input: { prompt: "Waves rolling onto a beach at sunset", durationSec: 8, aspectRatio: "16:9" },
  };

  it("is not in the default tool set", () => {
    expect(new EngineHarness(twoScenes()).registry.get("media.generate_video")).toBeUndefined();
  });

  it("makes a clip and places it on V1 in one plan, and asks first when it costs more than the auto-approve limit", async () => {
    // Where real media runs, the editor lists the video tool too (the panel does).
    const project = twoScenes();
    project.capabilities.tools.push("media.generate_video");
    const h = new EngineHarness(project, { tools: [...ALPHA_TOOL_SET, ...VIDEO_TOOLS] });
    const prepared = await h.prepare({
      goal: "Make a shot of waves and put it on V1",
      steps: [
        videoStep,
        {
          id: "s2",
          tool: "timeline.add_asset",
          input: { asset: "@s1.asset", track: "track_v1", startSec: 23, durationSec: 8 },
        },
      ],
    });
    expect(prepared.decision.decision).toBe("approve");
    const result = await h.run(prepared);
    expect(result.status, JSON.stringify(result.error)).toBe("committed");
    expect(result.steps.every((s) => s.verification?.passed)).toBe(true);
    const asset = findAsset(await h.snapshot(), result.steps[0]!.outputs!.asset as string);
    expect(asset).toMatchObject({ mediaType: "video", origin: "generated" });
    expect(result.costUsd).toBeCloseTo(0.07 * 8);
  });

  it("takes 3 to 15 whole seconds, the lengths Gemini Omni makes", () => {
    const length = (durationSec: number) =>
      VIDEO_TOOLS[0]!.input.safeParse({ prompt: "waves at sunset", durationSec }).success;
    expect([3, 5, 12, 15].map(length)).toEqual([true, true, true, true]);
    expect([2, 16, 7.5].map(length)).toEqual([false, false, false]);
  });
});

describe("media steps in plans", () => {
  it("runs generation alone without opening an edit transaction", async () => {
    const h = new EngineHarness(twoScenes());
    const prepared = await h.prepare({ goal: "Generate music", steps: [musicStep] });
    expect(prepared.decision.decision).toBe("allow"); // $0.10 is under the auto-approve limit
    const result = await h.run(prepared);
    expect(result.status, JSON.stringify(result.error)).toBe("committed");
    expect(result.txId).toBeUndefined();
    expect(h.sim.undoDepth).toBe(0);
    expect(result.steps[0]!.verification?.passed).toBe(true);
    const asset = findAsset(await h.snapshot(), result.steps[0]!.outputs!.asset as string);
    expect(asset).toMatchObject({ mediaType: "audio", origin: "generated" });
    expect(result.costUsd).toBeCloseTo(0.1);
  });

  it("generates and places in one undo step, using the step output", async () => {
    const h = new EngineHarness(twoScenes());
    const result = await h.run(
      await h.prepare({
        goal: "Generate a picture and put it on V1",
        steps: [
          {
            id: "s1",
            tool: "media.generate_image",
            input: { prompt: "A sunset over mountains", aspectRatio: "16:9" },
          },
          {
            id: "s2",
            tool: "timeline.add_asset",
            input: { asset: "@s1.asset", track: "track_v1", startSec: 23, durationSec: 4 },
          },
        ],
      }),
    );
    expect(result.status, JSON.stringify(result.error)).toBe("committed");
    expect(h.sim.undoDepth).toBe(1);
    expect(result.keptAssets).toHaveLength(1);
  });

  it("keeps the generated asset when placing it fails, and undoes the edits", async () => {
    const h = new EngineHarness(twoScenes());
    h.sim.injectFailure({
      commandType: "clip.insert",
      error: { code: "TRACK_LOCKED", message: "Track A1 was locked." },
    });
    const before = await h.snapshot();
    const result = await h.run(
      await h.prepare({
        goal: "Generate music and place it",
        steps: [
          musicStep,
          {
            id: "s2",
            tool: "timeline.add_asset",
            input: { asset: "@s1.asset", track: "track_a1", startSec: 23 },
          },
        ],
      }),
    );
    expect(result.status).toBe("rolled_back");
    expect(result.steps.map((s) => s.status)).toEqual(["succeeded", "failed"]);
    expect(result.keptAssets).toEqual([
      { id: result.steps[0]!.outputs!.asset, name: expect.stringContaining("warm piano") },
    ]);
    const after = await h.snapshot();
    expect(after.sequence).toEqual({ ...before.sequence }); // timeline untouched
    expect(after.assets).toHaveLength(before.assets.length + 1);
  });

  it("keeps nothing when the job itself fails", async () => {
    const h = new EngineHarness(twoScenes());
    h.media.injectFailure({
      kind: "music.generate",
      error: { code: "PROVIDER_QUOTA_EXCEEDED", message: "Quota used up." },
    });
    const result = await h.run(await h.prepare({ goal: "Generate music", steps: [musicStep] }));
    expect(result).toMatchObject({
      status: "rolled_back",
      keptAssets: [],
      error: { code: "PROVIDER_QUOTA_EXCEEDED" },
    });
  });

  it("never submits the same paid job twice for one plan", async () => {
    const h = new EngineHarness(twoScenes());
    const prepared = await h.prepare({ goal: "Generate music", steps: [musicStep] });
    await Promise.all([h.run(prepared), h.run(prepared)]);
    expect(h.media.submitted).toHaveLength(1);
    expect(h.media.submitted[0]!.idempotencyKey).toBe(`${prepared.planId}:s1`);
  });

  it("cancels the job when the user stops the plan", async () => {
    const { h, slow } = slowHarness(200);
    const controller = new AbortController();
    const run = h.run(await h.prepare({ goal: "Generate music", steps: [musicStep] }), {
      signal: controller.signal,
    });
    await new Promise((r) => setTimeout(r, 20));
    controller.abort();
    const result = await run;
    expect(result.status).toBe("cancelled");
    expect((await slow.get("job_sim_1" as never)).state).toBe("cancelled");
  });

  it("cancels a job that times out, so it stops billing and adds no asset later (REL-02)", async () => {
    const { h, slow } = slowHarness(150);
    const deps = (h.executor as unknown as { deps: { policy: TantraPolicy } }).deps;
    deps.policy = { ...deps.policy, autopilot: { ...deps.policy.autopilot, maxWallClockMs: 20 } };
    const assetsBefore = (await h.snapshot()).assets.length;
    const result = await h.run(await h.prepare({ goal: "Generate music", steps: [musicStep] }));
    expect(result.error?.code).toBe("PROVIDER_TIMEOUT");
    expect((await slow.get("job_sim_1" as never)).state).toBe("cancelled");
    await new Promise((r) => setTimeout(r, 200));
    expect((await h.snapshot()).assets).toHaveLength(assetsBefore);
  });

  it("cancels a job stopped while it was still being submitted (REL-02)", async () => {
    const { h, slow } = slowHarness(150);
    const controller = new AbortController();
    const submit = slow.submit.bind(slow);
    slow.submit = async (request) => {
      controller.abort(); // the user stops before the job id is known
      return submit(request);
    };
    const result = await h.run(await h.prepare({ goal: "Generate music", steps: [musicStep] }), {
      signal: controller.signal,
    });
    expect(result.status).toBe("cancelled");
    await new Promise((r) => setTimeout(r, 0));
    expect((await slow.get("job_sim_1" as never)).state).toBe("cancelled");
  });

  it("does not block the user's own edits while a job runs", async () => {
    const { h } = slowHarness(60);
    const run = h.run(
      await h.prepare({
        goal: "Generate and place",
        steps: [
          musicStep,
          {
            id: "s2",
            tool: "timeline.add_asset",
            input: { asset: "@s1.asset", track: "track_a1", startSec: 23 },
          },
        ],
      }),
    );
    await new Promise((r) => setTimeout(r, 10));
    const userEdit = await h.sim.applyUserCommand({
      type: "clip.set_volume",
      clipId: "clip_vo",
      volumePercent: 80,
    } as EditorCommand);
    expect(userEdit.status).toBe("success");
    expect((await run).status).toBe("committed");
  });

  it("asks before expensive generation, even in autopilot", async () => {
    const h = new EngineHarness(twoScenes());
    const { decision } = await h.prepare({
      goal: "Long music",
      steps: [
        { id: "s1", tool: "media.generate_music", input: { prompt: "ambient pads", durationSec: 300 } },
      ],
    });
    expect(decision.decision).toBe("approve");
    expect(decision.triggered.map((t) => t.id)).toEqual(["expensive_generation"]);
  });

  it("checks the generated length and rolls back a mismatch", async () => {
    const h = new EngineHarness(twoScenes());
    // A media service that returns 10 s when 23 s was asked.
    const original = h.sim.registerAsset.bind(h.sim);
    h.sim.registerAsset = (asset) =>
      original(asset.duration ? { ...asset, duration: { ...asset.duration, value: 10 * 48000 } } : asset);
    const result = await h.run(await h.prepare({ goal: "Generate music", steps: [musicStep] }));
    expect(result.status).toBe("rolled_back");
    expect(result.error?.message).toContain("length: expected 23 s ± 0.5 s, got 10 s");
    // The (wrong) asset still exists and may have cost money, so it is reported as kept.
    expect(result.keptAssets).toHaveLength(1);
    expect(findAsset(await h.snapshot(), result.keptAssets[0]!.id)).toBeDefined();
  });
});
