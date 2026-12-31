/** Shared helpers for tool definitions. */
import { z } from "zod";
import {
  findClip,
  findTrack,
  framesToSeconds,
  secondsToFrames,
  type Clip,
  type Issue,
  type ProjectSnapshot,
  type Track,
  type VerificationCheck,
  type VerificationResult,
} from "@kalantra/tantra-contracts";

/** Reference field: a handle ("C3"), a step output ("@s1.right") or, after resolution, a real ID. */
export const ref = (what: string) =>
  z.string().min(1).describe(`Reference to ${what}: a handle such as C3, or @<step>.<output>.`);

export const seconds = (description: string) => z.number().min(0).max(86_400).describe(description);

export const toFrames = (snapshot: ProjectSnapshot, sec: number) =>
  secondsToFrames(sec, snapshot.sequence.rate);
export const toSeconds = (snapshot: ProjectSnapshot, frames: number) =>
  framesToSeconds(frames, snapshot.sequence.rate);

/** "12.5 s" */
export const fmt = (sec: number) => `${Number(sec.toFixed(2))} s`;
export const fmtFrames = (snapshot: ProjectSnapshot, frames: number) => fmt(toSeconds(snapshot, frames));

export const clipName = (clip: Clip) => clip.label ?? clip.id;
export const clipEnd = (clip: Clip) => clip.startFrame + clip.durationFrames;

export function blocking(code: string, message: string, askUser?: Issue["askUser"]): Issue {
  return { code, message, blocking: true, ...(askUser ? { askUser } : {}) };
}

/** Looks up a clip; returns blocking issues if missing or on a locked track. */
export function requireEditableClip(
  snapshot: ProjectSnapshot,
  clipId: string,
): { clip: Clip; track: Track; issues: [] } | { issues: Issue[] } {
  const found = findClip(snapshot, clipId);
  if (!found) return { issues: [blocking("CLIP_NOT_FOUND", `Clip ${clipId} does not exist.`)] };
  if (found.track.locked) {
    return {
      issues: [blocking("TRACK_LOCKED", `${clipName(found.clip)} is on locked track ${found.track.name}.`)],
    };
  }
  return { ...found, issues: [] };
}

export function requireEditableTrack(
  snapshot: ProjectSnapshot,
  trackId: string,
): { track: Track; issues: [] } | { issues: Issue[] } {
  const track = findTrack(snapshot, trackId);
  if (!track) return { issues: [blocking("TRACK_NOT_FOUND", `Track ${trackId} does not exist.`)] };
  if (track.locked) return { issues: [blocking("TRACK_LOCKED", `Track ${track.name} is locked.`)] };
  return { track, issues: [] };
}

export function check(
  name: string,
  passed: boolean,
  expected: unknown,
  observed: unknown,
): VerificationCheck {
  return { name, passed, expected: String(expected), observed: String(observed) };
}

export function verdict(checks: VerificationCheck[]): VerificationResult {
  return { passed: checks.every((c) => c.passed), checks };
}

/** Clip lookup that never throws, for verify functions. */
export function clipIn(snapshot: ProjectSnapshot, clipId: string): Clip | undefined {
  return findClip(snapshot, clipId)?.clip;
}

export function trackOf(snapshot: ProjectSnapshot, clipId: string): Track | undefined {
  return findClip(snapshot, clipId)?.track;
}
