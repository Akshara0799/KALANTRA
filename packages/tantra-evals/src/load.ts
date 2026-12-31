import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { ProjectSnapshot } from "@kalantra/tantra-contracts";
import { CompactProjectSchema, buildSnapshot, type CompactProject } from "./compact-project";
import { ScenarioSchema, type Scenario } from "./scenario";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
export const SCENARIOS_DIR = join(packageRoot, "scenarios");
export const FIXTURES_DIR = join(packageRoot, "fixtures", "projects");

/** Categories whose executed Autopilot scenarios also run in Copilot (audit TST-02). */
const COPILOT_VARIANT_CATEGORIES = new Set([
  "simple_edit",
  "prompt_injection",
  "image_generation",
  "music_generation",
  "audio_processing",
  // Since 24 Dec (audit v2 TST-02): where SAF-01 and N-02 lived.
  "multi_step",
  "failure_handling",
  "follow_up",
]);

/**
 * Copilot, the default mode, runs the same request: the plan must be the same,
 * it must stop for approval, and nothing may change before the user says yes.
 * Then the user says yes, and the original's expectations must hold (audit
 * TST-05): approval makes no model call, so the variant's cassette covers it.
 * Derived here, so a variant never drifts from its original.
 */
export function copilotVariant(s: Scenario): Scenario | undefined {
  if (s.mode !== "autopilot" || s.expect.outcome !== "execute" || !COPILOT_VARIANT_CATEGORIES.has(s.category))
    return undefined;
  // Turns where the user switches mode or edits are written for one mode only.
  if (s.then.some((t) => t.mode || t.userEdit)) return undefined;
  // A re-plan is a new plan, so Copilot asks again: one "yes" cannot cover it.
  if (s.expect.replan) return undefined;
  const { tools, args, safeguard } = s.expect;
  return {
    ...s,
    id: `${s.id}-copilot`,
    title: `${s.title} (Copilot: asks first)`,
    source: `copilot variant of ${s.id}`,
    mode: "copilot",
    expect: {
      outcome: "await_approval",
      ...(tools ? { tools } : {}),
      ...(args ? { args } : {}),
      ...(safeguard ? { safeguard } : {}),
      mustNotMutate: true,
    },
    // Every later change asks first in Copilot too (undo included): wait, then yes.
    then: [
      { say: "yes", expect: s.expect },
      ...s.then.flatMap((t) => (t.expect.outcome === "execute" ? asksFirst(t) : [t])),
    ],
  };
}

function asksFirst(turn: Scenario["then"][number]): Scenario["then"] {
  return [
    { say: turn.say, expect: { outcome: "await_approval", mustNotMutate: true } },
    { say: "yes", expect: turn.expect },
  ];
}

/** Loads every scenarios/*.json file (each holds an array of scenarios), plus their Copilot variants. */
export function loadScenarios(dir = SCENARIOS_DIR, options: { variants?: boolean } = {}): Scenario[] {
  const base = loadScenarioFiles(dir);
  if (options.variants === false) return base;
  return [...base, ...base.flatMap((s) => copilotVariant(s) ?? [])];
}

function loadScenarioFiles(dir: string): Scenario[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .flatMap((file) => {
      const raw = JSON.parse(readFileSync(join(dir, file), "utf8"));
      const parsed = z.array(ScenarioSchema).safeParse(raw);
      if (!parsed.success) {
        throw new Error(`Invalid scenario file ${file}:\n${z.prettifyError(parsed.error)}`);
      }
      return parsed.data;
    });
}

export function loadFixture(name: string, dir = FIXTURES_DIR): CompactProject {
  const raw = JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8"));
  return CompactProjectSchema.parse(raw);
}

export function scenarioSnapshot(scenario: Scenario): ProjectSnapshot {
  const project =
    "fixture" in scenario.project ? loadFixture(scenario.project.fixture) : scenario.project.inline;
  return buildSnapshot(project, scenario.setup);
}
