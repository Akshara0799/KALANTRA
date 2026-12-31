import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  DEFAULT_POLICY,
  EditorCommandSchema,
  MediaJobRequestSchema,
  MediaJobStatusSchema,
  ProjectSnapshotSchema,
  TantraPolicySchema,
  stricter,
  type ProjectSnapshotInput,
} from "./index";

const minimalSnapshot: ProjectSnapshotInput = {
  capturedAt: "2026-12-12T10:00:00.000Z",
  revision: 0,
  project: { id: "proj_1", name: "Demo" },
  sequence: {
    id: "seq_1",
    name: "Main",
    rate: { num: 30, den: 1 },
    width: 1920,
    height: 1080,
    durationFrames: 600,
    tracks: [
      {
        id: "trk_v1",
        name: "V1",
        kind: "video",
        index: 0,
        clips: [{ id: "clip_1", assetId: "asset_1", startFrame: 0, durationFrames: 600 }],
      },
    ],
  },
  assets: [
    {
      id: "asset_1",
      name: "interview.mp4",
      mediaType: "video",
      origin: "imported",
      duration: { value: 900, rate: { num: 30, den: 1 } },
    },
  ],
  selection: { clipIds: ["clip_1"] },
  playheadFrame: 0,
  capabilities: { tools: ["timeline.trim_clip"] },
};

describe("ProjectSnapshotSchema", () => {
  it("accepts a minimal snapshot and applies defaults", () => {
    const snap = ProjectSnapshotSchema.parse(minimalSnapshot);
    const clip = snap.sequence.tracks[0]!.clips[0]!;
    expect(clip.volumePercent).toBe(100);
    expect(clip.sourceInFrame).toBe(0);
    expect(snap.sequence.tracks[0]!.locked).toBe(false);
    expect(snap.recentActions).toEqual([]);
  });

  it("rejects float frame positions (ENG-009)", () => {
    const bad = structuredClone(minimalSnapshot);
    bad.sequence.tracks[0]!.clips[0]!.startFrame = 1.5;
    expect(ProjectSnapshotSchema.safeParse(bad).success).toBe(false);
  });
});

describe("EditorCommandSchema", () => {
  it("parses each command type by discriminator", () => {
    const trim = EditorCommandSchema.parse({ type: "clip.trim", clipId: "clip_1", trimStartFrames: 150 });
    expect(trim).toMatchObject({ type: "clip.trim", trimEndFrames: 0, ripple: false });
  });

  it("rejects a trim that removes nothing", () => {
    expect(EditorCommandSchema.safeParse({ type: "clip.trim", clipId: "clip_1" }).success).toBe(false);
  });
});

describe("MediaJobRequestSchema", () => {
  it("requires an idempotency key and kind-specific params", () => {
    const ok = MediaJobRequestSchema.safeParse({
      kind: "music.generate",
      params: { prompt: "warm emotional piano", durationMs: 42_000 },
      projectId: "proj_1",
      idempotencyKey: "plan_1:step_2",
    });
    expect(ok.success).toBe(true);
    const missingKey = MediaJobRequestSchema.safeParse({
      kind: "image.generate",
      params: { prompt: "a futuristic city at night" },
      projectId: "proj_1",
    });
    expect(missingKey.success).toBe(false);
  });
});

describe("policy", () => {
  it("default policy is valid and assistant mode never mutates", () => {
    expect(TantraPolicySchema.safeParse(DEFAULT_POLICY).success).toBe(true);
    // Reading and showing a page leave the project as it was; everything else is refused.
    const { read, navigate, ...mutating } = DEFAULT_POLICY.modes.assistant;
    expect(read).toBe("allow");
    expect(navigate).toBe("allow");
    expect(Object.values(mutating).every((d) => d === "deny")).toBe(true);
  });

  it("asks before sharing or account changes in every mode that can make them", () => {
    for (const mode of ["copilot", "autopilot"] as const) {
      expect(DEFAULT_POLICY.modes[mode].share).toBe("approve");
      expect(DEFAULT_POLICY.modes[mode].account).toBe("approve");
    }
  });

  it("stricter never relaxes a decision", () => {
    expect(stricter("allow", "approve")).toBe("approve");
    expect(stricter("deny", "allow")).toBe("deny");
    expect(stricter("approve", "approve")).toBe("approve");
  });
});

describe("JSON Schema export", () => {
  it("every exported contract converts to JSON Schema", () => {
    for (const schema of [
      ProjectSnapshotSchema,
      EditorCommandSchema,
      MediaJobRequestSchema,
      TantraPolicySchema,
    ]) {
      expect(() => z.toJSONSchema(schema, { io: "input", unrepresentable: "any" })).not.toThrow();
    }
  });
});

describe("media job status rules (audit CON-01)", () => {
  const base = {
    jobId: "job_1",
    kind: "music.generate",
    progress: null,
    updatedAt: "2026-12-18T00:00:00.000Z",
  };

  it("needs a result when the job succeeded and an error when it failed", () => {
    expect(MediaJobStatusSchema.safeParse({ ...base, state: "succeeded" }).success).toBe(false);
    expect(MediaJobStatusSchema.safeParse({ ...base, state: "failed" }).success).toBe(false);
    expect(
      MediaJobStatusSchema.safeParse({
        ...base,
        state: "failed",
        error: { code: "JOB_FAILED", message: "x", retryable: false },
      }).success,
    ).toBe(true);
    expect(MediaJobStatusSchema.safeParse({ ...base, state: "running" }).success).toBe(true);
  });
});
