import { beforeEach, describe, expect, it } from "vitest";
import {
  ProjectSnapshotSchema,
  findClip,
  structuralFingerprint,
  type EditorCommand,
  type ProjectSnapshot,
  type TxId,
} from "@kalantra/tantra-contracts";
import { isPortError } from "@kalantra/tantra-core";
import { EditorSim } from "./editor-sim";

const clock = { now: () => 0, isoNow: () => "2026-12-12T00:00:00.000Z" };

/** 30 fps. V1: intro [0,240) demo [240,690). A1: music [0,690), locked track A2. */
function fixture(): ProjectSnapshot {
  return ProjectSnapshotSchema.parse({
    capturedAt: clock.isoNow(),
    revision: 0,
    project: { id: "p", name: "Test" },
    sequence: {
      id: "s",
      name: "Main",
      rate: { num: 30, den: 1 },
      width: 1920,
      height: 1080,
      durationFrames: 690,
      tracks: [
        {
          id: "v1",
          name: "V1",
          kind: "video",
          index: 0,
          clips: [
            { id: "intro", label: "Intro", assetId: "a_intro", startFrame: 0, durationFrames: 240 },
            { id: "demo", label: "Demo", assetId: "a_demo", startFrame: 240, durationFrames: 450 },
          ],
        },
        {
          id: "a1",
          name: "A1",
          kind: "audio",
          index: 0,
          clips: [{ id: "music", assetId: "a_music", startFrame: 0, durationFrames: 690 }],
        },
        {
          id: "a2",
          name: "A2",
          kind: "audio",
          index: 1,
          locked: true,
          clips: [{ id: "vo", assetId: "a_vo", startFrame: 30, durationFrames: 300 }],
        },
      ],
    },
    assets: [
      {
        id: "a_intro",
        name: "intro.mp4",
        mediaType: "video",
        origin: "imported",
        duration: { value: 360, rate: { num: 30, den: 1 } },
      },
      {
        id: "a_demo",
        name: "demo.mp4",
        mediaType: "video",
        origin: "imported",
        duration: { value: 1200, rate: { num: 30, den: 1 } },
      },
      {
        id: "a_music",
        name: "music.wav",
        mediaType: "audio",
        origin: "imported",
        duration: { value: 2_880_000, rate: { num: 48000, den: 1 } },
      },
      {
        id: "a_vo",
        name: "vo.wav",
        mediaType: "audio",
        origin: "imported",
        duration: { value: 300, rate: { num: 30, den: 1 } },
      },
      { id: "a_still", name: "logo.png", mediaType: "image", origin: "imported", duration: null },
      {
        id: "a_offline",
        name: "gone.mp4",
        mediaType: "video",
        origin: "imported",
        status: "missing",
        duration: { value: 300, rate: { num: 30, den: 1 } },
      },
    ],
    selection: { clipIds: ["intro"] },
    playheadFrame: 0,
    capabilities: { tools: [] },
  });
}

let sim: EditorSim;
beforeEach(() => {
  sim = new EditorSim({ initial: fixture(), clock });
});

async function run(...commands: EditorCommand[]) {
  const { txId } = await sim.beginTransaction({ label: "test", origin: "tantra" });
  const results = [];
  for (const c of commands) results.push(await sim.execute(txId, c));
  return { txId, results };
}

const clip = async (id: string) => findClip(await sim.getSnapshot(), id)?.clip;
const cmd = (c: Record<string, unknown>) => c as unknown as EditorCommand;

describe("clip.trim", () => {
  it("trims the head in place: start moves, end stays", async () => {
    const { results } = await run(cmd({ type: "clip.trim", clipId: "demo", trimStartFrames: 150 }));
    expect(results[0]!.status).toBe("success");
    expect(await clip("demo")).toMatchObject({ startFrame: 390, durationFrames: 300, sourceInFrame: 150 });
  });

  it("ripple trim of the head keeps the start and pulls later clips in", async () => {
    await run(cmd({ type: "clip.trim", clipId: "intro", trimStartFrames: 60, ripple: true }));
    expect(await clip("intro")).toMatchObject({ startFrame: 0, durationFrames: 180, sourceInFrame: 60 });
    expect(await clip("demo")).toMatchObject({ startFrame: 180 });
    expect((await sim.getSnapshot()).sequence.durationFrames).toBe(690); // music still ends at 690
  });

  it("rejects removing the whole clip", async () => {
    const { results } = await run(cmd({ type: "clip.trim", clipId: "intro", trimStartFrames: 240 }));
    expect(results[0]).toMatchObject({ status: "failed", error: { code: "INVALID_TIME_RANGE" } });
    expect(await clip("intro")).toMatchObject({ durationFrames: 240 });
  });

  it("refuses locked tracks", async () => {
    const { results } = await run(cmd({ type: "clip.trim", clipId: "vo", trimEndFrames: 10 }));
    expect(results[0]!.error?.code).toBe("TRACK_LOCKED");
  });
});

describe("clip.split", () => {
  it("splits inside the clip and offsets the right part's source", async () => {
    const { results } = await run(cmd({ type: "clip.split", clipId: "demo", atFrame: 300 }));
    const rightId = results[0]!.changes.clipsCreated[0]!;
    expect(await clip("demo")).toMatchObject({ startFrame: 240, durationFrames: 60 });
    expect(await clip(rightId)).toMatchObject({ startFrame: 300, durationFrames: 390, sourceInFrame: 60 });
    expect(results[0]!.changes.clipsModified).toEqual(["demo"]);
  });

  it("rejects a split on the clip boundary", async () => {
    const { results } = await run(cmd({ type: "clip.split", clipId: "demo", atFrame: 240 }));
    expect(results[0]!.error?.code).toBe("INVALID_TIME_RANGE");
  });
});

describe("clip.move", () => {
  it("rejects overlaps by default", async () => {
    const { results } = await run(cmd({ type: "clip.move", clipId: "intro", toStartFrame: 300 }));
    expect(results[0]!.error?.code).toBe("OVERLAP_CONFLICT");
  });

  it("insert mode splits the clip at the insert point and shifts the rest", async () => {
    const { results } = await run(
      cmd({ type: "clip.move", clipId: "intro", toStartFrame: 300, onOverlap: "insert" }),
    );
    expect(results[0]!.status).toBe("success");
    const snap = await sim.getSnapshot();
    const v1 = snap.sequence.tracks[0]!.clips.map((c) => [c.id, c.startFrame, c.durationFrames]);
    // demo split at 300: [240,300) stays, intro at [300,540), demo's right half shifted to 540.
    expect(v1).toEqual([
      ["demo", 240, 60],
      ["intro", 300, 240],
      ["clip_sim_1", 540, 390],
    ]);
  });

  it("overwrite mode removes what is underneath", async () => {
    await run(cmd({ type: "clip.move", clipId: "intro", toStartFrame: 600, onOverlap: "overwrite" }));
    expect(await clip("demo")).toMatchObject({ startFrame: 240, durationFrames: 360 });
    expect(await clip("intro")).toMatchObject({ startFrame: 600 });
  });

  it("refuses a video clip on an audio track", async () => {
    const { results } = await run(
      cmd({ type: "clip.move", clipId: "intro", toStartFrame: 0, toTrackId: "a1" }),
    );
    expect(results[0]!.error?.code).toBe("INVALID_ARGUMENT");
  });
});

describe("clip.delete", () => {
  it("ripple delete closes the gap", async () => {
    const { results } = await run(cmd({ type: "clip.delete", clipIds: ["intro"], ripple: true }));
    expect(results[0]!.changes).toMatchObject({ clipsDeleted: ["intro"], clipsModified: ["demo"] });
    expect(await clip("demo")).toMatchObject({ startFrame: 0 });
    expect((await sim.getSnapshot()).selection.clipIds).toEqual([]);
  });

  it("is atomic: a locked clip in the list fails the whole command", async () => {
    const { results } = await run(cmd({ type: "clip.delete", clipIds: ["intro", "vo"] }));
    expect(results[0]!.error?.code).toBe("TRACK_LOCKED");
    expect(await clip("intro")).toBeDefined();
  });
});

describe("clip.insert", () => {
  it("defaults to the remaining source length, converted to the sequence rate", async () => {
    const { results } = await run(
      cmd({ type: "clip.insert", assetId: "a_music", trackId: "a1", startFrame: 690, sourceInFrame: 0 }),
    );
    const id = results[0]!.changes.clipsCreated[0]!;
    expect(await clip(id)).toMatchObject({ startFrame: 690, durationFrames: 1800 }); // 60 s at 30 fps
  });

  it("requires a duration for stills and refuses offline media", async () => {
    const still = await run(cmd({ type: "clip.insert", assetId: "a_still", trackId: "v1", startFrame: 690 }));
    expect(still.results[0]!.error?.code).toBe("INVALID_ARGUMENT");
    await sim.rollback(still.txId);
    const offline = await run(
      cmd({ type: "clip.insert", assetId: "a_offline", trackId: "v1", startFrame: 690 }),
    );
    expect(offline.results[0]!.error?.code).toBe("ASSET_OFFLINE");
  });
});

describe("transition.apply", () => {
  it("sets both sides of a between-transition on adjacent clips", async () => {
    await run(
      cmd({
        type: "transition.apply",
        clipId: "intro",
        edge: "between",
        adjacentClipId: "demo",
        transitionType: "cross_dissolve",
        durationFrames: 30,
      }),
    );
    expect((await clip("intro"))?.transitionOut).toEqual({ type: "cross_dissolve", durationFrames: 30 });
    expect((await clip("demo"))?.transitionIn).toEqual({ type: "cross_dissolve", durationFrames: 30 });
  });

  it("rejects clips that are not adjacent", async () => {
    const { results } = await run(
      cmd({
        type: "transition.apply",
        clipId: "intro",
        edge: "between",
        adjacentClipId: "music",
        transitionType: "cross_dissolve",
        durationFrames: 30,
      }),
    );
    expect(results[0]!.error?.code).toBe("INVALID_ARGUMENT"); // different tracks
  });
});

describe("transactions", () => {
  it("shows in-progress state inside the transaction and commits as one undo step", async () => {
    const { txId } = await run(
      cmd({ type: "clip.trim", clipId: "intro", trimEndFrames: 30 }),
      cmd({ type: "clip.set_volume", clipId: "music", volumePercent: 40 }),
    );
    // The revision moves only on commit (audit COR-04).
    expect((await sim.getSnapshot()).revision).toBe(0);
    const outcome = await sim.commit(txId);
    expect(outcome).toMatchObject({ outcome: "committed", revision: 1 });
    expect(sim.undoDepth).toBe(1);
    const snap = await sim.getSnapshot();
    expect(snap.recentActions.at(-1)).toMatchObject({ txId, origin: "tantra" });
  });

  it("rollback restores the exact pre-transaction state", async () => {
    const before = structuralFingerprint(await sim.getSnapshot());
    const { txId } = await run(cmd({ type: "clip.delete", clipIds: ["intro", "demo"], ripple: true }));
    await sim.rollback(txId);
    expect(structuralFingerprint(await sim.getSnapshot())).toBe(before);
    expect((await sim.getSnapshot()).revision).toBe(0);
  });

  it("allows only one open transaction and blocks user edits meanwhile", async () => {
    await sim.beginTransaction({ label: "a", origin: "tantra" });
    await expect(sim.beginTransaction({ label: "b", origin: "tantra" })).rejects.toSatisfy(isPortError);
    const user = await sim.applyUserCommand(
      cmd({ type: "clip.set_volume", clipId: "music", volumePercent: 10 }),
    );
    expect(user.error?.code).toBe("TRANSACTION_CONFLICT");
  });

  it("rejects commands for a transaction that is not open", async () => {
    await expect(
      sim.execute("tx_nope" as TxId, cmd({ type: "clip.set_volume", clipId: "music", volumePercent: 10 })),
    ).rejects.toSatisfy(isPortError);
  });
});

describe("undo", () => {
  it("restores the pre-transaction content with a new revision", async () => {
    const before = structuralFingerprint(await sim.getSnapshot());
    const { txId } = await run(cmd({ type: "clip.split", clipId: "demo", atFrame: 300 }));
    await sim.commit(txId);
    const outcome = await sim.undo(txId);
    const snap = await sim.getSnapshot();
    expect(structuralFingerprint(snap)).toBe(before);
    expect(outcome.revision).toBe(2);
    expect(snap.revision).toBe(2);
  });

  it("refuses to undo a transaction that later edits depend on", async () => {
    const { txId } = await run(cmd({ type: "clip.trim", clipId: "intro", trimEndFrames: 30 }));
    await sim.commit(txId);
    await sim.applyUserCommand(cmd({ type: "clip.set_volume", clipId: "music", volumePercent: 10 }));
    await expect(sim.undo(txId)).rejects.toMatchObject({ error: { code: "TRANSACTION_CONFLICT" } });
  });
});

describe("failure injection", () => {
  it("fails matching commands the given number of times", async () => {
    sim.injectFailure({ commandType: "clip.set_volume", error: { code: "INTERNAL_ERROR" }, times: 1 });
    const { results } = await run(
      cmd({ type: "clip.set_volume", clipId: "music", volumePercent: 40 }),
      cmd({ type: "clip.set_volume", clipId: "music", volumePercent: 40 }),
    );
    expect(results.map((r) => r.status)).toEqual(["failed", "success"]);
  });
});

describe("events", () => {
  it("emits transaction and change events on commit", async () => {
    const events: string[] = [];
    sim.subscribe((e) => events.push(e.type));
    const { txId } = await run(cmd({ type: "clip.set_volume", clipId: "music", volumePercent: 40 }));
    await sim.commit(txId);
    expect(events).toEqual(["transaction.finished", "project.changed"]);
  });
});

describe("a sim started from a saved project", () => {
  it("continues clip and transaction ids after the ones already in it", async () => {
    const first = await run(cmd({ type: "clip.split", clipId: "demo", atFrame: 300 }));
    await sim.commit(first.txId);
    const saved = await sim.getSnapshot();
    const createdBefore = first.results[0]!.changes.clipsCreated[0]!;

    sim = new EditorSim({ initial: saved, clock });
    const second = await run(cmd({ type: "clip.split", clipId: createdBefore, atFrame: 400 }));
    expect(second.results[0]!.changes.clipsCreated[0]).not.toBe(createdBefore);
    expect(second.txId).not.toBe(first.txId);
  });

  it("can undo after a reload when the undo history was saved with the project (N-10)", async () => {
    const original = await sim.getSnapshot();
    const { txId } = await run(cmd({ type: "clip.set_volume", clipId: "music", volumePercent: 40 }));
    await sim.commit(txId);
    const saved = JSON.parse(JSON.stringify(await sim.getSnapshot())) as typeof original;
    const history = JSON.parse(JSON.stringify(sim.exportHistory())) as ReturnType<EditorSim["exportHistory"]>;

    sim = new EditorSim({ initial: saved, clock, history });
    expect(sim.undoDepth).toBe(1);
    expect((await sim.undo(txId)).outcome).toBe("rolled_back");
    expect(structuralFingerprint(await sim.getSnapshot())).toBe(structuralFingerprint(original));
  });

  it("without the saved history, undo after a reload is refused, not guessed", async () => {
    const { txId } = await run(cmd({ type: "clip.set_volume", clipId: "music", volumePercent: 40 }));
    await sim.commit(txId);
    sim = new EditorSim({ initial: await sim.getSnapshot(), clock });
    await expect(sim.undo(txId)).rejects.toMatchObject({ error: { code: "TRANSACTION_CONFLICT" } });
  });
});
