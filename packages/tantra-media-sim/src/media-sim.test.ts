import { describe, expect, it } from "vitest";
import {
  ProjectSnapshotSchema,
  isTerminalJobState,
  type Asset,
  type MediaJobRequest,
  type MediaJobStatus,
  type ProjectSnapshot,
} from "@kalantra/tantra-contracts";
import { isPortError } from "@kalantra/tantra-core";
import { MediaSim } from "./media-sim";

const clock = { now: () => 0, isoNow: () => "2026-12-14T00:00:00.000Z" };

function project(): ProjectSnapshot {
  return ProjectSnapshotSchema.parse({
    capturedAt: clock.isoNow(),
    revision: 0,
    project: { id: "p", name: "P" },
    sequence: {
      id: "s",
      name: "S",
      rate: { num: 30, den: 1 },
      width: 1920,
      height: 1080,
      durationFrames: 0,
      tracks: [],
    },
    assets: [
      {
        id: "vo",
        name: "voice.wav",
        mediaType: "audio",
        origin: "imported",
        duration: { value: 480_000, rate: { num: 48000, den: 1 } },
      },
    ],
    selection: {},
    playheadFrame: 0,
    capabilities: { tools: [] },
  });
}

function setup(latencyMs = 0) {
  const snapshot = project();
  const registered: Asset[] = [];
  const media = new MediaSim({
    registerAsset: (asset) => {
      registered.push(asset);
      const i = snapshot.assets.findIndex((a) => a.id === asset.id);
      if (i >= 0) snapshot.assets[i] = asset;
      else snapshot.assets.push(asset);
    },
    getSnapshot: async () => structuredClone(snapshot),
    clock,
    latencyMs,
    transcripts: { vo: [{ start: 0, end: 4, text: "Hello there." }] },
  });
  return { media, registered, snapshot };
}

const request = (
  r: Omit<MediaJobRequest, "projectId" | "idempotencyKey">,
  key = "plan_1:s1",
): MediaJobRequest => ({ ...r, projectId: "p", idempotencyKey: key }) as MediaJobRequest;

async function finished(media: MediaSim, jobId: string): Promise<MediaJobStatus> {
  for (let i = 0; i < 100; i++) {
    const status = await media.get(jobId as never);
    if (isTerminalJobState(status.state)) return status;
    await new Promise((r) => setTimeout(r, 2));
  }
  throw new Error("job did not finish");
}

const music = {
  kind: "music.generate" as const,
  params: { prompt: "warm piano", durationMs: 42_000, instrumentalOnly: true },
};

describe("MediaSim", () => {
  it("registers outputs as assets with provenance before reporting success", async () => {
    const { media, registered } = setup();
    const submitted = await media.submit(request(music));
    expect(submitted).toMatchObject({ state: "queued", estimatedCostUsd: 0.2 });
    const done = await finished(media, submitted.jobId);
    expect(done.state).toBe("succeeded");
    expect(registered).toHaveLength(1);
    expect(registered[0]).toMatchObject({
      id: done.result!.assetIds[0],
      mediaType: "audio",
      origin: "generated",
      duration: { value: 42 * 48000 },
      provenance: { jobId: submitted.jobId, prompt: "warm piano", provider: "simulated" },
    });
  });

  it("is idempotent: the same key never starts a second paid job", async () => {
    const { media } = setup();
    const a = await media.submit(request(music));
    const b = await media.submit(request(music));
    expect(b.jobId).toBe(a.jobId);
    expect(media.submitted).toHaveLength(1);
  });

  it("rejects a job estimated above its cost cap", async () => {
    const { media } = setup();
    const capped = { ...request(music), maxCostUsd: 0.1 };
    await expect(media.submit(capped)).rejects.toSatisfy(
      (e: unknown) => isPortError(e) && e.error.code === "BUDGET_EXCEEDED",
    );
  });

  it("cancels a running job without registering anything", async () => {
    const { media, registered } = setup(50);
    const job = await media.submit(request(music));
    const cancelled = await media.cancel(job.jobId);
    expect(cancelled.state).toBe("cancelled");
    await new Promise((r) => setTimeout(r, 70));
    expect(registered).toEqual([]);
  });

  it("fails injected jobs with the given error", async () => {
    const { media, registered } = setup();
    media.injectFailure({ kind: "music.generate", error: { code: "PROVIDER_QUOTA_EXCEEDED" } });
    const job = await media.submit(request(music));
    const done = await finished(media, job.jobId);
    expect(done).toMatchObject({ state: "failed", error: { code: "PROVIDER_QUOTA_EXCEEDED" } });
    expect(registered).toEqual([]);
  });

  it("cleans audio into a new derived asset and keeps the original", async () => {
    const { media, snapshot } = setup();
    const job = await media.submit(
      request({
        kind: "audio.cleanup",
        params: { assetId: "vo" as never, operations: ["noise_reduction"], strength: "medium" },
      }),
    );
    const done = await finished(media, job.jobId);
    const cleaned = snapshot.assets.find((a) => a.id === done.result!.assetIds[0])!;
    expect(cleaned).toMatchObject({
      origin: "processed",
      derivedFromAssetId: "vo",
      name: "voice (cleaned).wav",
    });
    expect(snapshot.assets.find((a) => a.id === "vo")?.origin).toBe("imported");
  });

  it("attaches a transcript to the source asset", async () => {
    const { media, snapshot } = setup();
    const job = await media.submit(
      request({
        kind: "speech.transcribe",
        params: { assetId: "vo" as never, wordTimestamps: false, diarize: false },
      }),
    );
    await finished(media, job.jobId);
    expect(snapshot.assets.find((a) => a.id === "vo")?.transcript).toEqual({
      status: "ready",
      language: "en",
      segments: [{ startMs: 0, endMs: 4000, text: "Hello there." }],
    });
  });
});
