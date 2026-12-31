/**
 * Static plan validation, before approval.
 *
 * Checks every step for: known tool, tool currently available, valid input,
 * resolvable references, step ordering. Steps that can be checked against the
 * current project (no earlier step changes the project before them) also run
 * their preconditions; later steps are re-checked just before execution
 * (executor), because earlier steps change what they operate on.
 *
 * Every step is also compiled best-effort against the current project, to give
 * the plan preview and the permission engine concrete editor commands. The
 * executor recompiles each step for real at execution time.
 *
 * With a simulator (EditorPort.simulate), the plan is also dry-run on a copy of
 * the project: later steps are compiled against the project as the earlier
 * steps leave it, and steps that use an earlier step's output ("@s1.right") get
 * concrete preview commands. The permission engine then sees, before approval,
 * what those steps will remove, so the user is asked once instead of twice.
 *
 * Media jobs that do not depend on an edit run before the edits (mediaFirst):
 * the editor transaction opens at the first edit, so a job placed after one
 * would lock the user out of the timeline while it runs.
 */
import type {
  AnyTool,
  EditorCommand,
  Issue,
  ProjectSnapshot,
  StepOutputs,
  ToolRegistry,
} from "@kalantra/tantra-contracts";
import { nameHandles, type HandleMap } from "../context/handles";
import type { SimulateCommands } from "../ports/editor";
import { MAX_PLAN_STEPS, PlanSchema, parseStepRef, type Plan, type PlanInput } from "../planning/plan-schema";
import { resolveRefs } from "./resolve-refs";

export interface PlanIssue {
  stepId?: string;
  code: string;
  message: string;
  /** Present when asking the user can resolve the issue (clarification). */
  askUser?: Issue["askUser"];
}

export interface ValidatedStep {
  id: string;
  tool: AnyTool;
  rawInput: Record<string, unknown>;
  origin: "user" | "content";
  dependsOn: string[];
  /** Resolved and parsed input; undefined when it depends on outputs not produced yet. */
  input?: unknown;
  /** True when preconditions were evaluated against the current project. */
  checkedNow: boolean;
  /** Best-effort compile against the current project (preview, permissions). */
  previewCommands: EditorCommand[];
  preview: string;
  /** Tool's cost estimate, when its input is known now. */
  estimatedCostUsd?: number;
  /** Simulated project just before this step, when earlier steps change it (permission lookups). */
  previewBefore?: ProjectSnapshot;
}

export interface ValidatedPlan {
  ok: boolean;
  /** Handles issued for this plan; the executor resolves late references with them. */
  handles: HandleMap;
  allowRawIds: boolean;
  goal: string;
  baseRevision: number;
  steps: ValidatedStep[];
  issues: PlanIssue[];
  /** Things the user should know before approving (shown with the plan). */
  notes?: string[];
}

export { MAX_PLAN_STEPS };

export interface ValidateOptions {
  registry: ToolRegistry;
  snapshot: ProjectSnapshot;
  handles: HandleMap;
  allowRawIds?: boolean;
  /** Dry run of editor commands; enables previews of late-bound steps. */
  simulate?: SimulateCommands;
}

export function validatePlan(planInput: PlanInput | Plan, options: ValidateOptions): ValidatedPlan {
  const { registry, snapshot, handles } = options;
  const issues: PlanIssue[] = [];
  const parsed = PlanSchema.safeParse(planInput);
  if (!parsed.success) {
    return {
      ok: false,
      handles,
      allowRawIds: !!options.allowRawIds,
      goal: typeof (planInput as Plan)?.goal === "string" ? (planInput as Plan).goal : "",
      baseRevision: snapshot.revision,
      steps: [],
      issues: [{ code: "INVALID_PLAN", message: parsed.error.issues.map((i) => i.message).join("; ") }],
    };
  }
  const ordered = mediaFirst(parsed.data.steps, registry);
  const plan = { ...parsed.data, steps: ordered.steps };
  const available = new Set(snapshot.capabilities.tools);
  const earlierSteps = new Map<string, readonly string[]>();
  const steps: ValidatedStep[] = [];
  let mutatedBefore = false;
  // Dry run state: the project as the steps so far leave it, and their predicted outputs.
  let simSnapshot: ProjectSnapshot | undefined = options.simulate ? snapshot : undefined;
  const simOutputs = new Map<string, StepOutputs>();

  if (plan.steps.length > MAX_PLAN_STEPS) {
    issues.push({
      code: "TOO_MANY_STEPS",
      message: `This needs ${plan.steps.length} steps; I run at most ${MAX_PLAN_STEPS} at a time. Ask for it in smaller parts.`,
    });
  }
  if (plan.steps.some((s) => registry.get(s.tool)?.binding.kind === "undo") && plan.steps.length > 1) {
    issues.push({ code: "UNDO_NOT_ALONE", message: "An undo must be a plan of its own." });
  }

  for (const step of plan.steps) {
    const fail = (code: string, message: string, askUser?: Issue["askUser"]) =>
      issues.push({ stepId: step.id, code, message, ...(askUser ? { askUser } : {}) });

    if (earlierSteps.has(step.id)) {
      fail("DUPLICATE_STEP", `Step id ${step.id} is used twice.`);
      continue;
    }
    for (const dep of step.dependsOn) {
      if (!earlierSteps.has(dep))
        fail("BAD_DEPENDENCY", `${step.id} depends on ${dep}, which is not an earlier step.`);
    }
    const tool = registry.get(step.tool);
    if (!tool) {
      fail("UNKNOWN_TOOL", `There is no tool called ${step.tool}.`);
      earlierSteps.set(step.id, []);
      continue;
    }
    if (!available.has(tool.name)) {
      fail("TOOL_UNAVAILABLE", `${tool.name} is not available in this project right now.`);
    }

    const resolved = resolveRefs(tool, step.input, {
      handles,
      snapshot,
      earlierSteps,
      ...(options.allowRawIds ? { allowRawIds: true } : {}),
    });
    for (const issue of resolved.issues) fail("UNKNOWN_REF", issue.message);

    const parsedInput = tool.input.safeParse(resolved.input);
    if (!parsedInput.success) {
      fail(
        "INVALID_INPUT",
        `${tool.name}: ${parsedInput.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`,
      );
    }

    const validStep = resolved.issues.length === 0 && parsedInput.success;
    const checkedNow = validStep && !resolved.deferred && !mutatedBefore;
    let previewCommands: EditorCommand[] = [];
    let preview = `${tool.name}`;
    let estimatedCostUsd: number | undefined;

    // A step that uses an earlier step's output: resolve it against the dry run.
    let previewInput: unknown = validStep && !resolved.deferred ? parsedInput.data : undefined;
    if (validStep && resolved.deferred && simSnapshot) {
      const again = resolveRefs(tool, step.input, {
        handles,
        snapshot: simSnapshot,
        earlierSteps,
        stepOutputs: simOutputs,
        ...(options.allowRawIds ? { allowRawIds: true } : {}),
      });
      const reparsed = tool.input.safeParse(again.input);
      if (again.issues.length === 0 && !again.deferred && reparsed.success) previewInput = reparsed.data;
    }
    const previewSnapshot = simSnapshot ?? snapshot;
    const previewBefore = simSnapshot && mutatedBefore ? simSnapshot : undefined;

    if (previewInput !== undefined) {
      const ctx = { snapshot: previewSnapshot };
      if (checkedNow) {
        for (const issue of tool.preconditions?.(parsedInput.data, ctx) ?? []) {
          if (issue.blocking) fail(issue.code, issue.message, issue.askUser);
        }
      } else if (simSnapshot) {
        // A later step, checked against the dry run: questions for the user are asked
        // before approval, not found at run time (audit COR-06). Other problems are
        // left to the check just before the step runs.
        for (const issue of tool.preconditions?.(previewInput as never, ctx) ?? []) {
          if (issue.blocking && issue.askUser) fail(issue.code, issue.message, issue.askUser);
        }
      }
      try {
        preview = tool.describeEffect(previewInput, ctx);
        estimatedCostUsd = tool.estimate?.(previewInput, ctx)?.costUsd;
        if (tool.binding.kind === "editor") previewCommands = tool.binding.compile(previewInput, ctx);
      } catch {
        // A later step may not compile against the current project; it is compiled again at execution.
      }
      if (simSnapshot) simSnapshot = advance(tool, previewInput, simSnapshot, previewCommands, step.id);
    } else if (validStep) {
      preview = `${tool.summary} (uses the result of ${resolved.stepRefs.join(", ")})`;
    }

    steps.push({
      id: step.id,
      tool,
      rawInput: step.input,
      origin: step.origin,
      dependsOn: [...new Set([...step.dependsOn, ...resolved.stepRefs])],
      ...(validStep && !resolved.deferred ? { input: parsedInput.data } : {}),
      checkedNow,
      previewCommands,
      preview,
      ...(estimatedCostUsd !== undefined ? { estimatedCostUsd } : {}),
      ...(previewBefore ? { previewBefore } : {}),
    });
    earlierSteps.set(step.id, tool.outputNames ?? []);
    // Reads and navigation (what the editor shows) leave the project as it was.
    const keepsProject = tool.actionClass === "read" || tool.actionClass === "navigate";
    if (!keepsProject) mutatedBefore = true;
    // A mutating step the dry run cannot follow (media job, failed command, unknown input) ends it.
    if (simSnapshot && !keepsProject && previewInput === undefined) simSnapshot = undefined;
  }

  /** Applies a step to the dry run; returns undefined when the dry run cannot continue. */
  function advance(
    tool: AnyTool,
    input: unknown,
    before: ProjectSnapshot,
    commands: EditorCommand[],
    stepId: string,
  ): ProjectSnapshot | undefined {
    if (tool.binding.kind === "read" || tool.actionClass === "read" || tool.actionClass === "navigate")
      return before;
    if (tool.binding.kind !== "editor" || commands.length === 0) return undefined;
    const result = options.simulate!(before, commands);
    if (!result) return undefined;
    if (tool.outputs) {
      try {
        simOutputs.set(stepId, tool.outputs({ input, before, after: result.after, changes: result.changes }));
      } catch {
        return undefined;
      }
    }
    return result.after;
  }

  return {
    ok: issues.length === 0,
    handles,
    allowRawIds: !!options.allowRawIds,
    // Shown to the user and used as the editor's undo label: names, not handles.
    goal: nameHandles(plan.goal, handles, snapshot),
    baseRevision: snapshot.revision,
    steps,
    issues,
    ...(ordered.notes.length > 0 ? { notes: ordered.notes } : {}),
  };
}

type PlanStep = Plan["steps"][number];

/** Step ids a step uses: declared dependencies and "@s1.output" references in its input. */
function stepDependencies(step: PlanStep): string[] {
  const ids = new Set(step.dependsOn);
  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      const ref = parseStepRef(value);
      if (ref) ids.add(ref.stepId);
    } else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") Object.values(value).forEach(visit);
  };
  visit(step.input);
  return [...ids];
}

/**
 * Moves media jobs that come after an edit, and do not depend on one, to just
 * before the first edit (audit REL-03). Jobs only add assets, so running them
 * earlier changes nothing else; the transaction then opens after they finish.
 * A job that needs an edit's result stays put, and the user is told the
 * timeline is locked while it runs.
 */
export function mediaFirst(
  steps: readonly PlanStep[],
  registry: ToolRegistry,
): { steps: PlanStep[]; notes: string[] } {
  const kind = (s: PlanStep) => registry.get(s.tool)?.binding.kind;
  const firstEdit = steps.findIndex((s) => kind(s) === "editor");
  if (firstEdit < 0) return { steps: [...steps], notes: [] };
  const index = new Map(steps.map((s, i) => [s.id, i] as const));
  const hoisted: PlanStep[] = [];
  const blocked: PlanStep[] = [];
  for (const step of steps.slice(firstEdit + 1)) {
    if (kind(step) !== "media_job") continue;
    // Everything it uses already runs before the first edit, or is itself moved there.
    const free = stepDependencies(step).every((dep) => {
      const at = index.get(dep);
      return at !== undefined && (at < firstEdit || hoisted.some((h) => h.id === dep));
    });
    (free ? hoisted : blocked).push(step);
  }
  const moved = new Set(hoisted.map((s) => s.id));
  const reordered = [
    ...steps.slice(0, firstEdit),
    ...hoisted,
    ...steps.slice(firstEdit).filter((s) => !moved.has(s.id)),
  ];
  // Step ids are s1, s2, … in execution order (the plan schema says so, and the
  // preview, progress and ledger show them): renumber after moving any (audit v2 N-18).
  const renamed = moved.size > 0 ? renumberSteps(reordered) : { steps: reordered, idOf: (id: string) => id };
  const notes = blocked.map(
    (s) =>
      `Step ${renamed.idOf(s.id)} (${registry.get(s.tool)?.summary ?? s.tool}) needs the result of an earlier edit, so the timeline stays locked while it runs.`,
  );
  return { steps: renamed.steps, notes };
}

/** Gives steps the ids s1, s2, … in their order, rewriting dependsOn and `@sN.output` references. */
function renumberSteps(steps: readonly PlanStep[]): { steps: PlanStep[]; idOf: (id: string) => string } {
  const map = new Map(steps.map((s, i) => [s.id, `s${i + 1}`] as const));
  const idOf = (id: string) => map.get(id) ?? id;
  const rewrite = (value: unknown): unknown => {
    if (typeof value === "string") {
      const ref = parseStepRef(value);
      return ref ? `@${idOf(ref.stepId)}.${ref.output}` : value;
    }
    if (Array.isArray(value)) return value.map(rewrite);
    if (value && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rewrite(v)]));
    return value;
  };
  return {
    steps: steps.map((s) => ({
      ...s,
      id: idOf(s.id),
      dependsOn: s.dependsOn.map(idOf),
      input: rewrite(s.input) as PlanStep["input"],
    })),
    idOf,
  };
}
