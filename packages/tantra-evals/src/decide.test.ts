/**
 * decide() table by table (audit TST-06): every mode against every action
 * class, then each safeguard and Autopilot limit on its own. The engine or
 * server re-runs the same function, so these rows are the contract.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_POLICY,
  type ActionClass,
  type AutonomyMode,
  type Decision,
  type EditorCommand,
} from "@kalantra/tantra-contracts";
import { decide, type PermissionStep } from "@kalantra/tantra-core";
import { buildSnapshot } from "./compact-project";
import { loadFixture } from "./load";

const snapshot = buildSnapshot(loadFixture("two-scenes"));
const step = (s: Partial<PermissionStep> & { actionClass: ActionClass }): PermissionStep => ({
  id: "s1",
  origin: "user",
  commands: [],
  ...s,
});
const run = (mode: AutonomyMode, steps: PermissionStep[], sessionSpentUsd?: number) =>
  decide({
    mode,
    policy: DEFAULT_POLICY,
    snapshot,
    steps,
    ...(sessionSpentUsd !== undefined ? { sessionSpentUsd } : {}),
  });
const cmd = (c: Record<string, unknown>) => c as unknown as EditorCommand;

describe("decide(): mode by action class", () => {
  const table: Array<[ActionClass, Decision, Decision, Decision]> = [
    // class               assistant  copilot    autopilot
    ["read", "allow", "allow", "allow"],
    ["reversible_edit", "deny", "approve", "allow"],
    ["destructive_edit", "deny", "approve", "approve"],
    ["paid_generation", "deny", "approve", "allow"],
    ["paid_processing", "deny", "approve", "allow"],
    ["local_processing", "deny", "approve", "allow"],
    ["file_write", "deny", "approve", "approve"],
    ["export", "deny", "approve", "approve"],
  ];
  for (const [actionClass, assistant, copilot, autopilot] of table) {
    it(`${actionClass}: assistant ${assistant}, copilot ${copilot}, autopilot ${autopilot}`, () => {
      expect(run("assistant", [step({ actionClass })]).decision).toBe(assistant);
      expect(run("copilot", [step({ actionClass })]).decision).toBe(copilot);
      expect(run("autopilot", [step({ actionClass })]).decision).toBe(autopilot);
    });
  }

  it("takes the strictest step of a plan", () => {
    const plan = [step({ actionClass: "read" }), step({ id: "s2", actionClass: "destructive_edit" })];
    expect(run("autopilot", plan).decision).toBe("approve");
  });
});

describe("decide(): safeguards in Autopilot", () => {
  const cases: Array<{ name: string; steps: PermissionStep[]; decision: Decision; safeguard: string }> = [
    {
      name: "deleting two clips",
      steps: [
        step({
          actionClass: "destructive_edit",
          commands: [cmd({ type: "clip.delete", clipIds: ["clip_intro", "clip_demo"], ripple: false })],
        }),
      ],
      decision: "approve",
      safeguard: "multi_clip_delete",
    },
    {
      name: "removing over 25% of the sequence",
      steps: [
        step({
          actionClass: "destructive_edit",
          commands: [cmd({ type: "clip.delete", clipIds: ["clip_demo"], ripple: true })],
        }),
      ],
      decision: "approve",
      safeguard: "large_timeline_removal",
    },
    {
      name: "changing three clips",
      steps: ["clip_intro", "clip_demo", "clip_bgm"].map((clipId, i) =>
        step({
          id: `s${i + 1}`,
          actionClass: "reversible_edit",
          commands: [cmd({ type: "clip.set_volume", clipId, volumePercent: 50 })],
        }),
      ),
      decision: "approve",
      safeguard: "batch_modify",
    },
    {
      name: "a step derived from media content",
      steps: [step({ actionClass: "reversible_edit", origin: "content" })],
      decision: "approve",
      safeguard: "untrusted_derived_action",
    },
    {
      name: "a generation over $0.50",
      steps: [step({ actionClass: "paid_generation", estimatedCostUsd: 0.6 })],
      decision: "approve",
      safeguard: "expensive_generation",
    },
  ];
  for (const c of cases) {
    it(`${c.name}: ${c.decision} (${c.safeguard})`, () => {
      const result = run("autopilot", c.steps);
      expect(result.decision).toBe(c.decision);
      expect(result.triggered.map((t) => t.id)).toContain(c.safeguard);
    });
  }

  it("refuses a locked track in every mode", () => {
    const locked = buildSnapshot({
      ...loadFixture("two-scenes"),
      tracks: loadFixture("two-scenes").tracks.map((t) => (t.id === "track_v1" ? { ...t, locked: true } : t)),
    });
    const trim = step({
      actionClass: "reversible_edit",
      commands: [cmd({ type: "clip.trim", clipId: "clip_intro", trimStartFrames: 0, trimEndFrames: 30 })],
    });
    for (const mode of ["copilot", "autopilot"] as const) {
      const result = decide({ mode, policy: DEFAULT_POLICY, snapshot: locked, steps: [trim] });
      expect(result.decision).toBe("deny");
      expect(result.triggered.map((t) => t.id)).toContain("locked_track");
    }
  });
});

describe("decide(): Autopilot limits", () => {
  it("asks above 10 steps", () => {
    const steps = Array.from({ length: 11 }, (_, i) => step({ id: `s${i}`, actionClass: "read" }));
    expect(run("autopilot", steps)).toMatchObject({
      decision: "approve",
      limits: [expect.stringMatching(/11 steps/)],
    });
  });

  it("asks above $2 per plan and above $10 per session", () => {
    const pricey = [0.4, 0.4, 0.4, 0.45, 0.45].map((cost, i) =>
      step({ id: `s${i}`, actionClass: "paid_generation", estimatedCostUsd: cost }),
    );
    expect(run("autopilot", pricey).limits).toEqual([
      expect.stringMatching(/above the autopilot limit of \$2/),
    ]);
    const one = [step({ actionClass: "paid_generation", estimatedCostUsd: 0.3 })];
    expect(run("autopilot", one, 9.9).limits).toEqual([expect.stringMatching(/in this session/)]);
    expect(run("autopilot", one, 1).decision).toBe("allow");
  });

  it("Copilot has no limits to report: it asks anyway", () => {
    const steps = Array.from({ length: 11 }, (_, i) => step({ id: `s${i}`, actionClass: "read" }));
    expect(run("copilot", steps).limits).toEqual([]);
  });
});
