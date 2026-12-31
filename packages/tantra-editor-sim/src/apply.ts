/**
 * Reference semantics of every EditorCommand (contracts/command.ts), in frames.
 *
 * `applyCommand` mutates a draft snapshot that the caller cloned beforehand. It
 * throws CommandFailure for an invalid command; the caller then discards the
 * draft, so a failed command never leaves a half-applied edit.
 *
 * Person 1's editor should behave the same way; the shared tests in
 * tantra-evals can be pointed at the real command bus to check that.
 */
import {
  findAsset,
  rationalTimeToFrames,
  tantraError,
  type Clip,
  type ClipId,
  type EditorCommand,
  type ErrorCode,
  type ProjectSnapshot,
  type TantraError,
  type Track,
} from "@kalantra/tantra-contracts";

export class CommandFailure extends Error {
  readonly error: TantraError;
  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(`${code}: ${message}`);
    this.name = "CommandFailure";
    this.error = tantraError(code, message, details);
  }
}

export interface ChangeTracker {
  created: Set<string>;
  modified: Set<string>;
  deleted: Set<string>;
}

export function newChangeTracker(): ChangeTracker {
  return { created: new Set(), modified: new Set(), deleted: new Set() };
}

export interface ApplyContext {
  newClipId(): ClipId;
}

const end = (clip: Clip) => clip.startFrame + clip.durationFrames;

function fail(code: ErrorCode, message: string, details?: Record<string, unknown>): never {
  throw new CommandFailure(code, message, details);
}

function locate(draft: ProjectSnapshot, clipId: string): { track: Track; clip: Clip; index: number } {
  for (const track of draft.sequence.tracks) {
    const index = track.clips.findIndex((c) => c.id === clipId);
    if (index >= 0) return { track, clip: track.clips[index]!, index };
  }
  return fail("CLIP_NOT_FOUND", `Clip ${clipId} does not exist.`, { clipId });
}

function getTrack(draft: ProjectSnapshot, trackId: string): Track {
  return (
    draft.sequence.tracks.find((t) => t.id === trackId) ??
    fail("TRACK_NOT_FOUND", `Track ${trackId} does not exist.`, { trackId })
  );
}

function assertUnlocked(track: Track): void {
  if (track.locked) fail("TRACK_LOCKED", `Track ${track.name} is locked.`, { trackId: track.id });
}

/** Which track kinds can hold this clip. */
function assertCompatible(draft: ProjectSnapshot, clip: Clip, track: Track): void {
  if (clip.kind === "title") {
    if (track.kind === "audio") fail("INVALID_ARGUMENT", "Titles cannot go on an audio track.");
    return;
  }
  const asset = clip.assetId ? findAsset(draft, clip.assetId) : undefined;
  const mediaType = asset?.mediaType;
  // A video file's sound goes on an audio track, as in any editor (its picture on a video track).
  const ok =
    (track.kind === "audio" &&
      (mediaType === "audio" || (mediaType === "video" && asset?.audio !== undefined))) ||
    (track.kind === "video" && (mediaType === "video" || mediaType === "image"));
  if (!ok) {
    fail(
      "INVALID_ARGUMENT",
      `A ${mediaType ?? "media"} clip cannot go on ${track.kind} track ${track.name}.`,
      {
        trackId: track.id,
      },
    );
  }
}

function sortTrack(track: Track): void {
  track.clips.sort((a, b) => a.startFrame - b.startFrame);
}

function overlapping(track: Track, startFrame: number, endFrame: number, excludeId?: string): Clip[] {
  return track.clips.filter((c) => c.id !== excludeId && c.startFrame < endFrame && startFrame < end(c));
}

/** Moves every clip starting at or after `fromFrame` by `delta` frames. */
function shiftFrom(
  track: Track,
  fromFrame: number,
  delta: number,
  changes: ChangeTracker,
  excludeId?: string,
): void {
  if (delta === 0) return;
  for (const clip of track.clips) {
    if (clip.id !== excludeId && clip.startFrame >= fromFrame) {
      clip.startFrame += delta;
      if (clip.startFrame < 0)
        fail("INVALID_TIME_RANGE", "Edit would move a clip before the start of the sequence.");
      changes.modified.add(clip.id);
    }
  }
}

/** Splits `clip` at `atFrame` (strictly inside); returns the new right-hand clip. */
function splitAt(track: Track, clip: Clip, atFrame: number, ctx: ApplyContext, changes: ChangeTracker): Clip {
  const leftDuration = atFrame - clip.startFrame;
  const right: Clip = {
    ...structuredClone(clip),
    id: ctx.newClipId(),
    startFrame: atFrame,
    durationFrames: end(clip) - atFrame,
    sourceInFrame: clip.sourceInFrame + Math.round(leftDuration * clip.speed),
  };
  delete right.transitionIn;
  clip.durationFrames = leftDuration;
  delete clip.transitionOut;
  track.clips.push(right);
  sortTrack(track);
  changes.modified.add(clip.id);
  changes.created.add(right.id);
  return right;
}

/** Removes everything in [startFrame, endFrame) on the track (overwrite edit). */
function clearRange(
  track: Track,
  startFrame: number,
  endFrame: number,
  ctx: ApplyContext,
  changes: ChangeTracker,
): void {
  for (const clip of overlapping(track, startFrame, endFrame)) {
    const clipEnd = end(clip);
    if (clip.startFrame >= startFrame && clipEnd <= endFrame) {
      track.clips.splice(track.clips.indexOf(clip), 1);
      changes.deleted.add(clip.id);
    } else if (clip.startFrame < startFrame && clipEnd > endFrame) {
      splitAt(track, clip, endFrame, ctx, changes);
      clip.durationFrames = startFrame - clip.startFrame;
      changes.modified.add(clip.id);
    } else if (clip.startFrame < startFrame) {
      clip.durationFrames = startFrame - clip.startFrame;
      changes.modified.add(clip.id);
    } else {
      const cut = endFrame - clip.startFrame;
      clip.sourceInFrame += Math.round(cut * clip.speed);
      clip.durationFrames -= cut;
      clip.startFrame = endFrame;
      changes.modified.add(clip.id);
    }
  }
}

type OverlapMode = "reject" | "overwrite" | "insert";

/** Places a clip on a track according to the overlap mode. */
function place(track: Track, clip: Clip, mode: OverlapMode, ctx: ApplyContext, changes: ChangeTracker): void {
  const startFrame = clip.startFrame;
  const endFrame = end(clip);
  if (mode === "reject") {
    const hit = overlapping(track, startFrame, endFrame, clip.id);
    if (hit.length > 0) {
      fail("OVERLAP_CONFLICT", `Overlaps ${hit.map((c) => c.label ?? c.id).join(", ")} on ${track.name}.`, {
        trackId: track.id,
        clipIds: hit.map((c) => c.id),
      });
    }
  } else if (mode === "overwrite") {
    clearRange(track, startFrame, endFrame, ctx, changes);
  } else {
    const spanning = track.clips.find((c) => c.startFrame < startFrame && end(c) > startFrame);
    if (spanning) splitAt(track, spanning, startFrame, ctx, changes);
    shiftFrom(track, startFrame, clip.durationFrames, changes);
  }
  track.clips.push(clip);
  sortTrack(track);
}

function recomputeDuration(draft: ProjectSnapshot): void {
  draft.sequence.durationFrames = Math.max(0, ...draft.sequence.tracks.flatMap((t) => t.clips.map(end)));
}

export function applyCommand(
  draft: ProjectSnapshot,
  command: EditorCommand,
  ctx: ApplyContext,
  changes: ChangeTracker,
): void {
  switch (command.type) {
    case "engine.run":
      // The real editor's command bus only: a dry run that guessed would show the wrong project.
      fail("UNSUPPORTED_OPERATION", `The simulator cannot run the engine command ${command.command}.`);
    case "clip.trim": {
      const { track, clip } = locate(draft, command.clipId);
      assertUnlocked(track);
      const removed = command.trimStartFrames + command.trimEndFrames;
      if (removed >= clip.durationFrames) {
        fail(
          "INVALID_TIME_RANGE",
          `Cannot remove ${removed} frames from a ${clip.durationFrames}-frame clip.`,
          {
            clipId: clip.id,
            durationFrames: clip.durationFrames,
          },
        );
      }
      const originalEnd = end(clip);
      clip.sourceInFrame += Math.round(command.trimStartFrames * clip.speed);
      clip.durationFrames -= removed;
      if (command.ripple) {
        shiftFrom(track, originalEnd, -removed, changes, clip.id);
      } else {
        clip.startFrame += command.trimStartFrames;
      }
      for (const key of ["transitionIn", "transitionOut"] as const) {
        const t = clip[key];
        if (t && t.durationFrames > clip.durationFrames) t.durationFrames = clip.durationFrames;
      }
      changes.modified.add(clip.id);
      break;
    }

    case "clip.split": {
      const { track, clip } = locate(draft, command.clipId);
      assertUnlocked(track);
      if (command.atFrame <= clip.startFrame || command.atFrame >= end(clip)) {
        fail("INVALID_TIME_RANGE", `Frame ${command.atFrame} is not inside clip ${clip.id}.`, {
          clipId: clip.id,
          startFrame: clip.startFrame,
          endFrame: end(clip),
        });
      }
      splitAt(track, clip, command.atFrame, ctx, changes);
      break;
    }

    case "clip.move": {
      const { track: source, clip, index } = locate(draft, command.clipId);
      assertUnlocked(source);
      const target = command.toTrackId ? getTrack(draft, command.toTrackId) : source;
      assertUnlocked(target);
      assertCompatible(draft, clip, target);
      source.clips.splice(index, 1);
      clip.startFrame = command.toStartFrame;
      place(target, clip, command.onOverlap, ctx, changes);
      changes.modified.add(clip.id);
      break;
    }

    case "clip.delete": {
      const removedByTrack = new Map<Track, Clip[]>();
      for (const clipId of new Set(command.clipIds)) {
        const { track, clip, index } = locate(draft, clipId);
        assertUnlocked(track);
        track.clips.splice(index, 1);
        changes.deleted.add(clip.id);
        removedByTrack.set(track, [...(removedByTrack.get(track) ?? []), clip]);
      }
      if (command.ripple) {
        for (const [track, removed] of removedByTrack) {
          // Close gaps from the right so earlier shifts don't move later ranges.
          for (const clip of removed.sort((a, b) => b.startFrame - a.startFrame)) {
            shiftFrom(track, end(clip), -clip.durationFrames, changes);
          }
        }
      }
      draft.selection.clipIds = draft.selection.clipIds.filter((id) => !changes.deleted.has(id));
      break;
    }

    case "clip.set_volume": {
      const { track, clip } = locate(draft, command.clipId);
      assertUnlocked(track);
      clip.volumePercent = command.volumePercent;
      if (command.muted !== undefined) clip.muted = command.muted;
      changes.modified.add(clip.id);
      break;
    }

    case "clip.insert": {
      const asset =
        findAsset(draft, command.assetId) ??
        fail("ASSET_NOT_FOUND", `Asset ${command.assetId} does not exist.`, { assetId: command.assetId });
      if (asset.status !== "online") {
        fail("ASSET_OFFLINE", `Asset ${asset.name} is ${asset.status}.`, { assetId: asset.id });
      }
      const track = getTrack(draft, command.trackId);
      assertUnlocked(track);
      let durationFrames = command.durationFrames;
      if (asset.duration) {
        const available =
          rationalTimeToFrames(asset.duration, draft.sequence.rate, "floor") - command.sourceInFrame;
        if (available <= 0) fail("INVALID_TIME_RANGE", "Source in-point is beyond the end of the asset.");
        durationFrames ??= available;
        if (durationFrames > available) {
          fail("INVALID_TIME_RANGE", `Asset ${asset.name} has only ${available} frames available.`, {
            availableFrames: available,
          });
        }
      } else if (durationFrames === undefined) {
        fail("INVALID_ARGUMENT", "A duration is required when placing a still image.");
      }
      const clip: Clip = {
        id: ctx.newClipId(),
        kind: "media",
        assetId: asset.id,
        label: asset.name,
        startFrame: command.startFrame,
        durationFrames: durationFrames!,
        sourceInFrame: command.sourceInFrame,
        speed: 1,
        volumePercent: 100,
        muted: false,
        effects: [],
      };
      assertCompatible(draft, clip, track);
      place(track, clip, command.onOverlap, ctx, changes);
      changes.created.add(clip.id);
      break;
    }

    case "transition.apply": {
      const { track, clip } = locate(draft, command.clipId);
      assertUnlocked(track);
      const transition = { type: command.transitionType, durationFrames: command.durationFrames };
      const fits = (c: Clip) => {
        if (command.durationFrames > c.durationFrames) {
          fail("INVALID_TIME_RANGE", `Transition is longer than clip ${c.label ?? c.id}.`, { clipId: c.id });
        }
      };
      fits(clip);
      if (command.edge === "between") {
        if (command.transitionType === "fade_in" || command.transitionType === "fade_out") {
          fail("INVALID_ARGUMENT", "Use cross_dissolve or dip_to_black between two clips.");
        }
        if (!command.adjacentClipId)
          fail("INVALID_ARGUMENT", "adjacentClipId is required for edge 'between'.");
        const adjacent = locate(draft, command.adjacentClipId);
        if (adjacent.track.id !== track.id) fail("INVALID_ARGUMENT", "Both clips must be on the same track.");
        fits(adjacent.clip);
        const [first, second] =
          end(clip) === adjacent.clip.startFrame
            ? [clip, adjacent.clip]
            : end(adjacent.clip) === clip.startFrame
              ? [adjacent.clip, clip]
              : fail("PRECONDITION_FAILED", "The two clips are not next to each other.", {
                  clipIds: [clip.id, adjacent.clip.id],
                });
        first.transitionOut = { ...transition };
        second.transitionIn = { ...transition };
        changes.modified.add(first.id).add(second.id);
      } else {
        if (command.edge === "in" && command.transitionType === "fade_out") {
          fail("INVALID_ARGUMENT", "A fade-out cannot go on the start of a clip.");
        }
        if (command.edge === "out" && command.transitionType === "fade_in") {
          fail("INVALID_ARGUMENT", "A fade-in cannot go on the end of a clip.");
        }
        clip[command.edge === "in" ? "transitionIn" : "transitionOut"] = transition;
        changes.modified.add(clip.id);
      }
      break;
    }

    case "title.add": {
      const track = getTrack(draft, command.trackId);
      assertUnlocked(track);
      const clip: Clip = {
        id: ctx.newClipId(),
        kind: "title",
        assetId: null,
        label: command.text.slice(0, 40),
        startFrame: command.startFrame,
        durationFrames: command.durationFrames,
        sourceInFrame: 0,
        speed: 1,
        volumePercent: 100,
        muted: false,
        effects: [],
        text: command.text,
      };
      assertCompatible(draft, clip, track);
      place(track, clip, "reject", ctx, changes);
      changes.created.add(clip.id);
      break;
    }
  }
  recomputeDuration(draft);
}
