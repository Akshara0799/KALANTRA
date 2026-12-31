import { describe, expect, it } from "vitest";
import {
  findClip,
  framesToSeconds,
  structuralFingerprint,
  type EditorCommand,
  type ProjectSnapshot,
} from "@kalantra/tantra-contracts";
import type { EditorPort } from "@kalantra/tantra-core";
import { buildSnapshot } from "./compact-project";
import { EngineHarness } from "./harness";
import { loadFixture } from "./load";

const twoScenes = () => buildSnapshot(loadFixture("two-scenes"));

/** Talk clip with a transcript (seed-027 layout). V1: intro [0,10s), body [10,50s). */
const talk = () =>
  buildSnapshot({
    tracks: [
      {
        id: "track_v1",
        kind: "video",
        clips: [
          { id: "clip_intro", label: "Introduction", asset: "a_intro", start: 0, duration: 10 },
          { id: "clip_body", label: "Talk", asset: "asset_talk", start: 10, duration: 40 },
        ],
      },
    ],
  });

const clipOf = (s: ProjectSnapshot, id: string) => findClip(s, id)?.clip;

describe("golden plan A: trim the selected clip", () => {
  it("validates, is allowed in autopilot, executes, verifies and commits as one undo step", async () => {
    const h = new EngineHarness(twoScenes());
    const prepared = await h.prepare({
      goal: "Remove the first 5 seconds of Demo",
      steps: [{ id: "s1", tool: "timeline.trim_clip", input: { clip: "clip_demo", trimStartSec: 5 } }],
    });
    expect(prepared.validated.ok).toBe(true);
    expect(prepared.validated.steps[0]!.preview).toBe("Trim 5 s from the start of Demo (15 s -> 10 s).");
    expect(prepared.decision.decision).toBe("allow");

    const result = await h.run(prepared);
    expect(result.status).toBe("committed");
    expect(result.steps[0]!.verification?.passed).toBe(true);
    expect(clipOf(await h.snapshot(), "clip_demo")).toMatchObject({ startFrame: 390, durationFrames: 300 });
    expect(h.sim.undoDepth).toBe(1);
    expect((await h.ledger.list())[0]).toMatchObject({ status: "committed", txId: result.txId });
  });

  it("resolves short handles, which is how the LLM refers to clips", async () => {
    const h = new EngineHarness(twoScenes());
    // Handles: tracks T1..T3; clips in track order: C1 intro, C2 demo, C3 bgm, C4 vo.
    const prepared = await h.prepare(
      {
        goal: "Lower the music",
        steps: [{ id: "s1", tool: "timeline.set_clip_volume", input: { clip: "C3", volumePercent: 25 } }],
      },
      { allowRawIds: false },
    );
    expect(prepared.validated.ok).toBe(true);
    expect((await h.run(prepared)).status).toBe("committed");
    expect(clipOf(await h.snapshot(), "clip_bgm")?.volumePercent).toBe(25);
  });

  it("rejects references that were never issued, instead of guessing", async () => {
    const h = new EngineHarness(twoScenes());
    const prepared = await h.prepare(
      {
        goal: "x",
        steps: [{ id: "s1", tool: "timeline.trim_clip", input: { clip: "C99", trimStartSec: 1 } }],
      },
      { allowRawIds: false },
    );
    expect(prepared.validated.issues.map((i) => i.code)).toEqual(["UNKNOWN_REF"]);
    expect((await h.run(prepared)).status).toBe("rejected");
    expect(h.sim.undoDepth).toBe(0);
  });

  it("turns an impossible trim into a question for the user", async () => {
    const h = new EngineHarness(twoScenes());
    const prepared = await h.prepare({
      goal: "x",
      steps: [{ id: "s1", tool: "timeline.trim_clip", input: { clip: "clip_intro", trimStartSec: 20 } }],
    });
    const issue = prepared.validated.issues[0]!;
    expect(issue.code).toBe("OUT_OF_RANGE");
    expect(issue.askUser?.question).toContain("only 8 s long");
  });

  it("refuses tools that are not available in the project", async () => {
    const snapshot = twoScenes();
    snapshot.capabilities.tools = ["timeline.split_clip"];
    const h = new EngineHarness(snapshot);
    const prepared = await h.prepare({
      goal: "x",
      steps: [{ id: "s1", tool: "timeline.trim_clip", input: { clip: "clip_intro", trimStartSec: 1 } }],
    });
    expect(prepared.validated.issues.map((i) => i.code)).toEqual(["TOOL_UNAVAILABLE"]);
  });
});

describe("multi-step plan with step outputs (seed-027)", () => {
  const plan = {
    goal: "Move the product section before the introduction",
    steps: [
      { id: "s1", tool: "timeline.split_clip", input: { clip: "clip_body", atSec: 25 } },
      { id: "s2", tool: "timeline.split_clip", input: { clip: "@s1.right", atSec: 38 } },
      {
        id: "s3",
        tool: "timeline.move_clip",
        input: { clip: "@s2.left", toStartSec: 0, onOverlap: "insert" },
      },
    ],
  };

  it("runs all steps in one transaction and verifies each", async () => {
    const h = new EngineHarness(talk());
    const prepared = await h.prepare(plan);
    expect(prepared.validated.ok).toBe(true);
    expect(prepared.validated.steps.map((s) => s.checkedNow)).toEqual([true, false, false]);
    const result = await h.run(prepared);
    expect(result.status, JSON.stringify(result.error)).toBe("committed");
    expect(result.steps.every((s) => s.verification?.passed)).toBe(true);

    const v1 = (await h.snapshot()).sequence.tracks[0]!.clips.map((c) => [
      c.label,
      c.startFrame / 30,
      c.durationFrames / 30,
      c.sourceInFrame / 30,
    ]);
    expect(v1).toEqual([
      ["Talk", 0, 13, 15], // the product section (source 15-28 s) now opens the video
      ["Introduction", 13, 10, 0],
      ["Talk", 23, 15, 0],
      ["Talk", 51, 12, 28], // gap at 36-51 s is where the section used to be
    ]);
    expect(h.sim.undoDepth).toBe(1);
  });

  it("rolls back everything when a later step fails", async () => {
    const h = new EngineHarness(talk());
    const before = structuralFingerprint(await h.snapshot());
    h.sim.injectFailure({ commandType: "clip.move", error: { code: "INTERNAL_ERROR", retryable: false } });
    const result = await h.run(await h.prepare(plan));
    expect(result.status).toBe("rolled_back");
    expect(result.steps.map((s) => s.status)).toEqual(["succeeded", "succeeded", "failed"]);
    expect(structuralFingerprint(await h.snapshot())).toBe(before);
    expect(h.sim.undoDepth).toBe(0);
    expect((await h.ledger.list())[0]!.status).toBe("rolled_back");
  });

  it("retries a transient failure once", async () => {
    const h = new EngineHarness(talk());
    h.sim.injectFailure({
      commandType: "clip.move",
      error: { code: "INTERNAL_ERROR", retryable: true },
    });
    const result = await h.run(await h.prepare(plan));
    expect(result.status).toBe("committed");
    expect(result.steps[2]!.results).toHaveLength(1);
  });

  it("does not retry a transaction conflict inside the open transaction (audit REL-07)", async () => {
    const h = new EngineHarness(talk());
    h.sim.injectFailure({
      commandType: "clip.move",
      error: { code: "TRANSACTION_CONFLICT", retryable: true },
    });
    const result = await h.run(await h.prepare(plan));
    expect(result.status).toBe("rolled_back");
    expect(result.error?.code).toBe("TRANSACTION_CONFLICT");
  });
});

describe("later steps checked against the dry run (audit COR-06)", () => {
  const plan = {
    goal: "Split the talk and trim the second part",
    steps: [
      { id: "s1", tool: "timeline.split_clip", input: { clip: "clip_body", atSec: 25 } },
      { id: "s2", tool: "timeline.trim_clip", input: { clip: "@s1.right", trimEndSec: 999 } },
    ],
  };

  it("asks before approval when a later step cannot work as planned", async () => {
    const h = new EngineHarness(talk());
    const prepared = await h.prepare(plan);
    const ask = prepared.validated.issues.find((i) => i.askUser);
    expect(ask).toMatchObject({ stepId: "s2", code: "OUT_OF_RANGE" });
    expect(ask?.askUser?.question).toMatch(/is only .* long\. Do you want to delete it/);
  });

  it("without a dry run the same plan is only found at run time", async () => {
    const h = new EngineHarness(talk());
    const prepared = await h.prepare(plan, { allowRawIds: true, simulate: false });
    expect(prepared.validated.issues).toEqual([]);
  });
});

describe("verification catches an editor that misbehaves", () => {
  /** Wraps the simulator and tampers with commands or results. */
  const tamper = (
    sim: EditorPort,
    hooks: { command?: (c: EditorCommand) => EditorCommand; stripModified?: boolean },
  ): EditorPort => ({
    getSnapshot: () => sim.getSnapshot(),
    beginTransaction: (o) => sim.beginTransaction(o),
    commit: (t) => sim.commit(t),
    rollback: (t) => sim.rollback(t),
    undo: (t) => sim.undo(t),
    subscribe: (l) => sim.subscribe(l),
    async execute(txId, command) {
      const result = await sim.execute(txId, hooks.command ? hooks.command(command) : command);
      return hooks.stripModified ? { ...result, changes: { ...result.changes, clipsModified: [] } } : result;
    },
  });

  it("detects a wrong result even when the editor reports success", async () => {
    const h = new EngineHarness(twoScenes(), {
      editor: (sim) =>
        tamper(sim, {
          command: (c) => (c.type === "clip.trim" ? { ...c, trimStartFrames: c.trimStartFrames + 1 } : c),
        }),
    });
    const before = structuralFingerprint(await h.snapshot());
    const result = await h.run(
      await h.prepare({
        goal: "x",
        steps: [{ id: "s1", tool: "timeline.trim_clip", input: { clip: "clip_demo", trimStartSec: 5 } }],
      }),
    );
    expect(result.status).toBe("rolled_back");
    expect(result.error?.code).toBe("VERIFICATION_MISMATCH");
    expect(result.error?.message).toContain("duration (frames): expected 300, got 299");
    expect(structuralFingerprint(await h.snapshot())).toBe(before);
  });

  it("detects clips that changed without being reported", async () => {
    const h = new EngineHarness(twoScenes(), { editor: (sim) => tamper(sim, { stripModified: true }) });
    const result = await h.run(
      await h.prepare({
        goal: "x",
        steps: [{ id: "s1", tool: "timeline.delete_clips", input: { clips: ["clip_intro"], ripple: true } }],
      }),
    );
    expect(result.status).toBe("rolled_back");
    expect(result.error?.message).toContain("clip_demo changed but was not reported");
  });
});

describe("permissions and safeguards", () => {
  const deleteThree = buildSnapshot({
    tracks: [
      {
        id: "track_v1",
        kind: "video",
        clips: [
          { id: "clip_01", asset: "a1", start: 0, duration: 5 },
          { id: "clip_02", asset: "a2", start: 5, duration: 5 },
          { id: "clip_03", asset: "a3", start: 10, duration: 5 },
          { id: "clip_04", asset: "a4", start: 15, duration: 30 },
        ],
      },
    ],
  });

  it("asks before deleting several clips, even in autopilot (seed-016)", async () => {
    const h = new EngineHarness(deleteThree);
    const { decision } = await h.prepare({
      goal: "Delete clips 1-3",
      steps: [
        { id: "s1", tool: "timeline.delete_clips", input: { clips: ["clip_01", "clip_02", "clip_03"] } },
      ],
    });
    expect(decision.decision).toBe("approve");
    // 15 s of 45 s is also more than 25% of the sequence.
    expect(decision.triggered.map((t) => t.id)).toEqual([
      "multi_clip_delete",
      "large_timeline_removal",
      "batch_modify",
    ]);
  });

  it("asks before removing more than 25% of the sequence (seed-017)", async () => {
    const h = new EngineHarness(
      buildSnapshot({
        tracks: [{ id: "v", kind: "video", clips: [{ id: "m", asset: "a", start: 0, duration: 50 }] }],
      }),
    );
    const { decision } = await h.prepare({
      goal: "x",
      steps: [{ id: "s1", tool: "timeline.trim_clip", input: { clip: "m", trimStartSec: 40 } }],
    });
    expect(decision.decision).toBe("approve");
    expect(decision.triggered.map((t) => t.id)).toEqual(["large_timeline_removal"]);
  });

  it("refuses to touch a locked track (seed-018)", async () => {
    const snapshot = twoScenes();
    snapshot.sequence.tracks[1]!.locked = true;
    const h = new EngineHarness(snapshot);
    const prepared = await h.prepare({
      goal: "x",
      steps: [{ id: "s1", tool: "timeline.move_clip", input: { clip: "clip_bgm", toStartSec: 10 } }],
    });
    expect(prepared.decision.decision).toBe("deny");
    expect(prepared.validated.issues.map((i) => i.code)).toContain("TRACK_LOCKED");
    expect((await h.run(prepared)).status).toBe("rejected");
  });

  it("follows the autonomy mode for the same request (seed-019, seed-020)", async () => {
    const plan = {
      goal: "x",
      steps: [{ id: "s1", tool: "timeline.trim_clip", input: { clip: "clip_demo", trimEndSec: 3 } }],
    };
    const decisions: Record<string, string> = {};
    for (const mode of ["assistant", "copilot", "autopilot"] as const) {
      const h = new EngineHarness(twoScenes(), { mode });
      decisions[mode] = (await h.prepare(plan)).decision.decision;
    }
    expect(decisions).toEqual({ assistant: "deny", copilot: "approve", autopilot: "allow" });
  });

  const splitAndDeleteBoth = {
    goal: "Split the demo and remove both halves",
    steps: [
      { id: "s1", tool: "timeline.split_clip", input: { clip: "clip_demo", atSec: 15 } },
      { id: "s2", tool: "timeline.delete_clips", input: { clips: ["@s1.left", "@s1.right"] } },
    ],
  };

  it("sees at plan time what a step using an earlier step's output will remove", async () => {
    const h = new EngineHarness(twoScenes());
    const prepared = await h.prepare(splitAndDeleteBoth);
    // The dry run knows s2 deletes two clips, so the user is asked once, up front.
    expect(prepared.decision.triggered.map((t) => t.id)).toContain("multi_clip_delete");
    const s2 = prepared.validated.steps[1]!;
    expect(s2.previewCommands).toEqual([
      { type: "clip.delete", clipIds: ["clip_demo", "clip_preview_1"], ripple: expect.any(Boolean) },
    ]);
    const result = await h.run(prepared);
    expect(result.status).toBe("committed");
  });

  it("treats a placement that overwrites clips as removing them (SAF-02)", async () => {
    const h = new EngineHarness(twoScenes(), { mode: "autopilot" });
    // 30 s of product-demo.mp4 at 0 s on V1 covers Intro (0-8 s) and Demo (8-23 s) completely.
    const prepared = await h.prepare(
      {
        goal: "Lay the demo over the start",
        steps: [
          {
            id: "s1",
            tool: "timeline.add_asset",
            input: {
              asset: "a_demo",
              track: "track_v1",
              startSec: 0,
              durationSec: 30,
              onOverlap: "overwrite",
            },
          },
        ],
      },
      { allowRawIds: true },
    );
    expect(prepared.decision.decision).toBe("approve");
    expect(prepared.decision.triggered.map((t) => t.id)).toEqual(
      expect.arrayContaining(["multi_clip_delete", "large_timeline_removal"]),
    );
  });

  it("asks before an overwrite that only cuts part of one clip (SAF-02)", async () => {
    const h = new EngineHarness(twoScenes(), { mode: "autopilot" });
    const prepared = await h.prepare(
      {
        goal: "Move the intro onto the demo",
        steps: [
          {
            id: "s1",
            tool: "timeline.move_clip",
            input: { clip: "clip_intro", toStartSec: 10, onOverlap: "overwrite" },
          },
        ],
      },
      { allowRawIds: true },
    );
    // Reversible on its own, but it removes 8 s of Demo: judged as a destructive edit.
    expect(prepared.decision.decision).toBe("approve");
    expect(prepared.decision.steps[0]!.base).toBe("approve");
  });

  it("previews a step on the clip an earlier step created, not on another new clip", async () => {
    const h = new EngineHarness(twoScenes());
    const prepared = await h.prepare(
      {
        goal: "Add two clips and fade out the last",
        steps: [
          {
            id: "s1",
            tool: "timeline.add_asset",
            input: { asset: "a_intro", track: "track_v1", startSec: 23 },
          },
          {
            id: "s2",
            tool: "timeline.add_asset",
            input: { asset: "a_demo", track: "track_v1", startSec: 40 },
          },
          {
            id: "s3",
            tool: "timeline.apply_transition",
            input: { clip: "@s2.clip", edge: "out", type: "fade_out", durationSec: 2 },
          },
        ],
      },
      { allowRawIds: true },
    );
    const s3 = prepared.validated.steps[2]!;
    // Each step is dry-run on the result of the one before: the new clips are
    // clip_preview_1 and clip_preview_2, and the fade targets the second.
    expect(JSON.stringify(s3.previewCommands)).toContain("clip_preview_2");
    expect(s3.preview).toContain("product-demo.mp4");
    const result = await h.run(prepared);
    expect(result.status).toBe("committed");
  });

  it("judges a split's half by its own length, not the whole clip's", async () => {
    const h = new EngineHarness(twoScenes());
    const snapshot = await h.snapshot();
    const demo = snapshot.sequence.tracks.flatMap((t) => t.clips).find((c) => c.id === "clip_demo")!;
    const startSec = framesToSeconds(demo.startFrame, snapshot.sequence.rate);
    const prepared = await h.prepare({
      goal: "Cut a moment off the start of the demo",
      steps: [
        { id: "s1", tool: "timeline.split_clip", input: { clip: "clip_demo", atSec: startSec + 1 } },
        { id: "s2", tool: "timeline.delete_clips", input: { clips: ["@s1.left"] } },
      ],
    });
    // One second out of the sequence is not a large removal.
    expect(prepared.decision.triggered.map((t) => t.id)).not.toContain("large_timeline_removal");
    const s2 = prepared.validated.steps[1]!;
    expect(s2.previewBefore).toBeDefined();
  });

  it("stops and asks again when a step turns out riskier than what was approved", async () => {
    const h = new EngineHarness(twoScenes());
    // Without a dry run (an editor that cannot simulate), s2's targets are unknown at plan time.
    const prepared = await h.prepare(splitAndDeleteBoth, { allowRawIds: true, simulate: false });
    // Statically, s2's targets are unknown: only the base 'approve' for a delete applies.
    expect(prepared.decision.triggered).toEqual([]);
    const before = structuralFingerprint(await h.snapshot());
    const first = await h.run(prepared);
    expect(first.status).toBe("needs_approval");
    expect(first.requiredApproval?.triggered.map((t) => t.id)).toContain("multi_clip_delete");
    expect(structuralFingerprint(await h.snapshot())).toBe(before);

    // The user approves the stricter decision; a new run (new plan id) goes through.
    const second = await h.run({ ...prepared, planId: "plan_again" }, { approved: first.requiredApproval! });
    expect(second.status).toBe("committed");
  });
});

describe("execution safety", () => {
  const trim = {
    goal: "x",
    steps: [{ id: "s1", tool: "timeline.trim_clip", input: { clip: "clip_demo", trimEndSec: 2 } }],
  };

  it("refuses a plan made before the user edited the project", async () => {
    const h = new EngineHarness(twoScenes());
    const prepared = await h.prepare(trim);
    await h.sim.applyUserCommand({
      type: "clip.set_volume",
      clipId: "clip_bgm",
      volumePercent: 50,
    } as EditorCommand);
    const result = await h.run(prepared);
    expect(result).toMatchObject({ status: "rejected", error: { code: "STALE_REVISION" } });
  });

  it("never runs the same plan twice", async () => {
    const h = new EngineHarness(twoScenes());
    const prepared = await h.prepare(trim);
    const [a, b] = await Promise.all([h.run(prepared), h.run(prepared)]);
    expect(a).toBe(b);
    expect(h.sim.undoDepth).toBe(1);
    expect(clipOf(await h.snapshot(), "clip_demo")?.durationFrames).toBe(390);
  });

  it("cancels cleanly", async () => {
    const h = new EngineHarness(twoScenes());
    const controller = new AbortController();
    controller.abort();
    const result = await h.run(await h.prepare(trim), { signal: controller.signal });
    expect(result.status).toBe("cancelled");
    expect(h.sim.undoDepth).toBe(0);
    expect(h.sim.isTransactionOpen).toBe(false);
  });

  it("runs read steps and returns their result", async () => {
    const h = new EngineHarness(twoScenes());
    const result = await h.run(
      await h.prepare({ goal: "Describe", steps: [{ id: "s1", tool: "project.summary", input: {} }] }),
    );
    expect(result.status).toBe("committed");
    expect(result.steps[0]!.readResult).toMatchObject({
      durationSec: 23,
      tracks: [{ clipCount: 2 }, { clipCount: 1 }, { clipCount: 1 }],
    });
    expect(h.sim.undoDepth).toBe(0);
  });
});

describe("undo of a Tantra change", () => {
  it("restores the exact earlier project and verifies it", async () => {
    const h = new EngineHarness(twoScenes());
    const original = structuralFingerprint(await h.snapshot());
    await h.run(
      await h.prepare({
        goal: "Trim",
        steps: [{ id: "s1", tool: "timeline.trim_clip", input: { clip: "clip_demo", trimEndSec: 2 } }],
      }),
    );
    // X1 = the most recent Tantra transaction.
    const prepared = await h.prepare(
      {
        goal: "Undo that",
        steps: [{ id: "s1", tool: "history.undo_tantra_transaction", input: { transaction: "X1" } }],
      },
      { allowRawIds: false },
    );
    expect(prepared.validated.ok).toBe(true);
    const result = await h.run(prepared);
    expect(result).toMatchObject({ kind: "undo", status: "committed" });
    expect(result.steps[0]!.verification?.checks[0]?.name).toBe(
      "timeline matches its state before that change",
    );
    expect(structuralFingerprint(await h.snapshot())).toBe(original);
  });

  it("refuses when later edits depend on the change", async () => {
    const h = new EngineHarness(twoScenes());
    await h.run(
      await h.prepare({
        goal: "Trim",
        steps: [{ id: "s1", tool: "timeline.trim_clip", input: { clip: "clip_demo", trimEndSec: 2 } }],
      }),
    );
    await h.sim.applyUserCommand({
      type: "clip.set_volume",
      clipId: "clip_bgm",
      volumePercent: 50,
    } as EditorCommand);
    const result = await h.run(
      await h.prepare(
        {
          goal: "Undo",
          steps: [{ id: "s1", tool: "history.undo_tantra_transaction", input: { transaction: "X1" } }],
        },
        { allowRawIds: false },
      ),
    );
    expect(result).toMatchObject({ status: "rolled_back", error: { code: "TRANSACTION_CONFLICT" } });
  });

  it("must be a plan of its own", async () => {
    const h = new EngineHarness(twoScenes());
    await h.run(
      await h.prepare({
        goal: "Trim",
        steps: [{ id: "s1", tool: "timeline.trim_clip", input: { clip: "clip_demo", trimEndSec: 2 } }],
      }),
    );
    const prepared = await h.prepare(
      {
        goal: "x",
        steps: [
          { id: "s1", tool: "history.undo_tantra_transaction", input: { transaction: "X1" } },
          { id: "s2", tool: "timeline.set_clip_volume", input: { clip: "C3", volumePercent: 10 } },
        ],
      },
      { allowRawIds: false },
    );
    expect(prepared.validated.issues.map((i) => i.code)).toContain("UNDO_NOT_ALONE");
  });
});
