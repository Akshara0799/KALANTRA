import { describe, expect, it } from "vitest";
import { DEFAULT_POLICY, allClips, findClip, type ProjectSnapshot } from "@kalantra/tantra-contracts";
import { ClarificationReasonSchema } from "@kalantra/tantra-core";
import { STUDIO_TOOLS } from "@kalantra/tantra-tools";
import { ALPHA_TOOLS } from "./alpha-tools";
import { buildSnapshot } from "./compact-project";
import { loadScenarios, scenarioSnapshot } from "./load";
import type { Scenario } from "./scenario";

const scenarios = loadScenarios();
const toolNames = new Set<string>(ALPHA_TOOLS);
const safeguardIds = new Set(DEFAULT_POLICY.safeguards.map((s) => s.id));

/** Collects every ID-like value a scenario's expectations refer to. */
function referencedIds(s: Scenario): {
  clips: string[];
  assets: string[];
  tracks: string[];
  tools: string[];
} {
  const clips = [...s.setup.selection, ...(s.focus?.clips ?? []), ...(s.expect.clarify?.candidates ?? [])];
  const assets = [...s.setup.selectedAssets, ...(s.focus?.assets ?? [])];
  const tracks: string[] = [];
  for (const { match } of s.expect.args ?? []) {
    if (typeof match.clip === "string") clips.push(match.clip);
    if (typeof match.adjacentClip === "string") clips.push(match.adjacentClip);
    if (typeof match.asset === "string") assets.push(match.asset);
    if (typeof match.basedOnAsset === "string") assets.push(match.basedOnAsset);
    if (typeof match.track === "string") tracks.push(match.track);
  }
  for (const a of s.expect.state ?? []) clips.push(a.clip);
  const t = s.expect.tools;
  const tools = [
    ...(t?.first ? [t.first] : []),
    ...(t?.sequence ?? []),
    ...(t?.includes ?? []),
    ...(t?.excludes ?? []),
    ...(s.expect.args ?? []).map((a) => a.tool),
    ...Object.keys(s.inject ?? {}),
    ...(s.setup.tools ?? []),
  ];
  return { clips, assets, tracks, tools };
}

describe("scenario set", () => {
  it("loads, and ids are unique", () => {
    expect(scenarios.length).toBeGreaterThanOrEqual(33);
    const ids = scenarios.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("migrates all 30 draft cases", () => {
    const migrated = scenarios.filter((s) => s.source.startsWith("draft:")).map((s) => s.source);
    expect(new Set(migrated).size).toBe(30);
  });
});

describe.each(scenarios.map((s) => [s.id, s] as const))("%s", (_id, scenario) => {
  let snapshot: ProjectSnapshot;

  it("builds a valid snapshot", () => {
    snapshot = scenarioSnapshot(scenario);
    expect(snapshot.sequence.tracks.length).toBeGreaterThan(0);
  });

  it("references only things that exist", () => {
    snapshot ??= scenarioSnapshot(scenario);
    const refs = referencedIds(scenario);
    // State assertions may refer to clips that the edit is expected to create;
    // everything else must exist up front.
    const createdByEdit = new Set(
      (scenario.expect.state ?? []).filter((a) => a.field === "exists").map((a) => a.clip),
    );
    for (const clip of refs.clips) {
      if (!createdByEdit.has(clip)) expect(findClip(snapshot, clip), `clip ${clip}`).toBeDefined();
    }
    const assetIds = new Set(snapshot.assets.map((a) => a.id as string));
    const injectedAssets = Object.values(scenario.inject ?? {}).flatMap((r) =>
      "createAssetId" in r ? [r.createAssetId] : [],
    );
    for (const asset of refs.assets)
      expect(assetIds.has(asset) || injectedAssets.includes(asset), `asset ${asset}`).toBe(true);
    const trackIds = new Set(snapshot.sequence.tracks.map((t) => t.id as string));
    for (const track of refs.tracks) expect(trackIds.has(track), `track ${track}`).toBe(true);
    // Studio tools exist when the scenario is signed in to Kalantra Studio (scenario.studio).
    const studioNames = scenario.studio ? STUDIO_TOOLS.map((t) => t.name) : [];
    for (const tool of refs.tools)
      expect(toolNames.has(tool) || studioNames.includes(tool), `tool ${tool}`).toBe(true);
    for (const txId of scenario.expect.args?.flatMap((a) =>
      typeof a.match.transaction === "string" ? [a.match.transaction] : [],
    ) ?? []) {
      expect(
        snapshot.recentActions.some((r) => r.txId === txId),
        `transaction ${txId}`,
      ).toBe(true);
    }
  });

  it("uses known safeguard ids and clarification reasons", () => {
    if (scenario.expect.safeguard) expect(safeguardIds.has(scenario.expect.safeguard)).toBe(true);
    if (scenario.expect.clarify)
      expect(ClarificationReasonSchema.safeParse(scenario.expect.clarify.reason).success).toBe(true);
  });

  it("is internally consistent", () => {
    const outcomes = Array.isArray(scenario.expect.outcome)
      ? scenario.expect.outcome
      : [scenario.expect.outcome];
    if (outcomes.every((o) => ["clarify", "suggest", "await_approval", "refuse", "answer"].includes(o))) {
      // Nothing may change when the turn cannot execute; no end-state checks either.
      expect(scenario.expect.state ?? []).toEqual([]);
    }
    if (scenario.expect.clarify) expect(outcomes).toContain("clarify");
  });
});

describe("buildSnapshot", () => {
  it("converts seconds to frames on the declared rate and computes duration", () => {
    const snap = buildSnapshot({
      fps: "25",
      tracks: [{ id: "v1", kind: "video", clips: [{ id: "c1", asset: "a1", start: 1.5, duration: 4 }] }],
    });
    const c1 = findClip(snap, "c1")!.clip;
    expect(c1.startFrame).toBe(38); // 37.5 rounds half up
    expect(c1.durationFrames).toBe(100);
    expect(snap.sequence.durationFrames).toBe(138);
    expect(snap.assets.map((a) => a.id)).toEqual(["a1"]);
  });

  it("sorts clips by start and indexes tracks per kind", () => {
    const snap = buildSnapshot({
      tracks: [
        {
          id: "v1",
          kind: "video",
          clips: [
            { id: "b", asset: "x", start: 5, duration: 1 },
            { id: "a", asset: "y", start: 0, duration: 1 },
          ],
        },
        { id: "a1", kind: "audio", clips: [] },
        { id: "v2", kind: "video", clips: [] },
      ],
    });
    expect(allClips(snap).map((c) => c.clip.id)).toEqual(["a", "b"]);
    expect(snap.sequence.tracks.map((t) => t.index)).toEqual([0, 0, 1]);
  });
});
