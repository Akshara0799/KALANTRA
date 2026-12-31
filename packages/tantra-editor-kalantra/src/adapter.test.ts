import { describe, expect, it } from "vitest";
import {
  ProjectSnapshotSchema,
  structuralFingerprint,
  type ClipId,
  type EditorCommand,
  type EditorEvent,
  type ProjectSnapshot,
  type TrackId,
  type TxId,
} from "@kalantra/tantra-contracts";
import { isPortError } from "@kalantra/tantra-core";
import { editorPortChecks, referenceProject } from "@kalantra/tantra-conformance";
import { addedSteps, KalantraEditor } from "./adapter";
import { mapEngineError } from "./errors";
import { FakeKalantraEngine } from "./fake-engine";
import { engineId } from "./snapshot";
import { dbToPercent, framesToTicks, percentToDb, TICKS_PER_SECOND, ticksToFrames } from "./time";
import { pageTransport } from "./transport";

const clock = { now: () => 0, isoNow: () => "2026-12-22T00:00:00.000Z" };

function setup(project: ProjectSnapshot = referenceProject()) {
  const { engine, ids } = FakeKalantraEngine.fromSnapshot(project);
  const port = new KalantraEditor({ transport: engine, clock, pollMs: 0 });
  return { engine, ids, port };
}

async function clipBy(port: KalantraEditor, label: string) {
  const s = await port.getSnapshot();
  for (const track of s.sequence.tracks) {
    const clip = track.clips.find((c) => c.label === label);
    if (clip) return { snapshot: s, track, clip };
  }
  throw new Error(`no clip ${label}`);
}

async function run(port: KalantraEditor, command: EditorCommand) {
  const tx = await port.beginTransaction({ label: "Tantra: test", origin: "tantra" });
  const result = await port.execute(tx.txId, command);
  if (result.status === "success") await port.commit(tx.txId);
  else await port.rollback(tx.txId);
  return { tx, result };
}

describe("KalantraEditor on the fake engine conforms to EditorPort", () => {
  for (const check of editorPortChecks(async (project) => setup(project).port)) {
    it(`${check.id}: ${check.requirement}`, () => check.run());
  }
});

describe("time and volume conversion", () => {
  it("frames and ticks round-trip exactly at common rates", () => {
    for (const rate of [
      { num: 24, den: 1 },
      { num: 25, den: 1 },
      { num: 30000, den: 1001 },
      { num: 24000, den: 1001 },
      { num: 60, den: 1 },
    ]) {
      const t = framesToTicks(1, rate);
      expect(Number.isInteger(t)).toBe(true);
      expect(ticksToFrames(framesToTicks(123_456, rate), rate)).toBe(123_456);
    }
    expect(framesToTicks(1, { num: 30000, den: 1001 })).toBe(8_475_667_200);
    expect(framesToTicks(30, { num: 30, den: 1 })).toBe(TICKS_PER_SECOND);
    expect(ticksToFrames(-1, { num: 30, den: 1 })).toBe(-1);
    expect(ticksToFrames(framesToTicks(10, { num: 30, den: 1 }) - 1, { num: 30, den: 1 }, "nearest")).toBe(
      10,
    );
  });

  it("volume percent and dB convert both ways", () => {
    for (const p of [1, 30, 50, 100, 150, 200]) expect(dbToPercent(percentToDb(p))).toBe(p);
    expect(percentToDb(0)).toBe(-96);
    expect(dbToPercent(-96)).toBe(0);
    expect(dbToPercent(96)).toBe(200);
    expect(percentToDb(100)).toBe(0);
  });
});

describe("engine errors map to Tantra codes", () => {
  it.each([
    ["edit failed: track is locked", "TRACK_LOCKED"],
    ["edit failed: no such track item ClipId(9)", "CLIP_NOT_FOUND"],
    ["edit failed: no such track TrackId(9)", "TRACK_NOT_FOUND"],
    ["invalid parameters for `graphics.newText`: V2 is not free here", "OVERLAP_CONFLICT"],
    ["edit failed: not enough media (handles) for this trim", "INVALID_TIME_RANGE"],
    ["invalid parameters for `transition`: no room for a transition at this cut", "INVALID_TIME_RANGE"],
    ["command `clip.audioGain` is not available right now: nothing is selected", "PRECONDITION_FAILED"],
    ["edit failed: this edit would break sync: A2 is sync-locked", "PRECONDITION_FAILED"],
    ["invalid parameters for `timeline.move`: need `moves`", "INVALID_ARGUMENT"],
    ["unknown command `history.begin`", "UNSUPPORTED_OPERATION"],
    ["media: unreadable file", "INTERNAL_ERROR"],
  ])("%s -> %s", (message, code) => {
    expect(mapEngineError(new Error(message)).code).toBe(code);
  });

  it("marks bridge errors as retryable", () => {
    expect(mapEngineError(new Error("Kalantra is not running yet")).retryable).toBe(true);
    expect(mapEngineError("Kalantra did not answer within 30 s").retryable).toBe(true);
    expect(mapEngineError({ odd: true }).message).toBe("[object Object]");
  });
});

describe("undo history counting", () => {
  it("counts added steps below and at the engine limit", () => {
    expect(addedSteps(["a"], ["a", "b", "c"])).toBe(2);
    expect(addedSteps(["a", "b"], ["a", "b"])).toBe(0);
    expect(addedSteps(["a", "b", "c"], ["b", "c", "d"], 3)).toBe(1);
    expect(addedSteps(["a", "b", "c"], ["c", "x", "y"], 3)).toBe(2);
    expect(addedSteps(["a", "b", "c"], ["x"], 3)).toBe(0); // cleared and rewritten: no safe count
    // at the limit with repeating labels, the revision change decides
    expect(addedSteps(["g", "g", "g"], ["g", "g", "g"], 3, 1)).toBe(1);
    expect(addedSteps(["g", "g", "g"], ["g", "g", "g"], 3, 0)).toBe(0);
    expect(addedSteps(["g", "g", "g"], ["g", "g", "g"], 3, 5)).toBe(5);
  });

  it("rolls back correctly when the engine history is full", async () => {
    const { engine, port } = setup();
    const { clip } = await clipBy(port, "Background Music");
    for (let i = 0; i < 205; i++) {
      await engine.userEdit("clip.audioGain", { clips: [engineId(clip.id)], mode: "set", db: -i / 10 });
    }
    const start = await port.getSnapshot();
    const tx = await port.beginTransaction({ label: "Tantra: two", origin: "tantra" });
    await port.execute(tx.txId, { type: "clip.set_volume", clipId: clip.id, volumePercent: 40 });
    await port.execute(tx.txId, {
      type: "clip.trim",
      clipId: clip.id,
      trimStartFrames: 0,
      trimEndFrames: 5,
      ripple: false,
    });
    await port.rollback(tx.txId);
    expect(structuralFingerprint(await port.getSnapshot())).toBe(structuralFingerprint(start));
  });
});

describe("snapshot mapping", () => {
  it("reads the engine project as a valid snapshot with engine ids", async () => {
    const { port, ids } = setup();
    const s = await port.getSnapshot();
    expect(ProjectSnapshotSchema.safeParse(s).success).toBe(true);
    const intro = s.sequence.tracks[0]!.clips[0]!;
    expect(intro.id).toBe(String(ids.get("clip_intro")));
    expect(intro.label).toBe("Intro");
    expect(intro.durationFrames).toBe(240);
    expect(s.sequence.rate).toEqual({ num: 30, den: 1 });
    expect(s.sequence.tracks.map((t) => `${t.kind}${t.index}`)).toEqual(["video0", "audio0", "audio1"]);
    expect(s.sequence.tracks[2]!.locked).toBe(true);
    expect(s.assets.find((a) => a.name === "stock-music.wav")?.mediaType).toBe("audio");
    expect(s.assets.find((a) => a.name === "product-demo.mp4")?.duration?.value).toBe(1200);
    expect(s.capabilities.tools).toContain("timeline.trim_clip");
    expect(s.project.id).toBe("kalantra:Conformance project");
  });

  it("lists other sequences as assets only when they are used on the timeline", async () => {
    const { engine, port } = setup();
    const state = (engine as unknown as { state: { items: Array<Record<string, unknown>>; nextId: number } })
      .state;
    state.items.push({
      id: 999,
      name: "Sequence 01",
      type: "Sequence",
      duration: 0,
      video: true,
      audio: true,
    });
    const s = await port.getSnapshot();
    expect(s.assets.map((a) => a.name)).not.toContain("Sequence 01");
    expect(s.assets.map((a) => a.name)).not.toContain("Conformance project"); // the open sequence
  });

  it("shows a picture clip's linked sound as its volume", async () => {
    const { engine, ids, port } = setup();
    engine.link([ids.get("clip_intro")!, ids.get("clip_bgm")!]);
    await engine.userEdit("clip.audioGain", {
      clips: [ids.get("clip_bgm")],
      mode: "set",
      db: percentToDb(50),
    });
    const { clip } = await clipBy(port, "Intro");
    expect(clip.volumePercent).toBe(50);
  });

  it("maps transitions, titles, selection and in/out", async () => {
    const project = referenceProject();
    project.sequence.tracks[0]!.clips[0]!.transitionIn = { type: "fade_in", durationFrames: 15 };
    project.sequence.tracks[0]!.clips[0]!.transitionOut = { type: "cross_dissolve", durationFrames: 10 };
    project.sequence.tracks[0]!.clips[1]!.transitionIn = { type: "cross_dissolve", durationFrames: 10 };
    project.sequence.tracks[0]!.clips[1]!.transitionOut = { type: "fade_out", durationFrames: 20 };
    project.selection = {
      clipIds: ["clip_demo" as ClipId],
      trackIds: [],
      assetIds: [],
      inOut: { inFrame: 30, outFrame: 90 },
    };
    project.playheadFrame = 45;
    const { port, ids } = setup(project);
    const s = await port.getSnapshot();
    const [intro, demo] = s.sequence.tracks[0]!.clips;
    expect(intro!.transitionIn).toEqual({ type: "fade_in", durationFrames: 15 });
    expect(intro!.transitionOut).toEqual({ type: "cross_dissolve", durationFrames: 10 });
    expect(demo!.transitionIn).toEqual({ type: "cross_dissolve", durationFrames: 10 });
    expect(demo!.transitionOut).toEqual({ type: "fade_out", durationFrames: 20 });
    expect(s.selection.clipIds).toEqual([String(ids.get("clip_demo"))]);
    expect(s.selection.inOut).toEqual({ inFrame: 30, outFrame: 90 });
    expect(s.playheadFrame).toBe(45);
  });

  it("fails clearly when no sequence is open or the app is not running", async () => {
    const noSequence = new KalantraEditor({
      transport: {
        execute: async () => ({
          name: "x",
          path: null,
          dirty: false,
          revision: 0,
          root: { id: 0, name: "x", children: [] },
          activeSequence: null,
        }),
      },
      clock,
      pollMs: 0,
    });
    await expect(noSequence.getSnapshot()).rejects.toSatisfy(
      (e) => isPortError(e) && e.error.code === "PRECONDITION_FAILED",
    );
    const notRunning = new KalantraEditor({ transport: pageTransport({}), clock, pollMs: 0 });
    await expect(notRunning.getSnapshot()).rejects.toSatisfy((e) => isPortError(e) && e.error.retryable);
  });
});

describe("commands", () => {
  it("trims the head without ripple, keeping the end fixed", async () => {
    const { port } = setup();
    const { clip } = await clipBy(port, "Demo");
    const { result } = await run(port, {
      type: "clip.trim",
      clipId: clip.id,
      trimStartFrames: 30,
      trimEndFrames: 0,
      ripple: false,
    });
    expect(result.status).toBe("success");
    const after = (await clipBy(port, "Demo")).clip;
    expect(after.startFrame).toBe(clip.startFrame + 30);
    expect(after.durationFrames).toBe(clip.durationFrames - 30);
    expect(after.sourceInFrame).toBe(30);
  });

  it("ripple-trims the tail and pulls later clips in", async () => {
    const { port } = setup();
    const { clip: intro } = await clipBy(port, "Intro");
    const { clip: demo } = await clipBy(port, "Demo");
    const { result } = await run(port, {
      type: "clip.trim",
      clipId: intro.id,
      trimStartFrames: 0,
      trimEndFrames: 60,
      ripple: true,
    });
    expect(result.status).toBe("success");
    expect(result.changes.clipsModified).toEqual(expect.arrayContaining([intro.id, demo.id]));
    expect((await clipBy(port, "Demo")).clip.startFrame).toBe(demo.startFrame - 60);
  });

  it("rolls a trim back exactly, and refuses one that removes the whole clip", async () => {
    const { port } = setup();
    const { clip } = await clipBy(port, "Intro");
    const before = structuralFingerprint(await port.getSnapshot());
    const tx = await port.beginTransaction({ label: "Tantra: trim", origin: "tantra" });
    const result = await port.execute(tx.txId, {
      type: "clip.trim",
      clipId: clip.id,
      trimStartFrames: 0,
      trimEndFrames: 239,
      ripple: false,
    });
    expect(result.status).toBe("success");
    await port.rollback(tx.txId);
    expect(structuralFingerprint(await port.getSnapshot())).toBe(before);
    const tooMuch = await run(port, {
      type: "clip.trim",
      clipId: clip.id,
      trimStartFrames: 120,
      trimEndFrames: 120,
      ripple: false,
    });
    expect(tooMuch.result.error?.code).toBe("INVALID_TIME_RANGE");
  });

  it("splits a clip and reports the new right half", async () => {
    const { port } = setup();
    const { clip } = await clipBy(port, "Demo");
    const { result } = await run(port, {
      type: "clip.split",
      clipId: clip.id,
      atFrame: clip.startFrame + 100,
    });
    expect(result.status).toBe("success");
    expect(result.changes.clipsCreated).toHaveLength(1);
    expect(result.changes.clipsModified).toContain(clip.id);
    const s = await port.getSnapshot();
    const right = s.sequence.tracks[0]!.clips.find((c) => c.id === result.changes.clipsCreated[0]);
    expect(right).toMatchObject({ startFrame: clip.startFrame + 100, sourceInFrame: 100 });
    const outside = await run(port, { type: "clip.split", clipId: clip.id, atFrame: 5 });
    expect(outside.result.error?.code).toBe("INVALID_TIME_RANGE");
  });

  it("moves with reject, overwrite and insert", async () => {
    const { port } = setup();
    const { clip: demo } = await clipBy(port, "Demo");
    const { clip: intro } = await clipBy(port, "Intro");
    const rejected = await run(port, {
      type: "clip.move",
      clipId: demo.id,
      toStartFrame: 100,
      onOverlap: "reject",
    });
    expect(rejected.result.error?.code).toBe("OVERLAP_CONFLICT");
    const later = await run(port, {
      type: "clip.move",
      clipId: demo.id,
      toStartFrame: 600,
      onOverlap: "reject",
    });
    expect(later.result.status).toBe("success");
    expect((await clipBy(port, "Demo")).clip.startFrame).toBe(600);
    const over = await run(port, {
      type: "clip.move",
      clipId: demo.id,
      toStartFrame: 120,
      onOverlap: "overwrite",
    });
    expect(over.result.status).toBe("success");
    expect((await clipBy(port, "Intro")).clip.durationFrames).toBe(120);
    const ins = await run(port, {
      type: "clip.move",
      clipId: intro.id,
      toStartFrame: 2000,
      onOverlap: "insert",
    });
    expect(ins.result.status).toBe("success");
    const wrongKind = await run(port, {
      type: "clip.move",
      clipId: demo.id,
      toStartFrame: 0,
      toTrackId: (await clipBy(port, "Background Music")).track.id,
      onOverlap: "overwrite",
    });
    expect(wrongKind.result.error?.code).toBe("INVALID_ARGUMENT");
  });

  it("deletes with ripple, and deletes linked partners too (reported as deleted)", async () => {
    const { engine, ids, port } = setup();
    const { clip: intro } = await clipBy(port, "Intro");
    const { clip: demo } = await clipBy(port, "Demo");
    const { result } = await run(port, { type: "clip.delete", clipIds: [intro.id], ripple: true });
    expect(result.status).toBe("success");
    expect((await clipBy(port, "Demo")).clip.startFrame).toBe(0);
    engine.link([ids.get("clip_demo")!, ids.get("clip_bgm")!]);
    const linked = await run(port, { type: "clip.delete", clipIds: [demo.id], ripple: false });
    expect(linked.result.changes.clipsDeleted).toEqual(
      expect.arrayContaining([demo.id, String(ids.get("clip_bgm"))]),
    );
  });

  it("sets volume on sound clips and on a picture's linked sound", async () => {
    const { engine, ids, port } = setup();
    const { clip: music } = await clipBy(port, "Background Music");
    expect(
      (await run(port, { type: "clip.set_volume", clipId: music.id, volumePercent: 25 })).result.status,
    ).toBe("success");
    expect((await clipBy(port, "Background Music")).clip.volumePercent).toBe(25);
    const { clip: intro } = await clipBy(port, "Intro");
    expect(
      (await run(port, { type: "clip.set_volume", clipId: intro.id, volumePercent: 50 })).result.error?.code,
    ).toBe("PRECONDITION_FAILED");
    engine.link([ids.get("clip_intro")!, ids.get("clip_bgm")!]);
    expect(
      (await run(port, { type: "clip.set_volume", clipId: intro.id, volumePercent: 60 })).result.status,
    ).toBe("success");
    expect((await clipBy(port, "Background Music")).clip.volumePercent).toBe(60);
    const mute = await run(port, {
      type: "clip.set_volume",
      clipId: intro.id,
      volumePercent: 60,
      muted: true,
    });
    expect(mute.result.error?.code).toBe("UNSUPPORTED_OPERATION");
  });

  it("mutes an unlinked sound clip", async () => {
    const { port } = setup();
    const { clip } = await clipBy(port, "Background Music");
    expect(
      (await run(port, { type: "clip.set_volume", clipId: clip.id, volumePercent: 100, muted: true })).result
        .status,
    ).toBe("success");
    expect((await clipBy(port, "Background Music")).clip.muted).toBe(true);
  });

  it("inserts an asset with reject, and checks asset and track", async () => {
    const { port } = setup();
    const s = await port.getSnapshot();
    const demoAsset = s.assets.find((a) => a.name === "product-demo.mp4")!;
    const v1 = s.sequence.tracks[0]!;
    const a1 = s.sequence.tracks[1]!;
    const ok = await run(port, {
      type: "clip.insert",
      assetId: demoAsset.id,
      trackId: v1.id,
      startFrame: 690,
      durationFrames: 90,
      sourceInFrame: 30,
      onOverlap: "reject",
    });
    expect(ok.result.status).toBe("success");
    expect(ok.result.changes.clipsCreated).toHaveLength(1);
    const overlap = await run(port, {
      type: "clip.insert",
      assetId: demoAsset.id,
      trackId: v1.id,
      startFrame: 0,
      durationFrames: 30,
      sourceInFrame: 0,
      onOverlap: "reject",
    });
    expect(overlap.result.error?.code).toBe("OVERLAP_CONFLICT");
    const tooLong = await run(port, {
      type: "clip.insert",
      assetId: demoAsset.id,
      trackId: v1.id,
      startFrame: 3000,
      durationFrames: 5000,
      sourceInFrame: 0,
      onOverlap: "reject",
    });
    expect(tooLong.result.error?.code).toBe("INVALID_TIME_RANGE");
    const wrong = await run(port, {
      type: "clip.insert",
      assetId: demoAsset.id,
      trackId: a1.id,
      startFrame: 3000,
      sourceInFrame: 0,
      onOverlap: "reject",
    });
    expect(wrong.result.error?.code).toBe("INVALID_ARGUMENT");
    const missing = await run(port, {
      type: "clip.insert",
      assetId: "999" as never,
      trackId: v1.id,
      startFrame: 3000,
      sourceInFrame: 0,
      onOverlap: "reject",
    });
    expect(missing.result.error?.code).toBe("ASSET_NOT_FOUND");
    const ins = await run(port, {
      type: "clip.insert",
      assetId: demoAsset.id,
      trackId: v1.id,
      startFrame: 100,
      durationFrames: 30,
      sourceInFrame: 0,
      onOverlap: "insert",
    });
    expect(ins.result.status).toBe("success");
  });

  it("applies transitions between clips, as fades, and refuses what does not fit", async () => {
    const { port } = setup();
    const { clip: intro } = await clipBy(port, "Intro");
    const { clip: demo } = await clipBy(port, "Demo");
    const between = await run(port, {
      type: "transition.apply",
      clipId: intro.id,
      edge: "between",
      adjacentClipId: demo.id,
      transitionType: "cross_dissolve",
      durationFrames: 20,
    });
    expect(between.result.status).toBe("success");
    let s = await port.getSnapshot();
    expect(s.sequence.tracks[0]!.clips[0]!.transitionOut).toEqual({
      type: "cross_dissolve",
      durationFrames: 20,
    });
    expect(s.sequence.tracks[0]!.clips[1]!.transitionIn).toEqual({
      type: "cross_dissolve",
      durationFrames: 20,
    });
    const fadeIn = await run(port, {
      type: "transition.apply",
      clipId: intro.id,
      edge: "in",
      transitionType: "fade_in",
      durationFrames: 15,
    });
    expect(fadeIn.result.status).toBe("success");
    const fadeOut = await run(port, {
      type: "transition.apply",
      clipId: demo.id,
      edge: "out",
      transitionType: "fade_out",
      durationFrames: 15,
    });
    expect(fadeOut.result.status).toBe("success");
    s = await port.getSnapshot();
    expect(s.sequence.tracks[0]!.clips[0]!.transitionIn?.type).toBe("fade_in");
    expect(s.sequence.tracks[0]!.clips[1]!.transitionOut?.type).toBe("fade_out");
    const touching = await run(port, {
      type: "transition.apply",
      clipId: demo.id,
      edge: "in",
      transitionType: "fade_in",
      durationFrames: 10,
    });
    expect(touching.result.error?.code).toBe("PRECONDITION_FAILED");
    const long = await run(port, {
      type: "transition.apply",
      clipId: intro.id,
      edge: "between",
      adjacentClipId: demo.id,
      transitionType: "dip_to_black",
      durationFrames: 300,
    });
    expect(long.result.error?.code).toBe("INVALID_TIME_RANGE");
    const { clip: music } = await clipBy(port, "Background Music");
    const audioFade = await run(port, {
      type: "transition.apply",
      clipId: music.id,
      edge: "out",
      transitionType: "fade_out",
      durationFrames: 30,
    });
    expect(audioFade.result.status).toBe("success");
    const notAdjacent = await run(port, {
      type: "transition.apply",
      clipId: intro.id,
      edge: "between",
      adjacentClipId: music.id,
      transitionType: "cross_dissolve",
      durationFrames: 10,
    });
    expect(notAdjacent.result.error?.code).toBe("INVALID_ARGUMENT");
  });

  it("adds a title of the exact length, and refuses a busy or audio track", async () => {
    const { port } = setup();
    const s = await port.getSnapshot();
    const v1 = s.sequence.tracks[0]!;
    const a1 = s.sequence.tracks[1]!;
    const ok = await run(port, {
      type: "title.add",
      trackId: v1.id,
      startFrame: 690,
      durationFrames: 75,
      text: "The End",
    });
    expect(ok.result.status).toBe("success");
    const title = (await port.getSnapshot()).sequence.tracks[0]!.clips.find((c) => c.kind === "title");
    expect(title).toMatchObject({ startFrame: 690, durationFrames: 75, text: "The End", assetId: null });
    expect(
      (
        await run(port, {
          type: "title.add",
          trackId: v1.id,
          startFrame: 0,
          durationFrames: 30,
          text: "Busy",
        })
      ).result.error?.code,
    ).toBe("OVERLAP_CONFLICT");
    expect(
      (
        await run(port, {
          type: "title.add",
          trackId: a1.id,
          startFrame: 900,
          durationFrames: 30,
          text: "No",
        })
      ).result.error?.code,
    ).toBe("INVALID_ARGUMENT");
    expect(
      (
        await run(port, {
          type: "title.add",
          trackId: "424242" as TrackId,
          startFrame: 900,
          durationFrames: 30,
          text: "No",
        })
      ).result.error?.code,
    ).toBe("TRACK_NOT_FOUND");
  });

  it("returns INVALID_ARGUMENT for a malformed command", async () => {
    const { port } = setup();
    const { result } = await run(port, {
      type: "clip.trim",
      clipId: "1" as ClipId,
      trimStartFrames: 0,
      trimEndFrames: 0,
      ripple: false,
    });
    expect(result.error?.code).toBe("INVALID_ARGUMENT");
  });
});

describe("engine failures and transactions", () => {
  it("maps an engine failure and leaves nothing half done", async () => {
    const { engine, port } = setup();
    const { clip } = await clipBy(port, "Demo");
    const before = structuralFingerprint(await port.getSnapshot());
    // head trim succeeds, then the tail trim fails: the head trim must be undone too
    const tx = await port.beginTransaction({ label: "Tantra: trim both", origin: "tantra" });
    let calls = 0;
    const original = engine.execute.bind(engine);
    engine.execute = async (command, params) => {
      if (command === "timeline.trim" && ++calls === 2)
        throw new Error("edit failed: not enough media (handles) for this trim");
      return original(command, params);
    };
    const result = await port.execute(tx.txId, {
      type: "clip.trim",
      clipId: clip.id,
      trimStartFrames: 10,
      trimEndFrames: 10,
      ripple: false,
    });
    expect(result.status).toBe("failed");
    expect(result.error?.code).toBe("INVALID_TIME_RANGE");
    expect(result.error?.details).toMatchObject({ engineCommand: "timeline.trim" });
    expect(structuralFingerprint(await port.getSnapshot())).toBe(before);
    await port.commit(tx.txId);
    expect(structuralFingerprint(await port.getSnapshot())).toBe(before);
  });

  it("undoes an edit the engine made differently from what was asked (clamping)", async () => {
    const { engine, port } = setup();
    const { clip } = await clipBy(port, "Demo");
    const before = structuralFingerprint(await port.getSnapshot());
    const original = engine.execute.bind(engine);
    // the engine accepts the trim but trims less, as it does at the end of the media
    engine.execute = async (command, params) =>
      original(
        command,
        command === "timeline.trim" ? { ...params, deltaFrames: Number(params?.deltaFrames) / 2 } : params,
      );
    const tx = await port.beginTransaction({ label: "Tantra: trim", origin: "tantra" });
    const result = await port.execute(tx.txId, {
      type: "clip.trim",
      clipId: clip.id,
      trimStartFrames: 0,
      trimEndFrames: 40,
      ripple: false,
    });
    expect(result.error?.code).toBe("INVALID_TIME_RANGE");
    expect(result.error?.message).toContain("did not make the exact edit");
    expect(structuralFingerprint(await port.getSnapshot())).toBe(before);
    await port.commit(tx.txId);
    expect((await port.getSnapshot()).revision).toBeGreaterThanOrEqual(0);
  });

  it("passes an injected engine failure through as a typed error", async () => {
    const { engine, port } = setup();
    const { clip } = await clipBy(port, "Demo");
    engine.failNext({ command: "timeline.razor", message: "edit failed: track is locked" });
    const { result } = await run(port, {
      type: "clip.split",
      clipId: clip.id,
      atFrame: clip.startFrame + 10,
    });
    expect(result.error?.code).toBe("TRACK_LOCKED");
  });

  it("refuses a second open transaction and an unknown undo", async () => {
    const { port } = setup();
    await port.beginTransaction({ label: "a", origin: "tantra" });
    await expect(port.beginTransaction({ label: "b", origin: "tantra" })).rejects.toSatisfy(
      (e) => isPortError(e) && e.error.code === "TRANSACTION_CONFLICT",
    );
    await expect(port.undo("tx_nope" as TxId)).rejects.toSatisfy(
      (e) => isPortError(e) && e.error.code === "TRANSACTION_CONFLICT",
    );
  });

  it("refuses to undo a Tantra change after the user edited the project", async () => {
    const { engine, ids, port } = setup();
    const { clip } = await clipBy(port, "Demo");
    const { tx } = await run(port, {
      type: "clip.trim",
      clipId: clip.id,
      trimStartFrames: 0,
      trimEndFrames: 10,
      ripple: false,
    });
    await engine.userEdit("clip.audioGain", { clips: [ids.get("clip_bgm")], mode: "set", db: -3 });
    await expect(port.undo(tx.txId)).rejects.toSatisfy(
      (e) => isPortError(e) && e.error.code === "TRANSACTION_CONFLICT",
    );
  });

  it("redoes the change it undid, and refuses once the user edited the project", async () => {
    const { engine, ids, port } = setup();
    const { clip } = await clipBy(port, "Demo");
    const { tx } = await run(port, {
      type: "clip.trim",
      clipId: clip.id,
      trimStartFrames: 0,
      trimEndFrames: 10,
      ripple: false,
    });
    const trimmed = (await clipBy(port, "Demo")).clip;
    await port.undo(tx.txId);
    await port.redo(tx.txId);
    expect((await clipBy(port, "Demo")).clip).toEqual(trimmed);
    // The redone change is the latest one again, so it can be undone.
    await port.undo(tx.txId);
    expect((await clipBy(port, "Demo")).clip).toEqual(clip);
    await engine.userEdit("clip.audioGain", { clips: [ids.get("clip_bgm")], mode: "set", db: -3 });
    await expect(port.redo(tx.txId)).rejects.toSatisfy(
      (e) => isPortError(e) && e.error.code === "TRANSACTION_CONFLICT",
    );
  });

  it("records Tantra's commits and undos in recentActions", async () => {
    const { port } = setup();
    const { clip } = await clipBy(port, "Demo");
    const { tx } = await run(port, {
      type: "clip.trim",
      clipId: clip.id,
      trimStartFrames: 0,
      trimEndFrames: 10,
      ripple: false,
    });
    await port.undo(tx.txId);
    const s = await port.getSnapshot();
    // oldest first, newest last (as the simulator): Tantra reads the end as the latest
    expect(s.recentActions.map((a) => a.label)).toEqual(["Tantra: test", "Undo: Tantra: test"]);
    expect(s.recentActions[0]!.affectedClipIds).toEqual([clip.id]);
  });

  it("keeps the revision monotonic across rollbacks and user edits", async () => {
    const { engine, ids, port } = setup();
    const { clip } = await clipBy(port, "Demo");
    const seen: number[] = [(await port.getSnapshot()).revision];
    for (let i = 0; i < 3; i++) {
      const tx = await port.beginTransaction({ label: "x", origin: "tantra" });
      await port.execute(tx.txId, {
        type: "clip.trim",
        clipId: clip.id,
        trimStartFrames: 0,
        trimEndFrames: 5,
        ripple: false,
      });
      await port.rollback(tx.txId);
      seen.push((await port.getSnapshot()).revision);
      await engine.userEdit("clip.audioGain", { clips: [ids.get("clip_bgm")], mode: "set", db: -i });
      seen.push((await port.getSnapshot()).revision);
    }
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]!);
    expect(seen.at(-1)).toBeGreaterThan(seen[0]!);
  });
});

describe("events from polling", () => {
  it("reports the user's edits and selection changes, not Tantra's own", async () => {
    const { engine, ids, port } = setup();
    const events: EditorEvent[] = [];
    const stop = port.subscribe((e) => events.push(e));
    await port.poll(); // first look: remembers the state
    await engine.userEdit("clip.audioGain", { clips: [ids.get("clip_bgm")], mode: "set", db: -6 });
    await port.poll();
    expect(events).toContainEqual(expect.objectContaining({ type: "project.changed", origin: "user" }));
    const { clip } = await clipBy(port, "Demo");
    events.length = 0;
    await run(port, {
      type: "clip.trim",
      clipId: clip.id,
      trimStartFrames: 0,
      trimEndFrames: 5,
      ripple: false,
    });
    await port.poll();
    expect(
      events.filter((e) => e.type === "project.changed").map((e) => (e as { origin: string }).origin),
    ).toEqual(["tantra"]);
    events.length = 0;
    (engine as unknown as { state: { selection: number[] } }).state.selection = [ids.get("clip_intro")!];
    await port.poll();
    expect(events).toEqual([expect.objectContaining({ type: "selection.changed" })]);
    stop();
  });

  it("polls on a timer only while someone listens", async () => {
    const { engine } = setup();
    const port = new KalantraEditor({ transport: engine, clock, pollMs: 5 });
    const stop = port.subscribe(() => undefined);
    await new Promise((r) => setTimeout(r, 30));
    stop();
    const count = engine.calls.length;
    expect(count).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 30));
    expect(engine.calls.length).toBe(count);
  });
});

describe("page transport", () => {
  it("calls window.kalantra.execute", async () => {
    const seen: unknown[] = [];
    const t = pageTransport({ kalantra: { execute: async (c, p) => (seen.push([c, p]), { ok: 1 }) } });
    expect(await t.execute("project.inspect")).toEqual({ ok: 1 });
    expect(seen).toEqual([["project.inspect", {}]]);
  });
});

describe("with the engine's transactions (E1) and change events (E2/E3)", () => {
  const setupE = (project: ProjectSnapshot = referenceProject()) => {
    const { engine, ids } = FakeKalantraEngine.fromSnapshot(project);
    engine.agentFeatures = true;
    const port = new KalantraEditor({
      transport: engine,
      clock,
      pollMs: 0,
      importGeneratedAsset: async (asset) =>
        engine.importItem(asset.name, asset.mediaType, asset.duration ? asset.duration.value / 30 : 5),
    });
    return { engine, ids, port };
  };

  for (const check of editorPortChecks(async (project) => setupE(project).port)) {
    it(`${check.id}: ${check.requirement}`, () => check.run());
  }

  it("commits a plan as one undo step under its own label", async () => {
    const { engine, port } = setupE();
    const { clip: demo } = await clipBy(port, "Demo");
    const { clip: music } = await clipBy(port, "Background Music");
    const tx = await port.beginTransaction({ label: "Tantra: two edits", origin: "tantra" });
    await port.execute(tx.txId, {
      type: "clip.trim",
      clipId: demo.id,
      trimStartFrames: 0,
      trimEndFrames: 30,
      ripple: false,
    });
    await port.execute(tx.txId, { type: "clip.set_volume", clipId: music.id, volumePercent: 40 });
    await port.commit(tx.txId);
    const history = (await engine.execute("history.list")) as { undo: string[] };
    expect(history.undo).toEqual(["Tantra: two edits"]);
    expect(engine.calls.some((c) => c.command === "history.begin")).toBe(true);
  });

  it("takes back only the failed command, at its savepoint, and keeps the transaction", async () => {
    const { engine, port } = setupE();
    const { clip: demo } = await clipBy(port, "Demo");
    const tx = await port.beginTransaction({ label: "Tantra: trim then fail", origin: "tantra" });
    await port.execute(tx.txId, {
      type: "clip.trim",
      clipId: demo.id,
      trimStartFrames: 0,
      trimEndFrames: 30,
      ripple: false,
    });
    engine.failNext({ command: "timeline.razor", message: "edit failed: track is locked" });
    const failed = await port.execute(tx.txId, {
      type: "clip.split",
      clipId: demo.id,
      atFrame: demo.startFrame + 10,
    });
    expect(failed.error?.code).toBe("TRACK_LOCKED");
    expect(engine.calls.some((c) => c.command === "history.rollback" && c.params.to === 1)).toBe(true);
    expect((await clipBy(port, "Demo")).clip.durationFrames).toBe(demo.durationFrames - 30);
    await port.commit(tx.txId);
    expect(((await engine.execute("history.list")) as { undo: string[] }).undo).toHaveLength(1);
  });

  it("reads media details and the bin selection (E3)", async () => {
    const { engine, ids, port } = setupE();
    engine.projectSelection = [ids.get("a_music")!];
    const s = await port.getSnapshot();
    const music = s.assets.find((a) => a.name === "stock-music.wav")!;
    expect(music.audio).toEqual({ sampleRate: 48000, channels: 2 });
    expect(s.selection.assetIds).toEqual([music.id]);
    expect(s.assets.find((a) => a.name === "intro.mp4")?.video).toMatchObject({ width: expect.any(Number) });
  });

  it("adds a transcript to the clip it came from, importing nothing", async () => {
    const { engine, port } = setupE();
    const before = await port.getSnapshot();
    const source = before.assets.find((a) => a.name === "stock-music.wav")!;
    const imports = engine.calls.filter((c) => c.command === "file.import").length;
    port.registerAsset({
      ...source,
      transcript: { status: "ready", language: "en", segments: [{ startMs: 0, endMs: 900, text: "Hello." }] },
    });
    const after = await port.getSnapshot();
    expect(after.assets.filter((a) => a.name === "stock-music.wav")).toHaveLength(1);
    expect(after.assets.find((a) => a.id === source.id)?.transcript?.status).toBe("ready");
    expect(after.assets).toHaveLength(before.assets.length);
    expect(
      engine.calls.filter((c) => c.command === "file.import" || c.command === "clip.rename"),
    ).toHaveLength(imports);
    expect(port.itemOf(source.id)).toBe(Number(source.id));
  });

  it("shows a generated asset under its job id, places it, and keeps it after rollback and undo", async () => {
    const { port } = setupE();
    const generated = {
      id: "asset_gen_1" as never,
      name: "Calm music",
      mediaType: "audio" as const,
      origin: "generated" as const,
      status: "online" as const,
      derivedFromAssetId: null,
      duration: { value: 300, rate: { num: 30, den: 1 } },
      tags: ["music"],
      provenance: { provider: "sim", model: "music-1", inputAssetIds: [], createdAt: clock.isoNow() },
    };
    const tx = await port.beginTransaction({ label: "Tantra: music", origin: "tantra" });
    port.registerAsset(generated);
    const inside = await port.getSnapshot();
    expect(inside.assets.find((a) => a.id === "asset_gen_1")).toMatchObject({
      origin: "generated",
      name: "Calm music",
    });
    const a1 = inside.sequence.tracks.find((t) => t.name === "A1")!;
    const placed = await port.execute(tx.txId, {
      type: "clip.insert",
      assetId: "asset_gen_1" as never,
      trackId: a1.id,
      startFrame: 900,
      durationFrames: 300,
      sourceInFrame: 0,
      onOverlap: "reject",
    });
    expect(placed.error).toBeUndefined();
    expect(placed.status).toBe("success");
    const clip = (await port.getSnapshot()).sequence.tracks
      .flatMap((t) => t.clips)
      .find((c) => c.id === placed.changes.clipsCreated[0]);
    expect(clip?.assetId).toBe("asset_gen_1");
    await port.rollback(tx.txId);
    const afterRollback = await port.getSnapshot();
    expect(afterRollback.assets.find((a) => a.id === "asset_gen_1")).toBeDefined();
    expect(
      afterRollback.sequence.tracks.flatMap((t) => t.clips).some((c) => c.assetId === "asset_gen_1"),
    ).toBe(false);
  });

  it("reacts to change events instead of polling, and reports another project as closed", async () => {
    const { engine, ids, port } = setupE();
    let fire: (() => void) | undefined;
    const transport = {
      execute: engine.execute.bind(engine),
      onChanged: (l: () => void) => ((fire = l), () => (fire = undefined)),
    };
    const live = new KalantraEditor({ transport, clock, pollMs: 0 });
    const events: EditorEvent[] = [];
    const stop = live.subscribe((e) => events.push(e));
    expect(fire).toBeDefined();
    fire!();
    await live.poll();
    await engine.userEdit("clip.audioGain", { clips: [ids.get("clip_bgm")], mode: "set", db: -6 });
    fire!();
    await live.poll();
    expect(events).toContainEqual(expect.objectContaining({ type: "project.changed", origin: "user" }));
    engine.documentEpoch++;
    fire!();
    await live.poll();
    expect(events.at(-1)).toEqual({ type: "project.closed" });
    stop();
    expect(fire).toBeUndefined();
    void port;
  });
});

describe("any engine command (T-01) and read-only queries (T-02)", () => {
  /** The fake engine, plus a few commands it does not model (navigation, markers). */
  function reach(options: { queryAllowed?: (command: string) => boolean } = {}) {
    const { engine } = FakeKalantraEngine.fromSnapshot(referenceProject());
    const extra: Array<{ command: string; params: unknown }> = [];
    const transport = {
      execute: (command: string, params: Record<string, unknown> = {}) => {
        if (command === "kalantra.ui.navigate" || command.startsWith("markers.")) {
          extra.push({ command, params });
          return Promise.resolve(command === "markers.list" ? [{ name: "Intro", time: 0 }] : { ok: true });
        }
        return engine.execute(command, params);
      },
    };
    const port = new KalantraEditor({ transport, clock, pollMs: 0, ...options });
    return { engine, extra, port };
  }

  it("passes engine.run through as the engine command with its parameters", async () => {
    const { extra, port } = reach();
    const before = structuralFingerprint(await port.getSnapshot());
    const { result } = await run(port, {
      type: "engine.run",
      command: "kalantra.ui.navigate",
      params: { page: "Color" },
    });
    expect(result.status).toBe("success");
    expect(extra).toEqual([{ command: "kalantra.ui.navigate", params: { page: "Color" } }]);
    // Navigation changes nothing in the project, and the empty transaction still commits.
    expect(structuralFingerprint(await port.getSnapshot())).toBe(before);
  });

  it("refuses commands that would get around undo, the app or the policy", async () => {
    const { engine, port } = reach();
    for (const command of [
      "history.commit",
      "edit.undo",
      "edit.redo",
      "file.open",
      "app.quit",
      "prefs.set",
      "command.list",
      "studio.saveRevision",
    ]) {
      const calls = engine.calls.length;
      const { result } = await run(port, { type: "engine.run", command, params: {} });
      expect(result.status, command).not.toBe("success");
      expect(result.error?.code, command).toBe("UNSUPPORTED_OPERATION");
      expect(
        engine.calls.slice(calls).map((c) => c.command),
        command,
      ).not.toContain(command);
    }
  });

  it("answers read-only queries on the allowed list only", async () => {
    const { port } = reach({ queryAllowed: (command) => command === "markers.list" });
    expect(port.query).toBeDefined();
    expect(await port.query!("markers.list", {})).toEqual([{ name: "Intro", time: 0 }]);
    await expect(port.query!("markers.clear", {})).rejects.toSatisfy(
      (e: unknown) => isPortError(e) && e.error.code === "UNSUPPORTED_OPERATION",
    );
    // Without an allow-list there is no query at all.
    expect(reach().port.query).toBeUndefined();
  });

  it("dry-runs typed commands (T-11), and stops rather than guess at an engine command", async () => {
    const { port } = reach();
    const { snapshot, clip } = await clipBy(port, "Demo");
    const trimmed = port.simulate(snapshot, [
      { type: "clip.trim", clipId: clip.id, trimStartFrames: 0, trimEndFrames: 10, ripple: false },
    ]);
    expect(trimmed?.changes.clipsModified).toContain(clip.id);
    expect(structuralFingerprint(await port.getSnapshot())).toBe(structuralFingerprint(snapshot));
    expect(
      port.simulate(snapshot, [{ type: "engine.run", command: "markers.add", params: {} }]),
    ).toBeUndefined();
  });
});
