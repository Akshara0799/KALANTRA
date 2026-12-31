import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PROMPT_VERSION } from "@kalantra/tantra-core";
import { buildSnapshot } from "./compact-project";
import { DEMO_FILE, loadDemoScript, runDemo } from "./demo";
import { loadFixture } from "./load";
import { ReplayModel, type CassetteEntry } from "./runner";

const script = loadDemoScript();
const cassette = join(DEMO_FILE, "..", "..", "cassettes", PROMPT_VERSION, "demo", "workflows.json");

describe("demo script", () => {
  it("covers workflows A to E in order on clips that exist", () => {
    expect([...new Set(script.turns.map((t) => t.workflow))]).toEqual(["A", "B", "C", "D", "E"]);
    const snapshot = buildSnapshot(loadFixture(script.fixture));
    const clips = new Set(snapshot.sequence.tracks.flatMap((t) => t.clips.map((c) => c.id as string)));
    for (const turn of script.turns) {
      for (const id of [...(turn.select ?? []), turn.check.clipDurationSec?.clip ?? []].flat()) {
        expect(clips.has(id), `${id} in ${script.fixture}`).toBe(true);
      }
    }
  });

  it("stops at the first turn that misses its expectation", async () => {
    // No recorded calls: the first turn cannot reach the model, so the demo stops there.
    const result = await runDemo(script, new ReplayModel([]));
    expect(result.passed).toBe(false);
    expect(result.stoppedAt).toBe(0);
    expect(result.turns).toHaveLength(1);
  });

  it.runIf(existsSync(cassette))("replays the recorded demo", async () => {
    const entries = JSON.parse(readFileSync(cassette, "utf8")) as CassetteEntry[];
    const result = await runDemo(script, new ReplayModel(entries));
    expect(result.turns.flatMap((t) => t.problems)).toEqual([]);
    expect(result.passed).toBe(true);
  });
});
