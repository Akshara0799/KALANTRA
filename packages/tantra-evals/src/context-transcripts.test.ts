import { describe, expect, it } from "vitest";
import type { AssetId } from "@kalantra/tantra-contracts";
import { buildHandles, renderContext } from "@kalantra/tantra-core";
import { buildSnapshot, type CompactProject } from "./compact-project";
import launchPromo from "../fixtures/projects/launch-promo.json";

describe("transcripts in the context pack", () => {
  it("lets the model read a transcribed file that is not on the timeline, in the file's own seconds", () => {
    const snapshot = buildSnapshot(launchPromo as CompactProject);
    snapshot.assets.push({
      id: "asset_interview" as AssetId,
      name: "interview.wav",
      mediaType: "audio",
      origin: "imported",
      status: "online",
      derivedFromAssetId: null,
      duration: { value: 300, rate: snapshot.sequence.rate },
      tags: [],
      transcript: {
        status: "ready",
        language: "en",
        segments: [{ startMs: 500, endMs: 2250, text: "Welcome to the lighthouse tour." }],
      },
    });
    const handles = buildHandles(snapshot);
    const context = renderContext({ snapshot, handles, mode: "copilot", includeTranscripts: true });
    expect(context).toContain(
      `${handles.handleOf("asset_interview")} (not on the timeline; seconds in the file):`,
    );
    expect(context).toContain(`0.5-2.25 s "Welcome to the lighthouse tour."`);
    const without = renderContext({ snapshot, handles, mode: "copilot" });
    expect(without).not.toContain("lighthouse tour");
  });

  it("shows word-timed transcripts in short pieces, so a cut can land between words", () => {
    const snapshot = buildSnapshot(launchPromo as CompactProject);
    const words = "Welcome to the lighthouse tour. Today we climb all two hundred and twelve steps together"
      .split(" ")
      .map((text, i) => ({ startMs: 1000 + i * 400, endMs: 1000 + i * 400 + 350, text }));
    words[7]!.startMs += 600; // a pause before "climb"
    words[7]!.endMs += 600;
    snapshot.assets.push({
      id: "asset_interview" as AssetId,
      name: "interview.wav",
      mediaType: "audio",
      origin: "imported",
      status: "online",
      derivedFromAssetId: null,
      duration: { value: 300, rate: snapshot.sequence.rate },
      tags: [],
      transcript: {
        status: "ready",
        segments: [{ startMs: 1000, endMs: 6950, text: words.map((w) => w.text).join(" "), words }],
      },
    });
    const context = renderContext({
      snapshot,
      handles: buildHandles(snapshot),
      mode: "copilot",
      includeTranscripts: true,
    });
    expect(context).toContain(`1-2.95 s "Welcome to the lighthouse tour."`); // a sentence ends
    expect(context).toContain(`3-3.75 s "Today we"`); // the pause
    expect(context).toContain(`4.4-6.95 s "climb all two hundred and twelve steps together"`); // at most 8 words
  });
});
