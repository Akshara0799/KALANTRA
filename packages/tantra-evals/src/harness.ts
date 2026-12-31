/**
 * Wires the real Phase 1 engine (validator, permission engine, executor) to the
 * simulated editor, for engine tests, golden plans and (Phase 2) the eval runner.
 */
import {
  DEFAULT_POLICY,
  type AutonomyMode,
  type ProjectSnapshot,
  type TantraPolicy,
} from "@kalantra/tantra-contracts";
import {
  ActionLedger,
  PlanExecutor,
  buildHandles,
  createMemoryStorage,
  decide,
  newPlanId,
  permissionSteps,
  validatePlan,
  type EditorPort,
  type ExecutionResult,
  type PlanDecision,
  type PlanInput,
  type ValidatedPlan,
} from "@kalantra/tantra-core";
import { EditorSim, simulateCommands } from "@kalantra/tantra-editor-sim";
import { MediaSim } from "@kalantra/tantra-media-sim";
import { createToolRegistry } from "@kalantra/tantra-tools";

export const FIXED_CLOCK = { now: () => 0, isoNow: () => "2026-12-12T00:00:00.000Z" };

export interface PreparedPlan {
  validated: ValidatedPlan;
  decision: PlanDecision;
  planId: string;
}

export class EngineHarness {
  readonly sim: EditorSim;
  readonly media: MediaSim;
  readonly registry: ReturnType<typeof createToolRegistry>;
  readonly ledger = new ActionLedger(createMemoryStorage(), "proj_eval");
  readonly executor: PlanExecutor;
  mode: AutonomyMode;

  constructor(
    initial: ProjectSnapshot,
    options: {
      mode?: AutonomyMode;
      policy?: TantraPolicy;
      editor?: (sim: EditorSim) => EditorPort;
      /** The tools offered (default: the alpha set). */
      tools?: Parameters<typeof createToolRegistry>[0];
    } = {},
  ) {
    this.registry = createToolRegistry(options.tools);
    this.sim = new EditorSim({ initial, clock: FIXED_CLOCK });
    this.media = new MediaSim({
      registerAsset: (asset) => this.sim.registerAsset(asset),
      getSnapshot: () => this.sim.getSnapshot(),
      clock: FIXED_CLOCK,
    });
    this.mode = options.mode ?? "autopilot";
    this.executor = new PlanExecutor({
      editor: options.editor ? options.editor(this.sim) : this.sim,
      registry: this.registry,
      policy: options.policy ?? DEFAULT_POLICY,
      ledger: this.ledger,
      media: this.media,
      clock: FIXED_CLOCK,
    });
  }

  snapshot(): Promise<ProjectSnapshot> {
    return this.sim.getSnapshot();
  }

  /** Validates and decides permissions, as the session will before showing a plan. */
  async prepare(
    plan: PlanInput,
    options: { allowRawIds?: boolean; simulate?: boolean } = { allowRawIds: true },
  ): Promise<PreparedPlan> {
    const snapshot = await this.snapshot();
    const validated = validatePlan(plan, {
      registry: this.registry,
      snapshot,
      handles: buildHandles(snapshot),
      ...(options.allowRawIds ? { allowRawIds: true } : {}),
      ...(options.simulate !== false ? { simulate: simulateCommands } : {}),
    });
    const decision = decide({
      mode: this.mode,
      policy: DEFAULT_POLICY,
      snapshot,
      steps: permissionSteps(validated.steps),
    });
    return { validated, decision, planId: newPlanId() };
  }

  /** Executes a prepared plan as if the user approved exactly what was shown. */
  run(
    prepared: PreparedPlan,
    extra: { signal?: AbortSignal; approved?: PlanDecision } = {},
  ): Promise<ExecutionResult> {
    return this.executor.execute(prepared.validated, {
      planId: prepared.planId,
      mode: this.mode,
      approved: extra.approved ?? prepared.decision,
      ...(extra.signal ? { signal: extra.signal } : {}),
    });
  }
}
