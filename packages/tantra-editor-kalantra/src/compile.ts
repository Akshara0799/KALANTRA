/**
 * Tantra EditorCommand -> Kalantra engine calls.
 *
 * Each command is compiled against the snapshot taken just before it:
 * 1. pre-checks give Tantra's typed errors (CLIP_NOT_FOUND, TRACK_LOCKED,
 *    OVERLAP_CONFLICT, INVALID_TIME_RANGE, ...) without calling the engine,
 *    and emulate `onOverlap: "reject"`, which the engine does not have;
 * 2. `run` sends the engine commands, in sequence frames turned into ticks;
 * 3. `verify` checks the snapshot after the command. The engine clamps some
 *    edits instead of failing (a trim past the end of the media, a transition
 *    longer than the clips allow): a result that is not what was asked is a
 *    failure, and the adapter undoes it, so a command is all or nothing.
 *
 * Linked clips: trims and moves pass `linked: false`, so only the named clip
 * changes (Tantra's model has no links). The engine has no such switch for
 * split, delete and enable: those also change the clip's linked partners, and
 * the adapter reports them in `changes`.
 */
import {
  findAsset,
  rationalTimeToFrames,
  tantraError,
  type Clip,
  type EditorCommand,
  type ErrorCode,
  type ProjectSnapshot,
  type TantraError,
  type Track,
  type TransitionType,
} from "@kalantra/tantra-contracts";
import type { KClip, KSequenceInspect } from "./engine-json";
import { engineId, linkedPartners } from "./snapshot";
import { framesToSeconds, framesToTicks, percentToDb } from "./time";

export type EngineCall = (command: string, params: Record<string, unknown>) => Promise<unknown>;

/**
 * Engine commands Tantra never runs through `engine.run`, whatever a tool allows: they would
 * break its transaction (history), replace or close the project under it, change who may drive
 * the editor, or quit. Prefixes end with a dot.
 */
export const ENGINE_RUN_DENIED: readonly RegExp[] = [
  /^history\./,
  /^edit\.(undo|redo)$/,
  /^app\./,
  /^file\.(open|openDemoProject|newProject|close|closeProject|revert|quit|recent)/,
  /^(prefs|settings)\./,
  /^(control|automation|agent|command)\./,
  /^shortcuts\./,
  /^kalantra\.studio\./,
  /^(perf|events)\./,
  // Kalantra Studio actions of the app: only through their own studio tools (StudioCall "APP").
  /^studio\./,
];

export function engineRunDenied(command: string): boolean {
  return ENGINE_RUN_DENIED.some((d) => d.test(command));
}

export interface CompiledCommand {
  run(call: EngineCall): Promise<void>;
  /** Undefined when the result is what the command asked for. */
  verify(after: ProjectSnapshot): TantraError | undefined;
}

export class PrecheckFailure extends Error {
  readonly error: TantraError;
  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(`${code}: ${message}`);
    this.name = "PrecheckFailure";
    this.error = tantraError(code, message, details);
  }
}

function fail(code: ErrorCode, message: string, details?: Record<string, unknown>): never {
  throw new PrecheckFailure(code, message, details);
}

const end = (c: Clip) => c.startFrame + c.durationFrames;

function locate(s: ProjectSnapshot, clipId: string): { track: Track; clip: Clip } {
  for (const track of s.sequence.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return { track, clip };
  }
  return fail("CLIP_NOT_FOUND", `Clip ${clipId} does not exist.`, { clipId });
}

function getTrack(s: ProjectSnapshot, trackId: string): Track {
  return (
    s.sequence.tracks.find((t) => t.id === trackId) ??
    fail("TRACK_NOT_FOUND", `Track ${trackId} does not exist.`, { trackId })
  );
}

function assertUnlocked(track: Track): void {
  if (track.locked) fail("TRACK_LOCKED", `Track ${track.name} is locked.`, { trackId: track.id });
}

function assertCompatible(s: ProjectSnapshot, clip: Pick<Clip, "kind" | "assetId">, track: Track): void {
  if (clip.kind === "title") {
    if (track.kind !== "video") fail("INVALID_ARGUMENT", "Titles go on a video track.");
    return;
  }
  const asset = clip.assetId ? findAsset(s, clip.assetId) : undefined;
  const mediaType = asset?.mediaType;
  // A video file's sound goes on an audio track, as in any editor (its picture on a video track).
  const ok =
    (track.kind === "audio" &&
      (mediaType === "audio" || (mediaType === "video" && asset?.audio !== undefined))) ||
    (track.kind === "video" && (mediaType === "video" || mediaType === "image"));
  if (!ok)
    fail(
      "INVALID_ARGUMENT",
      `A ${mediaType ?? "media"} clip cannot go on ${track.kind} track ${track.name}.`,
      { trackId: track.id },
    );
}

function assertNoOverlap(track: Track, start: number, endFrame: number, excludeId?: string): void {
  const hit = track.clips.filter((c) => c.id !== excludeId && c.startFrame < endFrame && start < end(c));
  if (hit.length > 0) {
    fail("OVERLAP_CONFLICT", `Overlaps ${hit.map((c) => c.label ?? c.id).join(", ")} on ${track.name}.`, {
      trackId: track.id,
      clipIds: hit.map((c) => c.id),
    });
  }
}

function rawClip(raw: KSequenceInspect, clipId: string): KClip | undefined {
  const n = engineId(clipId);
  for (const t of [...raw.video, ...raw.audio]) {
    const c = t.items.find((i) => i.clip === n);
    if (c) return c;
  }
  return undefined;
}

const num = (value: string) => engineId(value) ?? fail("INVALID_ARGUMENT", `${value} is not a Kalantra id.`);

const mismatch = (message: string, details?: Record<string, unknown>) =>
  tantraError("INVALID_TIME_RANGE", `The editor did not make the exact edit: ${message}`, details);

function created(before: ProjectSnapshot, after: ProjectSnapshot, trackId: string): Clip[] {
  const had = new Set(before.sequence.tracks.flatMap((t) => t.clips.map((c) => c.id)));
  return after.sequence.tracks.find((t) => t.id === trackId)?.clips.filter((c) => !had.has(c.id)) ?? [];
}

function findIn(after: ProjectSnapshot, clipId: string): { track: Track; clip: Clip } | undefined {
  for (const track of after.sequence.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return { track, clip };
  }
  return undefined;
}

/** What a snapshot shows for a transition the adapter applied (see snapshot.ts). */
function readBack(
  type: TransitionType,
  audio: boolean,
  twoSided: boolean,
  side: "in" | "out",
): TransitionType {
  const effect = engineTransition(type, audio);
  if (twoSided) return !audio && effect === "dip_to_black" ? "dip_to_black" : "cross_dissolve";
  if (audio || effect === "dip_to_black") return side === "in" ? "fade_in" : "fade_out";
  return "cross_dissolve";
}

function engineTransition(type: TransitionType, audio: boolean): string {
  if (audio) return "constant_power";
  return type === "cross_dissolve" ? "cross_dissolve" : "dip_to_black";
}

export function compileCommand(
  command: EditorCommand,
  before: ProjectSnapshot,
  raw: KSequenceInspect,
  /** The engine item behind an asset id (generated assets keep their job's id). */
  assetItem: (assetId: string) => number | undefined = engineId,
): CompiledCommand {
  const rate = before.sequence.rate;
  const ticks = (frames: number) => framesToTicks(frames, rate);

  switch (command.type) {
    case "engine.run": {
      if (engineRunDenied(command.command)) {
        fail("UNSUPPORTED_OPERATION", `Tantra does not run ${command.command}.`, {
          command: command.command,
        });
      }
      return {
        async run(call) {
          await call(command.command, command.params);
        },
        // The engine reports success or failure; what it changed is read back by the adapter
        // (clip changes) and judged by the tool (its own checks).
        verify: () => undefined,
      };
    }
    case "clip.trim": {
      const { track, clip } = locate(before, command.clipId);
      assertUnlocked(track);
      const { trimStartFrames: head, trimEndFrames: tail, ripple } = command;
      const removed = head + tail;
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
      const mode = ripple ? "ripple" : "regular";
      return {
        async run(call) {
          const target = num(clip.id);
          if (head > 0)
            await call("timeline.trim", { clip: target, edge: "in", mode, deltaFrames: head, linked: false });
          if (tail > 0)
            await call("timeline.trim", {
              clip: target,
              edge: "out",
              mode,
              deltaFrames: -tail,
              linked: false,
            });
        },
        verify(after) {
          const now = findIn(after, clip.id)?.clip;
          if (!now) return mismatch(`clip ${clip.id} is gone after the trim.`);
          const wantStart = ripple ? clip.startFrame : clip.startFrame + head;
          if (now.durationFrames !== clip.durationFrames - removed || now.startFrame !== wantStart) {
            return mismatch(
              `asked to remove ${removed} frames, the clip is now ${now.durationFrames} frames at frame ${now.startFrame} (not enough media or a neighbouring clip).`,
              { clipId: clip.id },
            );
          }
          return undefined;
        },
      };
    }

    case "clip.split": {
      const { track, clip } = locate(before, command.clipId);
      assertUnlocked(track);
      if (command.atFrame <= clip.startFrame || command.atFrame >= end(clip)) {
        fail("INVALID_TIME_RANGE", `Frame ${command.atFrame} is not inside clip ${clip.id}.`, {
          clipId: clip.id,
          startFrame: clip.startFrame,
          endFrame: end(clip),
        });
      }
      return {
        async run(call) {
          await call("timeline.razor", { time: ticks(command.atFrame), clip: num(clip.id) });
        },
        verify(after) {
          const left = findIn(after, clip.id)?.clip;
          const right = created(before, after, track.id).find((c) => c.startFrame === command.atFrame);
          if (
            !left ||
            left.durationFrames !== command.atFrame - clip.startFrame ||
            !right ||
            end(right) !== end(clip)
          ) {
            return mismatch(`clip ${clip.id} was not split at frame ${command.atFrame}.`, {
              clipId: clip.id,
            });
          }
          return undefined;
        },
      };
    }

    case "clip.move": {
      const { track: source, clip } = locate(before, command.clipId);
      assertUnlocked(source);
      const target = command.toTrackId ? getTrack(before, command.toTrackId) : source;
      assertUnlocked(target);
      assertCompatible(before, clip, target);
      if (command.onOverlap === "reject") {
        assertNoOverlap(target, command.toStartFrame, command.toStartFrame + clip.durationFrames, clip.id);
      }
      return {
        async run(call) {
          await call("timeline.move", {
            moves: [{ clip: num(clip.id), track: num(target.id), time: ticks(command.toStartFrame) }],
            insert: command.onOverlap === "insert",
            linked: false,
          });
        },
        verify(after) {
          const now = findIn(after, clip.id);
          if (!now || now.track.id !== target.id || now.clip.startFrame !== command.toStartFrame) {
            return mismatch(`clip ${clip.id} is not at frame ${command.toStartFrame} on ${target.name}.`, {
              clipId: clip.id,
            });
          }
          return undefined;
        },
      };
    }

    case "clip.delete": {
      const ids = [...new Set(command.clipIds)];
      for (const clipId of ids) assertUnlocked(locate(before, clipId).track);
      return {
        async run(call) {
          await call("timeline.delete", { clips: ids.map(num), ripple: command.ripple });
        },
        verify(after) {
          const left = ids.filter((c) => findIn(after, c));
          return left.length ? mismatch(`clips ${left.join(", ")} are still there.`) : undefined;
        },
      };
    }

    case "clip.set_volume": {
      const { track, clip } = locate(before, command.clipId);
      assertUnlocked(track);
      if (clip.kind === "title")
        fail("PRECONDITION_FAILED", `${clip.label ?? clip.id} is a title and has no sound.`);
      const self = rawClip(raw, clip.id);
      if (!self) fail("CLIP_NOT_FOUND", `Clip ${clip.id} does not exist.`, { clipId: clip.id });
      // A picture clip's sound is its linked clip on an audio track.
      const sounds =
        track.kind === "audio"
          ? [self]
          : linkedPartners(raw, self)
              .filter((p) => p.audio)
              .map((p) => {
                if (p.track.locked)
                  fail("TRACK_LOCKED", `Track ${p.track.name} with this clip's sound is locked.`, {
                    trackId: String(p.track.id),
                  });
                return p.clip;
              });
      if (sounds.length === 0)
        fail("PRECONDITION_FAILED", `${clip.label ?? clip.id} has no sound.`, { clipId: clip.id });
      const wantMute = command.muted;
      if (wantMute !== undefined && wantMute !== clip.muted && sounds.some((s) => s.link !== null)) {
        // `clip.enable` flips the clip and every linked partner, so the picture would go too.
        fail(
          "UNSUPPORTED_OPERATION",
          "Muting a clip that is linked to a picture is not supported yet; set its volume to 0 instead.",
          {
            clipId: clip.id,
          },
        );
      }
      return {
        async run(call) {
          await call("clip.audioGain", {
            clips: sounds.map((s) => s.clip),
            mode: "set",
            db: percentToDb(command.volumePercent),
          });
          if (wantMute !== undefined && wantMute !== clip.muted)
            await call("clip.enable", { clips: sounds.map((s) => s.clip) });
        },
        verify(after) {
          const now = findIn(after, clip.id)?.clip;
          if (!now) return mismatch(`clip ${clip.id} is gone.`);
          if (Math.abs(now.volumePercent - command.volumePercent) > 0.01) {
            return mismatch(`volume is ${now.volumePercent}%, not ${command.volumePercent}%.`, {
              clipId: clip.id,
            });
          }
          if (wantMute !== undefined && now.muted !== wantMute)
            return mismatch(`the clip is ${now.muted ? "" : "not "}muted.`);
          return undefined;
        },
      };
    }

    case "clip.insert": {
      const asset =
        findAsset(before, command.assetId) ??
        fail("ASSET_NOT_FOUND", `Asset ${command.assetId} does not exist.`, { assetId: command.assetId });
      if (asset.status !== "online")
        fail("ASSET_OFFLINE", `Asset ${asset.name} is ${asset.status}.`, { assetId: asset.id });
      const track = getTrack(before, command.trackId);
      assertUnlocked(track);
      assertCompatible(before, { kind: "media", assetId: asset.id }, track);
      let duration = command.durationFrames;
      if (asset.duration) {
        const available = rationalTimeToFrames(asset.duration, rate, "floor") - command.sourceInFrame;
        if (available <= 0) fail("INVALID_TIME_RANGE", "Source in-point is beyond the end of the asset.");
        duration ??= available;
        if (duration > available)
          fail("INVALID_TIME_RANGE", `Asset ${asset.name} has only ${available} frames available.`, {
            availableFrames: available,
          });
      } else if (duration === undefined) {
        fail("INVALID_ARGUMENT", "A duration is required when placing a still image.");
      }
      const frames = duration!;
      if (command.onOverlap === "reject")
        assertNoOverlap(track, command.startFrame, command.startFrame + frames);
      const video = track.kind === "video";
      return {
        async run(call) {
          await call("timeline.place", {
            item: assetItem(asset.id) ?? num(asset.id),
            track: num(track.id),
            time: ticks(command.startFrame),
            insert: command.onOverlap === "insert",
            sourceIn: ticks(command.sourceInFrame),
            duration: ticks(frames),
            video,
            audio: !video,
          });
        },
        verify(after) {
          const placed = created(before, after, track.id).find(
            (c) => c.assetId === asset.id && c.startFrame === command.startFrame,
          );
          if (!placed || placed.durationFrames !== frames) {
            return mismatch(
              `no ${frames}-frame clip of ${asset.name} at frame ${command.startFrame} on ${track.name}.`,
            );
          }
          return undefined;
        },
      };
    }

    case "transition.apply": {
      const { track, clip } = locate(before, command.clipId);
      assertUnlocked(track);
      const audio = track.kind === "audio";
      const { durationFrames, transitionType: type } = command;
      const fits = (c: Clip) => {
        if (durationFrames > c.durationFrames)
          fail("INVALID_TIME_RANGE", `Transition is longer than clip ${c.label ?? c.id}.`, { clipId: c.id });
      };
      fits(clip);
      if (audio && type === "dip_to_black") fail("INVALID_ARGUMENT", "dip_to_black is a video transition.");
      const prev = track.clips.find((c) => end(c) === clip.startFrame);
      const next = track.clips.find((c) => c.startFrame === end(clip));
      let target = clip;
      let edge: "in" | "out";
      let partner: Clip | undefined;
      if (command.edge === "between") {
        if (type === "fade_in" || type === "fade_out")
          fail("INVALID_ARGUMENT", "Use cross_dissolve or dip_to_black between two clips.");
        if (!command.adjacentClipId)
          fail("INVALID_ARGUMENT", "adjacentClipId is required for edge 'between'.");
        const adjacent = locate(before, command.adjacentClipId);
        if (adjacent.track.id !== track.id) fail("INVALID_ARGUMENT", "Both clips must be on the same track.");
        fits(adjacent.clip);
        if (end(clip) === adjacent.clip.startFrame) [target, partner] = [adjacent.clip, clip];
        else if (end(adjacent.clip) === clip.startFrame) partner = adjacent.clip;
        else
          fail("PRECONDITION_FAILED", "The two clips are not next to each other.", {
            clipIds: [clip.id, adjacent.clip.id],
          });
        edge = "in"; // the cut at the start of the later clip
      } else {
        if (command.edge === "in" && type === "fade_out")
          fail("INVALID_ARGUMENT", "A fade-out cannot go on the start of a clip.");
        if (command.edge === "out" && type === "fade_in")
          fail("INVALID_ARGUMENT", "A fade-in cannot go on the end of a clip.");
        edge = command.edge;
        partner = edge === "in" ? prev : next;
        if (partner && (type === "fade_in" || type === "fade_out")) {
          fail(
            "PRECONDITION_FAILED",
            `Another clip touches this ${edge === "in" ? "start" : "end"}; use a transition between the two clips.`,
            {
              clipId: clip.id,
            },
          );
        }
      }
      const twoSided = partner !== undefined;
      return {
        async run(call) {
          await call(audio ? "sequence.applyAudioTransition" : "sequence.applyVideoTransition", {
            clip: num(target.id),
            effect: engineTransition(type, audio),
            frames: durationFrames,
            edge,
            align: "center",
          });
        },
        verify(after) {
          const laterSide = findIn(after, target.id)?.clip;
          const got = edge === "in" ? laterSide?.transitionIn : laterSide?.transitionOut;
          const want = readBack(type, audio, twoSided, edge);
          if (!got || got.durationFrames !== durationFrames || got.type !== want) {
            return mismatch(
              `expected a ${durationFrames}-frame ${want}, the clip has ${got ? `a ${got.durationFrames}-frame ${got.type}` : "none"} (the clips may be too short).`,
              { clipId: target.id },
            );
          }
          return undefined;
        },
      };
    }

    case "title.add": {
      const track = getTrack(before, command.trackId);
      assertUnlocked(track);
      assertCompatible(before, { kind: "title", assetId: null }, track);
      assertNoOverlap(track, command.startFrame, command.startFrame + command.durationFrames);
      let createdId: number | undefined;
      return {
        async run(call) {
          const result = (await call("graphics.newText", {
            text: command.text,
            newClip: true,
            track: track.index,
            time: ticks(command.startFrame),
            seconds: framesToSeconds(command.durationFrames, rate),
          })) as { clip?: number } | null;
          createdId = typeof result?.clip === "number" ? result.clip : undefined;
        },
        verify(after) {
          const title = created(before, after, track.id).find(
            (c) =>
              c.kind === "title" &&
              c.startFrame === command.startFrame &&
              (createdId === undefined || c.id === String(createdId)),
          );
          if (!title || title.durationFrames !== command.durationFrames) {
            return mismatch(
              `no ${command.durationFrames}-frame title at frame ${command.startFrame} on ${track.name}.`,
            );
          }
          return undefined;
        },
      };
    }
  }
}
