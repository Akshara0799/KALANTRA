/**
 * Reference resolution: the name match decides when it is unambiguous; the
 * model's candidates fill in where names do not match (audit COR-03).
 * Two-scenes handles: C1 Intro, C2 Demo, C3 Background Music, C4 Voice-over.
 */
import { describe, expect, it } from "vitest";
import {
  EMPTY_FOCUS,
  buildHandles,
  deleteAndChange,
  labelMatches,
  resolveReferences,
  type Reference,
} from "@kalantra/tantra-core";
import { buildSnapshot } from "./compact-project";
import { loadFixture } from "./load";

const snapshot = buildSnapshot(loadFixture("two-scenes"));
const handles = buildHandles(snapshot);

const resolve = (text: string, candidates: string[], plural = false) =>
  resolveReferences({
    references: [{ text, kind: "clip", form: "named", plural, candidates } satisfies Reference],
    snapshot,
    handles,
    focus: EMPTY_FOCUS,
  });

describe("named references", () => {
  it("uses a single exact name match even when the model gave no candidate", () => {
    const result = resolve("the demo", []);
    expect(result).toEqual({
      ok: true,
      resolved: [{ text: "the demo", kind: "clip", handles: ["C2"], via: "label" }],
    });
  });

  it("agrees with the model, or settles the model's uncertainty", () => {
    expect(resolve("the demo", ["C2"])).toMatchObject({
      ok: true,
      resolved: [{ handles: ["C2"], via: "label" }],
    });
    expect(resolve("the demo", ["C1", "C2"])).toMatchObject({
      ok: true,
      resolved: [{ handles: ["C2"], via: "label" }],
    });
  });

  it("asks when the name match and a sure model disagree", () => {
    const result = resolve("the demo", ["C1"]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.clarification.reason).toBe("ambiguous_target");
      expect(result.clarification.candidates).toEqual(["C2", "C1"]);
    }
  });

  it("falls back to the model when no name matches, and asks when neither knows", () => {
    expect(resolve("the opening", ["C1"])).toMatchObject({
      ok: true,
      resolved: [{ handles: ["C1"], via: "model" }],
    });
    const none = resolve("the finale", []);
    expect(none.ok).toBe(false);
    if (!none.ok) expect(none.clarification.reason).toBe("missing_target");
  });

  it("combines name matches and model candidates for plural phrases", () => {
    expect(resolve("the music clips", ["C4"], true)).toMatchObject({
      ok: true,
      resolved: [{ handles: ["C3", "C4"], via: "label" }],
    });
  });
});

describe("deictic references to media", () => {
  it("'this recording' means the selected clip's media, before the conversation focus (demo step D)", () => {
    const selected = buildSnapshot(loadFixture("two-scenes"), { selection: ["clip_vo"] });
    const h = buildHandles(selected);
    const vo = selected.sequence.tracks.flatMap((t) => t.clips).find((c) => c.id === "clip_vo")!;
    const music = selected.assets.find((a) => a.id !== vo.assetId && a.mediaType === "audio")!;
    const result = resolveReferences({
      references: [
        { text: "this voice recording", kind: "asset", form: "deictic", plural: false, candidates: [] },
      ],
      snapshot: selected,
      handles: h,
      focus: { clipIds: [], assetIds: [music.id] },
    });
    expect(result).toEqual({
      ok: true,
      resolved: [
        { text: "this voice recording", kind: "asset", handles: [h.handleOf(vo.assetId!)], via: "selection" },
      ],
    });
  });
});

describe("a clip deleted and changed in one request (seed-025)", () => {
  const ref = (text: string, handle: string, via: "label" | "model" = "label") => ({
    text,
    kind: "clip" as const,
    handles: [handle],
    via,
  });

  it("asks when one phrase deletes a clip and another points at it again", () => {
    const c = deleteAndChange(
      "Delete the intro clip, and also move that same intro clip to the end of the video.",
      [ref("the intro clip", "C1"), ref("that same intro clip", "C1", "model")],
      snapshot,
      handles,
    );
    expect(c).toMatchObject({ reason: "conflicting_instruction", candidates: ["C1"] });
    expect(c?.question).toContain('delete the "Intro" clip and also to change it');
  });

  it("does not ask for different clips, or when nothing is deleted by name", () => {
    expect(
      deleteAndChange(
        "Delete the intro and move the demo to the end.",
        [ref("the intro", "C1"), ref("the demo", "C2")],
        snapshot,
        handles,
      ),
    ).toBeUndefined();
    expect(
      deleteAndChange(
        "Remove the noise from the voice-over and move it to 5 seconds.",
        [ref("the voice-over", "C4"), ref("it", "C4", "model")],
        snapshot,
        handles,
      ),
    ).toBeUndefined();
  });
});

describe("label matching on whole words (audit NIT-02)", () => {
  const match = (phrase: string) => labelMatches(snapshot, handles, "clip", phrase);

  it("matches words, their start and their plural", () => {
    expect(match("the intro")).toEqual(["C1"]);
    expect(match("the intros")).toEqual(["C1"]);
    expect(match("background")).toEqual(["C3"]);
    expect(match("voice")).toEqual(["C4"]);
  });

  it("does not match a piece from the middle of a word", () => {
    expect(match("tro")).toEqual([]);
    expect(match("ice")).toEqual([]);
    expect(match("round music")).toEqual([]);
  });
});
