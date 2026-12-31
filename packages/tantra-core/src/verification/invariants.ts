/**
 * Checks that hold for every valid project, run after every executed step, and
 * a per-clip diff used to catch changes nobody reported (ENG-028).
 */
import { clipFingerprint, findAsset, type ChangeSet, type ProjectSnapshot } from "@kalantra/tantra-contracts";

export function checkInvariants(snapshot: ProjectSnapshot): string[] {
  const violations: string[] = [];
  let maxEnd = 0;
  for (const track of snapshot.sequence.tracks) {
    let previousEnd = -1;
    let previousStart = -1;
    for (const clip of track.clips) {
      const end = clip.startFrame + clip.durationFrames;
      maxEnd = Math.max(maxEnd, end);
      if (clip.durationFrames <= 0) violations.push(`${clip.id} has a non-positive duration.`);
      if (clip.startFrame < 0) violations.push(`${clip.id} starts before 0.`);
      if (clip.startFrame < previousStart) violations.push(`Clips on ${track.name} are not in time order.`);
      if (clip.startFrame < previousEnd)
        violations.push(`${clip.id} overlaps the previous clip on ${track.name}.`);
      previousEnd = Math.max(previousEnd, end);
      previousStart = clip.startFrame;
      if (clip.kind === "media") {
        const asset = clip.assetId ? findAsset(snapshot, clip.assetId) : undefined;
        if (!asset) violations.push(`${clip.id} refers to a missing asset.`);
        else if (
          track.kind === "audio"
            ? asset.mediaType !== "audio" && !(asset.mediaType === "video" && asset.audio)
            : asset.mediaType === "audio"
        ) {
          violations.push(`${clip.id} (${asset.mediaType}) is on ${track.kind} track ${track.name}.`);
        }
      } else if (clip.assetId !== null) {
        violations.push(`Title ${clip.id} should not reference an asset.`);
      }
    }
  }
  if (snapshot.sequence.durationFrames !== maxEnd) {
    violations.push(
      `Sequence duration is ${snapshot.sequence.durationFrames} frames but clips end at ${maxEnd}.`,
    );
  }
  return violations;
}

/**
 * The violations in `after` that `before` did not have: what a step broke. A project that already
 * broke a rule (made in the editor) must not make every later edit fail; an edit still may not
 * break one itself.
 */
export function newInvariantViolations(before: ProjectSnapshot, after: ProjectSnapshot): string[] {
  const existing = new Set(checkInvariants(before));
  return checkInvariants(after).filter((v) => !existing.has(v));
}

export interface ClipDiff {
  added: string[];
  removed: string[];
  modified: string[];
}

export function diffClips(before: ProjectSnapshot, after: ProjectSnapshot): ClipDiff {
  const index = (s: ProjectSnapshot) =>
    new Map(
      s.sequence.tracks.flatMap((t) => t.clips.map((c) => [c.id, `${t.id}|${clipFingerprint(c)}`] as const)),
    );
  const b = index(before);
  const a = index(after);
  return {
    added: [...a.keys()].filter((id) => !b.has(id)),
    removed: [...b.keys()].filter((id) => !a.has(id)),
    modified: [...a.keys()].filter((id) => b.has(id) && b.get(id) !== a.get(id)),
  };
}

/** Clips that changed but were not reported by the editor's change sets. */
export function unreportedChanges(diff: ClipDiff, reported: ChangeSet): string[] {
  const known = new Set<string>([
    ...reported.clipsCreated,
    ...reported.clipsModified,
    ...reported.clipsDeleted,
  ]);
  return [...diff.added, ...diff.removed, ...diff.modified].filter((id) => !known.has(id));
}
