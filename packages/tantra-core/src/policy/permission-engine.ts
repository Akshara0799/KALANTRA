/**
 * Permission engine (ENG-027): decides, for a set of steps and their editor
 * commands, whether Tantra may run them now, must ask first, or must refuse.
 *
 * Pure function over policy data, so Person 1 / Person 2 can run the same check
 * on the editor or server side.
 *
 * decision = strictest of (mode x action class) and every matching safeguard.
 * Safeguards can only make a decision stricter (`stricter`).
 */
import {
  findClip,
  findTrack,
  stricter,
  type ActionClass,
  type AutonomyMode,
  type Decision,
  type EditorCommand,
  type ProjectSnapshot,
  type Safeguard,
  type TantraPolicy,
} from "@kalantra/tantra-contracts";

export interface PermissionStep {
  id: string;
  actionClass: ActionClass;
  origin: "user" | "content";
  commands: readonly EditorCommand[];
  estimatedCostUsd?: number;
  /**
   * The project just before this step, when earlier steps change it. Clip and
   * track lookups use it, so a step that acts on a clip an earlier step created
   * (the right half of a split) is judged by that clip. Defaults to the plan's snapshot.
   */
  before?: ProjectSnapshot;
}

export interface TriggeredSafeguard {
  id: string;
  decision: Decision;
  reason: string;
  stepIds: string[];
}

export interface StepDecision {
  stepId: string;
  base: Decision;
  decision: Decision;
  safeguards: string[];
}

export interface PlanDecision {
  decision: Decision;
  steps: StepDecision[];
  triggered: TriggeredSafeguard[];
  /** Autopilot limits that were exceeded. */
  limits: string[];
}

export interface DecideInput {
  mode: AutonomyMode;
  policy: TantraPolicy;
  snapshot: ProjectSnapshot;
  steps: readonly PermissionStep[];
  /** Media spend already incurred in this session (Autopilot's session limit). */
  sessionSpentUsd?: number;
}

const RANK: Record<Decision, number> = { allow: 0, approve: 1, deny: 2 };

export function isStricter(a: Decision, b: Decision): boolean {
  return RANK[a] > RANK[b];
}

/**
 * What an "overwrite" placement (clip.insert or clip.move with onOverlap
 * "overwrite") removes from its target track: clips it covers completely
 * (deleted), clips it cuts (modified) and the frames it clears. Mirrors the
 * editor's overwrite edit; pure, so the editor or server can run the same check.
 */
export function overwriteEffects(
  command: EditorCommand,
  snapshot: ProjectSnapshot,
): { deleted: string[]; modified: string[]; removedFrames: number } {
  const none = { deleted: [], modified: [], removedFrames: 0 };
  if ((command.type !== "clip.insert" && command.type !== "clip.move") || command.onOverlap !== "overwrite") {
    return none;
  }
  let trackId: string;
  let start: number;
  let length: number;
  let self: string | undefined;
  if (command.type === "clip.move") {
    const found = findClip(snapshot, command.clipId);
    if (!found) return none;
    trackId = command.toTrackId ?? found.track.id;
    start = command.toStartFrame;
    length = found.clip.durationFrames;
    self = found.clip.id;
  } else {
    trackId = command.trackId;
    start = command.startFrame;
    length = command.durationFrames ?? assetFrames(snapshot, command.assetId);
  }
  const track = findTrack(snapshot, trackId);
  if (!track || length <= 0) return none;
  const end = start + length;
  const deleted: string[] = [];
  const modified: string[] = [];
  let removed = 0;
  for (const clip of track.clips) {
    if (clip.id === self) continue;
    const clipEnd = clip.startFrame + clip.durationFrames;
    const overlap = Math.min(end, clipEnd) - Math.max(start, clip.startFrame);
    if (overlap <= 0) continue;
    removed += overlap;
    if (clip.startFrame >= start && clipEnd <= end) deleted.push(clip.id);
    else modified.push(clip.id);
  }
  return { deleted, modified, removedFrames: removed };
}

/** An asset's length in sequence frames (an insert without an explicit duration uses all of it). */
function assetFrames(snapshot: ProjectSnapshot, assetId: string): number {
  const duration = snapshot.assets.find((a) => a.id === assetId)?.duration;
  if (!duration) return 0;
  const seconds = (duration.value * duration.rate.den) / duration.rate.num;
  const rate = snapshot.sequence.rate;
  return Math.round((seconds * rate.num) / rate.den);
}

/** Clip ids a command changes (targets, not ripple side effects). */
function targetedClips(command: EditorCommand): string[] {
  switch (command.type) {
    case "clip.delete":
      return command.clipIds;
    case "transition.apply":
      return [command.clipId, ...(command.adjacentClipId ? [command.adjacentClipId] : [])];
    case "clip.insert":
    case "title.add":
    // A whole-editor command names no clip Tantra can see: its action class decides.
    case "engine.run":
      return [];
    default:
      return [command.clipId];
  }
}

function targetedTracks(command: EditorCommand, snapshot: ProjectSnapshot): string[] {
  const fromClips = targetedClips(command).flatMap((id) => {
    const track = findClip(snapshot, id)?.track;
    return track ? [track.id] : [];
  });
  if (command.type === "clip.insert" || command.type === "title.add") return [command.trackId];
  if (command.type === "clip.move" && command.toTrackId) return [...fromClips, command.toTrackId];
  return fromClips;
}

/** Frames removed from the sequence by a command (trims, deletes and overwrites). */
function removedFrames(command: EditorCommand, snapshot: ProjectSnapshot): number {
  if (command.type === "clip.trim") return command.trimStartFrames + command.trimEndFrames;
  if (command.type === "clip.insert" || command.type === "clip.move") {
    return overwriteEffects(command, snapshot).removedFrames;
  }
  if (command.type === "clip.delete") {
    return [...new Set(command.clipIds)].reduce(
      (sum, id) => sum + (findClip(snapshot, id)?.clip.durationFrames ?? 0),
      0,
    );
  }
  return 0;
}

function evaluate(safeguard: Safeguard, input: DecideInput): string[] | undefined {
  const { steps, snapshot } = input;
  const mutating = steps.filter((s) => s.commands.length > 0);
  switch (safeguard.kind) {
    case "delete_count": {
      const deletedBy = (s: PermissionStep) =>
        s.commands.flatMap((c) =>
          c.type === "clip.delete" ? c.clipIds : overwriteEffects(c, s.before ?? snapshot).deleted,
        );
      const deleting = mutating.filter((s) => deletedBy(s).length > 0);
      const count = new Set(deleting.flatMap(deletedBy)).size;
      return count >= safeguard.threshold ? deleting.map((s) => s.id) : undefined;
    }
    case "removed_duration_ratio": {
      const total = snapshot.sequence.durationFrames;
      if (total <= 0) return undefined;
      const contributing = mutating.filter((s) =>
        s.commands.some((c) => removedFrames(c, s.before ?? snapshot) > 0),
      );
      const removed = contributing.reduce(
        (sum, s) => sum + s.commands.reduce((n, c) => n + removedFrames(c, s.before ?? snapshot), 0),
        0,
      );
      return removed / total > safeguard.threshold ? contributing.map((s) => s.id) : undefined;
    }
    case "affected_clip_count": {
      const clips = new Set(
        mutating.flatMap((s) =>
          s.commands.flatMap((c) => {
            const over = overwriteEffects(c, s.before ?? snapshot);
            return [...targetedClips(c), ...over.deleted, ...over.modified];
          }),
        ),
      );
      return clips.size >= safeguard.threshold ? mutating.map((s) => s.id) : undefined;
    }
    case "locked_track": {
      const hits = mutating.filter((s) =>
        s.commands.some((c) => {
          const at = s.before ?? snapshot;
          return targetedTracks(c, at).some((t) => findTrack(at, t)?.locked);
        }),
      );
      return hits.length > 0 ? hits.map((s) => s.id) : undefined;
    }
    case "untrusted_origin": {
      const hits = steps.filter((s) => s.origin === "content" && s.actionClass !== "read");
      return hits.length > 0 ? hits.map((s) => s.id) : undefined;
    }
    case "cost_over": {
      const hits = steps.filter((s) => (s.estimatedCostUsd ?? 0) > safeguard.thresholdUsd);
      return hits.length > 0 ? hits.map((s) => s.id) : undefined;
    }
  }
}

/** Reversible edits that remove material are destructive; other classes stay as they are. */
function stricterClass(actionClass: ActionClass): ActionClass {
  return actionClass === "reversible_edit" ? "destructive_edit" : actionClass;
}

export function decide(input: DecideInput): PlanDecision {
  const { mode, policy, steps } = input;
  const decisions = new Map<string, StepDecision>(
    steps.map((s) => {
      // A placement that overwrites material removes it: judged as a destructive edit.
      const removes = s.commands.some(
        (c) => overwriteEffects(c, s.before ?? input.snapshot).removedFrames > 0,
      );
      const actionClass = removes ? stricterClass(s.actionClass) : s.actionClass;
      const base = stricter(policy.modes[mode][s.actionClass], policy.modes[mode][actionClass]);
      return [s.id, { stepId: s.id, base, decision: base, safeguards: [] }];
    }),
  );

  const triggered: TriggeredSafeguard[] = [];
  for (const safeguard of policy.safeguards) {
    const stepIds = evaluate(safeguard, input);
    if (!stepIds || stepIds.length === 0) continue;
    triggered.push({ id: safeguard.id, decision: safeguard.decision, reason: safeguard.reason, stepIds });
    for (const id of stepIds) {
      const d = decisions.get(id)!;
      d.decision = stricter(d.decision, safeguard.decision);
      d.safeguards.push(safeguard.id);
    }
  }

  const limits: string[] = [];
  if (mode === "autopilot" && steps.length > policy.autopilot.maxStepsPerPlan) {
    limits.push(
      `Plan has ${steps.length} steps; autopilot runs at most ${policy.autopilot.maxStepsPerPlan} without asking.`,
    );
  }
  const cost = steps.reduce((sum, s) => sum + (s.estimatedCostUsd ?? 0), 0);
  if (mode === "autopilot" && cost > policy.autopilot.maxSpendUsdPerPlan) {
    limits.push(
      `Estimated cost $${cost.toFixed(2)} is above the autopilot limit of $${policy.autopilot.maxSpendUsdPerPlan}.`,
    );
  }
  const spent = input.sessionSpentUsd ?? 0;
  if (mode === "autopilot" && cost > 0 && spent + cost > policy.autopilot.maxSpendUsdPerSession) {
    limits.push(
      `This would bring media spend in this session to $${(spent + cost).toFixed(2)}, above the autopilot limit of $${policy.autopilot.maxSpendUsdPerSession}.`,
    );
  }

  let decision: Decision = "allow";
  for (const d of decisions.values()) decision = stricter(decision, d.decision);
  if (limits.length > 0) decision = stricter(decision, "approve");

  return { decision, steps: [...decisions.values()], triggered, limits };
}

/** Permission view of a validated plan, using the preview commands. */
export function permissionSteps(
  steps: ReadonlyArray<{
    id: string;
    tool: { actionClass: ActionClass };
    origin: "user" | "content";
    previewCommands: readonly EditorCommand[];
    estimatedCostUsd?: number;
    previewBefore?: ProjectSnapshot;
  }>,
): PermissionStep[] {
  return steps.map((s) => ({
    ...(s.estimatedCostUsd !== undefined ? { estimatedCostUsd: s.estimatedCostUsd } : {}),
    ...(s.previewBefore ? { before: s.previewBefore } : {}),
    id: s.id,
    actionClass: s.tool.actionClass,
    origin: s.origin,
    commands: s.previewCommands,
  }));
}
