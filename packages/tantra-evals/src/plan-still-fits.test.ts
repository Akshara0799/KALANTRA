/**
 * planStillFits: after a user edit, a waiting plan runs as approved only when
 * nothing it depends on changed; anything near it sends it back to re-planning.
 */
import { describe, expect, it } from "vitest";
import type { ProjectSnapshot } from "@kalantra/tantra-contracts";
import { buildHandles, planStillFits, validatePlan } from "@kalantra/tantra-core";
import { createToolRegistry } from "@kalantra/tantra-tools";
import { buildSnapshot } from "./compact-project";
import { loadFixture } from "./load";

const before = (): ProjectSnapshot => buildSnapshot(loadFixture("two-scenes"), { selection: [] });

/** "Trim 3 s off the demo" (clip_demo on track_v1), validated against `snapshot`. */
function trimDemo(snapshot: ProjectSnapshot) {
  const handles = buildHandles(snapshot);
  const plan = validatePlan(
    {
      goal: "Trim Demo",
      steps: [
        {
          id: "s1",
          tool: "timeline.trim_clip",
          input: { clip: handles.handleOf("clip_demo"), trimEndSec: 3 },
          origin: "user",
        },
      ],
    },
    { registry: createToolRegistry(), snapshot, handles },
  );
  expect(plan.ok).toBe(true);
  return plan;
}

const edited = (snapshot: ProjectSnapshot, change: (s: ProjectSnapshot) => void): ProjectSnapshot => {
  const next = structuredClone(snapshot);
  change(next);
  next.revision += 1;
  return next;
};
const track = (s: ProjectSnapshot, id: string) => s.sequence.tracks.find((t) => t.id === id)!;

describe("planStillFits", () => {
  it("keeps the plan when the user changed something it does not depend on", () => {
    const start = before();
    const after = edited(start, (s) => {
      track(s, "track_a1").clips[0]!.volumePercent = 50;
      track(s, "track_a2").locked = true;
    });
    expect(planStillFits(trimDemo(start), start, after)).toBe(true);
  });

  it("re-plans when the plan's track was locked, muted or hidden", () => {
    const start = before();
    const plan = trimDemo(start);
    for (const flag of ["locked", "muted", "hidden"] as const) {
      expect(
        planStillFits(
          plan,
          start,
          edited(start, (s) => void (track(s, "track_v1")[flag] = true)),
        ),
      ).toBe(false);
    }
  });

  it("re-plans when any clip on the plan's track changed", () => {
    const start = before();
    const after = edited(start, (s) => void (track(s, "track_v1").clips[0]!.volumePercent = 50));
    expect(planStillFits(trimDemo(start), start, after)).toBe(false);
  });

  it("re-plans when the plan's clip or its media changed, or the frame rate did", () => {
    const start = before();
    const plan = trimDemo(start);
    expect(
      planStillFits(
        plan,
        start,
        edited(start, (s) => void track(s, "track_v1").clips.splice(1, 1)),
      ),
    ).toBe(false);
    expect(
      planStillFits(
        plan,
        start,
        edited(start, (s) => void (s.sequence.rate = { num: 25, den: 1 })),
      ),
    ).toBe(false);
    // The trim names the clip, not its asset: a change to another asset does not matter.
    expect(
      planStillFits(
        plan,
        start,
        edited(start, (s) => void (s.assets.find((a) => a.id === "a_music")!.status = "offline")),
      ),
    ).toBe(true);
  });
});
