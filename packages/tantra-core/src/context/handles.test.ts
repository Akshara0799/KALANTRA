import { describe, expect, it } from "vitest";
import type { ProjectSnapshot } from "@kalantra/tantra-contracts";
import { buildHandles, nameHandles } from "./handles";

const snapshot = {
  sequence: {
    tracks: [
      { id: "track_v1", name: "V1", clips: [{ id: "clip_open", label: "Opening shot", startFrame: 0 }] },
      { id: "track_a1", name: "A1", clips: [] },
    ],
  },
  assets: [{ id: "a_city", name: "city-broll.mp4" }],
  recentActions: [],
} as unknown as ProjectSnapshot;

describe("nameHandles", () => {
  it("shows names instead of handles, and leaves track names and unknown handles alone", () => {
    const handles = buildHandles(snapshot);
    expect(nameHandles("Trim C1 on T1, use M1 on track A1; C9 and X1 stay", handles, snapshot)).toBe(
      'Trim "Opening shot" on V1, use city-broll.mp4 on track A1; C9 and X1 stay',
    );
  });

  it("names a clip without a label by its file", () => {
    const unlabeled = {
      ...snapshot,
      sequence: {
        tracks: [{ id: "track_v1", name: "V1", clips: [{ id: "clip_x", assetId: "a_city", startFrame: 0 }] }],
      },
    } as unknown as ProjectSnapshot;
    const handles = buildHandles(unlabeled);
    expect(nameHandles("C1 is only 12 seconds long", handles, unlabeled)).toBe(
      "city-broll.mp4 is only 12 seconds long",
    );
  });

  it("leaves a handle-like word alone (audit COR-08)", () => {
    const handles = buildHandles(snapshot);
    expect(
      nameHandles("Export for an M1 Mac or a T1 line; M1-based, T1.5 and C1. stay", handles, snapshot),
    ).toBe('Export for an M1 Mac or a T1 line; M1-based, T1.5 and "Opening shot". stay');
  });

  it("gives media assets M handles, so they never look like audio track names", () => {
    const handles = buildHandles(snapshot);
    expect(handles.handleOf("a_city")).toBe("M1");
    expect(handles.resolve("A1", "asset")).toBeUndefined();
  });
});
