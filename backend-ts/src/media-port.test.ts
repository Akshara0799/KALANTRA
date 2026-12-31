import { describe, expect, it } from "vitest";
import type { MediaJobRequest, ProjectId } from "@kalantra/tantra-contracts";
import { estimateJobCostUsd } from "./media-port.js";

const five: MediaJobRequest = {
  kind: "video.generate",
  projectId: "p1" as ProjectId,
  idempotencyKey: "k-12345678",
  params: { prompt: "waves", aspectRatio: "16:9", durationSeconds: 5 },
};

describe("server-side job cost", () => {
  it("uses the media service's own price when there is one (fal.ai video costs more)", () => {
    expect(estimateJobCostUsd(five)).toBeCloseTo(0.35);
    expect(estimateJobCostUsd(five, { estimateCostUsd: () => 1.4 })).toBeCloseTo(1.4);
  });
});
