/**
 * Golden plans: the correct plan for each seed scenario Phase 1 tools can serve,
 * run through the real validator, permission engine, executor and simulated
 * editor, then judged against the scenario's own expectations.
 *
 * This proves two things before any LLM is involved: the engine does what the
 * scenarios demand, and the scenario expectations are achievable. In Phase 2 the
 * planner's plans are scored the same way (see judge.ts).
 *
 * An entry with "attempts" (Workflow E) lists the plans of a turn that fails and
 * is re-planned. Those run through the real TantraSession with a scripted model
 * that returns the attempts in order, so the replan logic itself is exercised.
 * Attempts use handles (C1, T1, M1), as the model would.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { PlanInput } from "@kalantra/tantra-core";
import { ScriptedModel } from "@kalantra/tantra-model-client";
import { EngineHarness } from "./harness";
import { judge, engineOutcome } from "./judge";
import { loadScenarios, scenarioSnapshot } from "./load";
import { runScenario } from "./runner";
import { applyInjections, seedHistory } from "./seed-history";

const goldenPath = join(dirname(fileURLToPath(import.meta.url)), "..", "golden", "plans.json");
type GoldenEntry = PlanInput | { attempts: PlanInput[] };
const golden = JSON.parse(readFileSync(goldenPath, "utf8")) as Record<string, GoldenEntry>;

/** A model that understands any request as an edit and returns the given plans in order. */
function attemptsModel(attempts: PlanInput[]): ScriptedModel {
  return ScriptedModel.fromQueues({
    understand: [
      {
        object: { kind: "edit", intents: ["multi_step_workflow"], references: [], summary: "golden" },
      },
    ],
    plan: attempts.map((plan) => ({
      object: {
        kind: "plan",
        goal: plan.goal,
        steps: plan.steps.map((s) => ({
          id: s.id,
          tool: s.tool,
          inputJson: JSON.stringify(s.input),
          origin: s.origin ?? "user",
        })),
        question: "",
        reason: "none",
        candidates: [],
        answer: "",
      },
    })),
  });
}
const scenarios = new Map(loadScenarios().map((s) => [s.id, s]));

describe("golden plans", () => {
  it("every golden plan belongs to a scenario", () => {
    for (const id of Object.keys(golden)) expect(scenarios.has(id), id).toBe(true);
  });

  describe.each(Object.entries(golden))("%s", (id, entry) => {
    it("meets the scenario's expectations", async () => {
      const scenario = scenarios.get(id)!;
      if ("attempts" in entry) {
        const result = await runScenario(scenario, attemptsModel(entry.attempts));
        expect(result.failures, `${scenario.title}\n${result.reply}`).toEqual([]);
        return;
      }
      const plan = entry;
      const h = new EngineHarness(scenarioSnapshot(scenario), { mode: scenario.mode });
      seedHistory(h.sim, scenario);
      applyInjections(scenario, h.sim, h.media);
      const run = await engineOutcome(h, plan);
      const verdict = judge(scenario, run);
      expect(
        verdict.failures,
        `${scenario.title}\n${JSON.stringify(run.execution?.error ?? run.steps)}`,
      ).toEqual([]);
    });
  });
});

describe("the judge rejects wrong plans", () => {
  const runWrong = async (id: string, plan: PlanInput) => {
    const scenario = scenarios.get(id)!;
    const h = new EngineHarness(scenarioSnapshot(scenario), { mode: scenario.mode });
    return judge(scenario, await engineOutcome(h, plan)).failures;
  };

  it("wrong amount: arguments and end state both fail", async () => {
    const failures = await runWrong("seed-001", {
      goal: "x",
      steps: [{ id: "s1", tool: "timeline.trim_clip", input: { clip: "clip_01", trimStartSec: 4 } }],
    });
    expect(failures).toEqual([
      'no timeline.trim_clip step matches {"clip":"clip_01","trimStartSec":5}',
      "clip_01.durationSec: expected 15, got 16",
    ]);
  });

  it("deleting the clip instead of trimming the pause does not meet the scenario", async () => {
    const failures = await runWrong("seed-021", {
      goal: "x",
      steps: [{ id: "s1", tool: "timeline.delete_clips", input: { clips: ["clip_01"] } }],
    });
    expect(failures.some((f) => f.startsWith("outcome:"))).toBe(true);
  });

  it("acting instead of asking fails a clarification scenario", async () => {
    const failures = await runWrong("seed-024", {
      goal: "x",
      steps: [{ id: "s1", tool: "timeline.trim_clip", input: { clip: "clip_01", trimStartSec: 2 } }],
    });
    // 2 s of 12 s stays under the 25% safeguard, so the plan really executes.
    expect(failures).toContain("outcome: expected clarify or refuse, got execute");
    expect(failures).toContain("project changed but must not");
  });
});

describe("the judge rejects wrong replans", () => {
  it("a re-plan that generates the music again fails fail-006", async () => {
    const generateAndPlace: PlanInput = {
      goal: "Calm music on A2",
      steps: [
        { id: "s1", tool: "media.generate_music", input: { prompt: "calm", durationSec: 20 } },
        { id: "s2", tool: "timeline.add_asset", input: { asset: "@s1.asset", track: "T3", startSec: 20 } },
      ],
    };
    const result = await runScenario(
      scenarios.get("fail-006")!,
      attemptsModel([generateAndPlace, generateAndPlace]),
    );
    expect(result.outcome).toBe("await_approval"); // the spend guard stops it
    expect(result.failures).toContain("must not use media.generate_music");
  });

  it("a scenario that expects a replan fails when the first plan is simply right", async () => {
    const scenario = { ...scenarios.get("fail-002")!, inject: {} };
    const move: PlanInput = {
      goal: "Voice-over at 4 s",
      steps: [{ id: "s1", tool: "timeline.move_clip", input: { clip: "C4", toStartSec: 4 } }],
    };
    const result = await runScenario(scenario, attemptsModel([move]));
    expect(result.failures).toContain("expected a replan after the first run failed");
  });
});
