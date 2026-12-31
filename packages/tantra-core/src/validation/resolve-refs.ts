/**
 * Maps reference fields in a tool input (handles such as "C3", step outputs such
 * as "@s1.right") to real IDs.
 */
import {
  findAsset,
  findClip,
  findTrack,
  type AnyTool,
  type ProjectSnapshot,
  type RefKind,
  type StepOutputs,
} from "@kalantra/tantra-contracts";
import { handleKindFor, type HandleMap } from "../context/handles";
import { parseStepRef } from "../planning/plan-schema";

export interface RefIssue {
  field: string;
  value: string;
  message: string;
}

export interface ResolveOptions {
  handles: HandleMap;
  snapshot: ProjectSnapshot;
  /** Outputs of steps already executed. Absent during static validation. */
  stepOutputs?: ReadonlyMap<string, StepOutputs>;
  /** Steps listed before this one, with the outputs their tools declare. */
  earlierSteps: ReadonlyMap<string, readonly string[]>;
  /** Accept real IDs that exist in the snapshot (tests, internal callers). The LLM path uses handles only. */
  allowRawIds?: boolean;
}

export interface ResolveResult {
  input: Record<string, unknown>;
  issues: RefIssue[];
  /** Step ids this input depends on through "@" references. */
  stepRefs: string[];
  /** True if some "@" reference could not be resolved yet (static validation). */
  deferred: boolean;
}

function exists(snapshot: ProjectSnapshot, kind: RefKind, id: string): boolean {
  switch (kind) {
    case "clip":
    case "clips":
      return !!findClip(snapshot, id);
    case "track":
      return !!findTrack(snapshot, id);
    case "asset":
      return !!findAsset(snapshot, id);
    case "transaction":
      return snapshot.recentActions.some((a) => a.txId === id);
  }
}

export function resolveRefs(
  tool: AnyTool,
  input: Record<string, unknown>,
  options: ResolveOptions,
): ResolveResult {
  const out: Record<string, unknown> = { ...input };
  const issues: RefIssue[] = [];
  const stepRefs = new Set<string>();
  let deferred = false;

  const resolveOne = (field: string, kind: RefKind, value: string): string | string[] | undefined => {
    const stepRef = parseStepRef(value);
    if (stepRef) {
      const declared = options.earlierSteps.get(stepRef.stepId);
      if (!declared) {
        issues.push({
          field,
          value,
          message: `${value} refers to step ${stepRef.stepId}, which is not an earlier step.`,
        });
        return undefined;
      }
      if (!declared.includes(stepRef.output)) {
        issues.push({ field, value, message: `Step ${stepRef.stepId} has no output "${stepRef.output}".` });
        return undefined;
      }
      stepRefs.add(stepRef.stepId);
      const produced = options.stepOutputs?.get(stepRef.stepId)?.[stepRef.output];
      if (produced === undefined) {
        deferred = true;
        return value;
      }
      return produced;
    }
    const fromHandle = options.handles.resolve(value, handleKindFor(kind));
    if (fromHandle) return fromHandle;
    if (options.allowRawIds && exists(options.snapshot, kind, value)) return value;
    issues.push({ field, value, message: `"${value}" is not a known ${handleKindFor(kind)} reference.` });
    return undefined;
  };

  for (const [field, kind] of Object.entries(tool.refs) as Array<[string, RefKind]>) {
    const value = input[field];
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      out[field] = value.flatMap((v) => {
        const r = typeof v === "string" ? resolveOne(field, kind, v) : undefined;
        return r === undefined ? [] : Array.isArray(r) ? r : [r];
      });
    } else if (typeof value === "string") {
      const r = resolveOne(field, kind, value);
      if (r !== undefined) out[field] = r;
    }
  }
  return { input: out, issues, stepRefs: [...stepRefs], deferred };
}
