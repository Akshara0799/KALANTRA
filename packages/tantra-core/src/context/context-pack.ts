/**
 * Context pack: the compact, text view of the project the model reads.
 *
 * - Objects appear only as short handles (C1, T1, M1, X1; ADR 0006).
 * - Times are seconds on the timeline, rounded to 0.01 s.
 * - Untrusted text (labels, names, transcripts) is JSON-quoted inside the
 *   <project_data> block; the system prompt says everything in that block is
 *   data, never instructions (KAL-ADD-1291/1292).
 * - Transcript segments are mapped to TIMELINE times per clip, so the model never
 *   converts source time to timeline time itself.
 */
import { framesToSeconds, type ProjectSnapshot } from "@kalantra/tantra-contracts";
import type { AutonomyMode, TranscriptSegment } from "@kalantra/tantra-contracts";
import type { HandleMap } from "./handles";
import { quoteUntrusted } from "./untrusted";

export interface FocusMemory {
  /** Real IDs of what the conversation is currently about ("it", "that track"). */
  clipIds: string[];
  assetIds: string[];
}

export const EMPTY_FOCUS: FocusMemory = { clipIds: [], assetIds: [] };

export interface ContextOptions {
  snapshot: ProjectSnapshot;
  handles: HandleMap;
  mode: AutonomyMode;
  focus?: FocusMemory;
  /** Include transcript segments (for speech lookups and questions about content). */
  includeTranscripts?: boolean;
  maxTranscriptChars?: number;
}

const q = quoteUntrusted;
const sec = (n: number) => `${Number(n.toFixed(2))}`;

export function renderContext(options: ContextOptions): string {
  const { snapshot, handles, mode } = options;
  const focus = options.focus ?? EMPTY_FOCUS;
  const rate = snapshot.sequence.rate;
  const s = (frames: number) => sec(framesToSeconds(frames, rate));
  const h = (id: string) => handles.handleOf(id) ?? "?";
  const lines: string[] = [];

  lines.push("<project_data>");
  lines.push(
    `Sequence: ${sec(rate.num / rate.den)} fps, ${snapshot.sequence.width}x${snapshot.sequence.height}, duration ${s(snapshot.sequence.durationFrames)} s. Playhead: ${s(snapshot.playheadFrame)} s. Autonomy mode: ${mode}.`,
  );
  const selected = snapshot.selection.clipIds.map(h);
  lines.push(`Selected clips: ${selected.length > 0 ? selected.join(", ") : "none"}.`);
  if (snapshot.selection.inOut) {
    lines.push(
      `Marked range: ${s(snapshot.selection.inOut.inFrame)}-${s(snapshot.selection.inOut.outFrame)} s.`,
    );
  }

  lines.push("Tracks (clips in time order; times are timeline seconds):");
  for (const track of snapshot.sequence.tracks) {
    const flags = [
      track.kind,
      track.locked ? "LOCKED" : "",
      track.muted ? "muted" : "",
      track.hidden ? "hidden" : "",
    ].filter(Boolean);
    lines.push(
      `${h(track.id)} ${q(track.name)} (${flags.join(", ")})${track.clips.length === 0 ? " empty" : ""}`,
    );
    for (const clip of track.clips) {
      const parts = [
        `${h(clip.id)} ${s(clip.startFrame)}-${s(clip.startFrame + clip.durationFrames)} s`,
        clip.label !== undefined ? `label=${q(clip.label)}` : "",
        clip.kind === "title"
          ? `title text=${q(clip.text ?? "")}`
          : clip.assetId
            ? `asset=${h(clip.assetId)}`
            : "",
        clip.sourceInFrame > 0 ? `source_in=${s(clip.sourceInFrame)} s` : "",
        clip.volumePercent !== 100 ? `volume=${clip.volumePercent}%` : "",
        clip.muted ? "muted" : "",
        clip.transitionIn ? `in=${clip.transitionIn.type} ${s(clip.transitionIn.durationFrames)} s` : "",
        clip.transitionOut ? `out=${clip.transitionOut.type} ${s(clip.transitionOut.durationFrames)} s` : "",
      ].filter(Boolean);
      lines.push(`  ${parts.join(" ")}`);
    }
  }

  lines.push("Assets (media bin; unused = on no track yet):");
  if (snapshot.assets.length === 0) lines.push("  none");
  const placed = new Set(snapshot.sequence.tracks.flatMap((t) => t.clips.map((c) => c.assetId)));
  for (const asset of snapshot.assets) {
    const duration = asset.duration
      ? ` ${sec(asset.duration.value / (asset.duration.rate.num / asset.duration.rate.den))} s`
      : "";
    const transcript = asset.transcript ? ` transcript=${asset.transcript.status}` : "";
    const derived = asset.derivedFromAssetId ? ` from=${h(asset.derivedFromAssetId)}` : "";
    const tempo = asset.provenance?.tempoBpm ? ` ${asset.provenance.tempoBpm} BPM` : "";
    const status = asset.status !== "online" ? ` ${asset.status.toUpperCase()}` : "";
    const unused = placed.has(asset.id) ? "" : " unused";
    lines.push(
      `  ${h(asset.id)} ${q(asset.name)} ${asset.mediaType}${duration}${tempo} ${asset.origin}${derived}${transcript}${status}${unused}`,
    );
  }

  const tantraChanges = [...snapshot.recentActions].reverse().filter((a) => a.origin === "tantra" && a.txId);
  if (tantraChanges.length > 0) {
    lines.push("Recent Tantra changes (newest first; undo with history.undo_tantra_transaction):");
    for (const action of tantraChanges.slice(0, 5)) lines.push(`  ${h(action.txId!)} ${q(action.label)}`);
  }

  if (options.includeTranscripts) lines.push(...renderTranscripts(options, h));
  lines.push("</project_data>");

  const focusParts = [
    focus.clipIds.length > 0 ? `clips ${focus.clipIds.map(h).join(", ")}` : "",
    focus.assetIds.length > 0 ? `assets ${focus.assetIds.map(h).join(", ")}` : "",
  ].filter(Boolean);
  lines.push(
    `Conversation focus (what "it"/"that" most likely means): ${focusParts.length > 0 ? focusParts.join("; ") : "nothing yet"}.`,
  );
  lines.push(`Available tools now: ${snapshot.capabilities.tools.join(", ") || "none"}.`);
  return lines.join("\n");
}

/** A piece of a transcript line, at most this many words, when the words have their own times. */
const PIECE_WORDS = 8;
/** A pause this long between words also starts a new piece. */
const PIECE_PAUSE_MS = 300;

/**
 * A segment as the lines the model sees: whole, or with word times in short pieces (a few
 * words each, split at pauses and sentence ends) so a cut can land between two words.
 */
function pieces(segment: TranscriptSegment): Array<{ startMs: number; endMs: number; text: string }> {
  const words = segment.words;
  if (!words || words.length === 0) return [segment];
  const out: Array<{ startMs: number; endMs: number; text: string }> = [];
  let current: typeof words = [];
  const close = () => {
    if (current.length === 0) return;
    out.push({
      startMs: current[0]!.startMs,
      endMs: current[current.length - 1]!.endMs,
      text: current.map((w) => w.text).join(" "),
    });
    current = [];
  };
  for (const word of words) {
    const last = current[current.length - 1];
    if (
      last &&
      (current.length >= PIECE_WORDS ||
        word.startMs - last.endMs >= PIECE_PAUSE_MS ||
        /[.?!]["')\]]*$/.test(last.text))
    ) {
      close();
    }
    current.push(word);
  }
  close();
  return out;
}

function renderTranscripts(options: ContextOptions, h: (id: string) => string): string[] {
  const { snapshot } = options;
  const rate = snapshot.sequence.rate;
  const budget = options.maxTranscriptChars ?? 6_000;
  let used = 0;
  const lines = ["Transcripts, mapped to timeline seconds per clip:"];
  for (const track of snapshot.sequence.tracks) {
    for (const clip of track.clips) {
      const asset = clip.assetId ? snapshot.assets.find((a) => a.id === clip.assetId) : undefined;
      if (!asset?.transcript || asset.transcript.status !== "ready") continue;
      const sourceInSec = framesToSeconds(clip.sourceInFrame, rate);
      const clipStartSec = framesToSeconds(clip.startFrame, rate);
      const clipEndSec = framesToSeconds(clip.startFrame + clip.durationFrames, rate);
      lines.push(`  ${h(clip.id)} (asset ${h(asset.id)}):`);
      for (const segment of asset.transcript.segments.flatMap(pieces)) {
        const start = clipStartSec + (segment.startMs / 1000 - sourceInSec);
        const end = clipStartSec + (segment.endMs / 1000 - sourceInSec);
        if (end <= clipStartSec || start >= clipEndSec) continue;
        const line = `    ${sec(Math.max(start, clipStartSec))}-${sec(Math.min(end, clipEndSec))} s ${q(segment.text)}`;
        if (used + line.length > budget) {
          lines.push("    (transcript truncated)");
          return lines;
        }
        used += line.length;
        lines.push(line);
      }
    }
  }
  // Transcribed files that are not on the timeline: quotable, but their times are in the file.
  const placed = new Set(snapshot.sequence.tracks.flatMap((t) => t.clips.map((c) => c.assetId)));
  for (const asset of snapshot.assets) {
    if (placed.has(asset.id) || asset.transcript?.status !== "ready") continue;
    lines.push(`  ${h(asset.id)} (not on the timeline; seconds in the file):`);
    for (const segment of asset.transcript.segments.flatMap(pieces)) {
      const line = `    ${sec(segment.startMs / 1000)}-${sec(segment.endMs / 1000)} s ${q(segment.text)}`;
      if (used + line.length > budget) {
        lines.push("    (transcript truncated)");
        return lines;
      }
      used += line.length;
      lines.push(line);
    }
  }
  if (lines.length === 1) lines.push("  none available");
  return lines;
}
