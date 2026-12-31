/**
 * Engine JSON (`project.inspect` + `sequence.inspect`) -> Tantra ProjectSnapshot.
 *
 * Mapping (docs/tantra/INTEGRATION.md, "Kalantra adapter"):
 * - ids: the engine's u64 ids as decimal strings ("42"); they survive save,
 *   reopen and undo. A split gives the right half a new id.
 * - clip label <- clip `name` (the engine's own `label` is a colour label).
 * - frames: `startFrame` / `durationFrames` as the engine reports them;
 *   `sourceIn` ticks -> nearest sequence frame.
 * - volume: clip gain in dB -> percent. A picture clip shows the gain of its
 *   linked sound clip; a clip with no sound shows 100.
 * - muted: a sound clip that is disabled (`enabled: false`).
 * - transitions: one engine transition spans a cut (`from` -> `to`). Two-sided:
 *   both clips get it (out on `from`, in on `to`). One-sided `dip_to_black` reads
 *   as fade_in / fade_out; any other one-sided video transition as cross_dissolve.
 *   Audio: two-sided -> cross_dissolve, one-sided -> fade_in / fade_out.
 * - assets: every bin item except graphics (titles) and the sequence itself.
 *   With engine change E3, media type, frame size, rate, channels, status and the
 *   bin selection come from `project.inspect`; without it they are defaulted.
 * - generated assets (registered by the media job service, imported as files)
 *   keep the job's asset id and metadata (origin, provenance, tags): the editor has
 *   no field for those yet.
 */
import {
  SNAPSHOT_SCHEMA_VERSION,
  type ActionRecord,
  type Asset,
  type Clip,
  type ClipId,
  type MediaType,
  type ProjectSnapshot,
  type Rational,
  type Track,
  type TransitionType,
} from "@kalantra/tantra-contracts";
import {
  binItems,
  type KBinItem,
  type KClip,
  type KProjectInspect,
  type KSequenceInspect,
  type KTrack,
} from "./engine-json";
import { dbToPercent, ticksToFrames } from "./time";

export const GRAPHIC_TYPE = "Graphic";
const SEQUENCE_TYPES = new Set(["Sequence", "Multi-Camera Source Sequence", "Merged Clip"]);

const MEDIA_TYPES: Record<string, MediaType> = {
  Movie: "video",
  Audio: "audio",
  "Still Image": "image",
  "Image Sequence": "video",
  Synthetic: "video",
  Subclip: "video",
  Sequence: "video",
  "Multi-Camera Source Sequence": "video",
  "Merged Clip": "video",
  "Adjustment Layer": "video",
};

export interface SnapshotInput {
  project: KProjectInspect;
  sequence: KSequenceInspect;
  /** The revision Tantra sees (the adapter's, not the engine's). */
  revision: number;
  projectId: string;
  tools: readonly string[];
  recentActions: readonly ActionRecord[];
  capturedAt: string;
  /** Generated assets by engine item id: shown under their own id, with their metadata. */
  generated?: ReadonlyMap<number, Asset>;
  /** Generated assets not imported yet (shown as they are). */
  pending?: readonly Asset[];
}

const KIND_TYPES: Record<string, MediaType> = {
  Movie: "video",
  AudioOnly: "audio",
  Still: "image",
  ImageSequence: "video",
};

/** E3 media details, when the engine sends them. */
function mediaDetails(item: KBinItem): Partial<Asset> {
  const m = item.media;
  if (!m) return {};
  const mediaType = KIND_TYPES[m.kind] ?? (m.video ? "video" : m.audio ? "audio" : "video");
  const status: Asset["status"] =
    m.status === "offline"
      ? "offline"
      : m.status === "missing" || m.status === "unreadable"
        ? "missing"
        : "online";
  return {
    mediaType,
    status,
    ...(m.video && m.video.width > 0 && m.video.height > 0
      ? { video: { width: m.video.width, height: m.video.height, rate: m.video.frameRate } }
      : {}),
    ...(m.audio && m.audio.sampleRate > 0 && m.audio.channels > 0
      ? { audio: { sampleRate: m.audio.sampleRate, channels: m.audio.channels } }
      : {}),
    ...(mediaType === "image" ? { duration: null } : {}),
  };
}

export const id = (n: number) => String(n);

/** The engine id behind a snapshot id, or undefined if it is not one of ours. */
export function engineId(value: string): number | undefined {
  return /^\d{1,16}$/.test(value) ? Number(value) : undefined;
}

export function rateOf(sequence: KSequenceInspect): Rational {
  const { num, den } = sequence.settings.frame_rate;
  return { num, den };
}

/** Clips linked to `clip` (same link value), on any track. */
export function linkedPartners(
  sequence: KSequenceInspect,
  clip: KClip,
): Array<{ track: KTrack; clip: KClip; audio: boolean }> {
  if (clip.link === null || clip.link === undefined) return [];
  const out: Array<{ track: KTrack; clip: KClip; audio: boolean }> = [];
  for (const [tracks, audio] of [
    [sequence.video, false],
    [sequence.audio, true],
  ] as const) {
    for (const track of tracks) {
      for (const c of track.items)
        if (c.clip !== clip.clip && c.link === clip.link) out.push({ track, clip: c, audio });
    }
  }
  return out;
}

function transitionType(
  effect: string,
  audio: boolean,
  twoSided: boolean,
  side: "in" | "out",
): TransitionType {
  if (twoSided) return !audio && effect === "dip_to_black" ? "dip_to_black" : "cross_dissolve";
  if (audio || effect === "dip_to_black") return side === "in" ? "fade_in" : "fade_out";
  return "cross_dissolve";
}

export function toSnapshot(input: SnapshotInput): ProjectSnapshot {
  const { project, sequence } = input;
  const rate = rateOf(sequence);
  const items = binItems(project.root);
  const typeOf = new Map(items.map((i) => [i.item, i.type ?? ""]));

  const used = new Set([...sequence.video, ...sequence.audio].flatMap((t) => t.items.map((c) => c.item)));
  const generated = input.generated ?? new Map<number, Asset>();
  /** The asset id Tantra knows an item by: a generated asset keeps the job's id. */
  const assetIdOf = (item: number) => (generated.get(item)?.id ?? id(item)) as Asset["id"];
  const assets: Asset[] = items
    .filter((i) => i.type !== GRAPHIC_TYPE && i.item !== sequence.id)
    // Other sequences are not footage: listed only when already used on the timeline (nested).
    .filter((i) => !SEQUENCE_TYPES.has(i.type ?? "") || used.has(i.item))
    .map((i) => {
      const mediaType = MEDIA_TYPES[i.type ?? ""] ?? "video";
      const still = mediaType === "image";
      const base: Asset = {
        id: id(i.item) as Asset["id"],
        name: i.name ?? `Item ${i.item}`,
        mediaType,
        origin: "imported",
        status: "online",
        derivedFromAssetId: null,
        duration:
          still || i.duration === null || i.duration === undefined
            ? null
            : { value: Math.max(0, ticksToFrames(i.duration, rate)), rate },
        tags: [],
        ...mediaDetails(i),
      };
      const gen = generated.get(i.item);
      // The job's metadata; the editor's facts about the file (status, length as imported).
      return gen ? { ...gen, status: base.status, duration: gen.duration ?? base.duration } : base;
    });
  for (const p of input.pending ?? []) if (!assets.some((a) => a.id === p.id)) assets.push(p);

  const toClip = (track: KTrack, audio: boolean, c: KClip): Clip => {
    const title = typeOf.get(c.item) === GRAPHIC_TYPE;
    const partnerSound = audio ? undefined : linkedPartners(sequence, c).find((p) => p.audio)?.clip;
    const sound = audio ? c : partnerSound;
    const clip: Clip = {
      id: id(c.clip) as ClipId,
      kind: title ? "title" : "media",
      assetId: title ? null : assetIdOf(c.item),
      label: c.name,
      startFrame: Math.max(0, c.startFrame),
      durationFrames: Math.max(1, c.durationFrames),
      sourceInFrame: Math.max(0, ticksToFrames(c.sourceIn, rate, "nearest")),
      speed: c.speed > 0 ? c.speed : 1,
      volumePercent: sound ? dbToPercent(sound.gainDb) : 100,
      muted: sound ? !sound.enabled : false,
      effects: c.effects.map((e, i) => ({
        id: `${c.clip}:${i}`,
        type: e.effect,
        enabled: e.enabled,
        params: {},
      })),
    };
    if (title) clip.text = c.name;
    for (const t of track.transitions) {
      const twoSided = t.from !== null && t.to !== null;
      const durationFrames = Math.max(1, ticksToFrames(t.duration, rate, "nearest"));
      if (t.to === c.clip)
        clip.transitionIn = { type: transitionType(t.effect, audio, twoSided, "in"), durationFrames };
      if (t.from === c.clip)
        clip.transitionOut = { type: transitionType(t.effect, audio, twoSided, "out"), durationFrames };
    }
    return clip;
  };

  const tracks: Track[] = [
    ...sequence.video.map((t, index) => ({ t, index, audio: false })),
    ...sequence.audio.map((t, index) => ({ t, index, audio: true })),
  ].map(({ t, index, audio }) => ({
    id: id(t.id) as Track["id"],
    name: t.name,
    kind: audio ? "audio" : "video",
    index,
    locked: t.locked,
    muted: t.muted,
    hidden: !t.enabled,
    clips: [...t.items].sort((a, b) => a.start - b.start).map((c) => toClip(t, audio, c)),
  }));

  const durationFrames = Math.max(
    0,
    ...tracks.flatMap((t) => t.clips.map((c) => c.startFrame + c.durationFrames)),
  );
  const inOut =
    sequence.in !== null && sequence.out !== null && sequence.in !== undefined && sequence.out !== undefined
      ? {
          inFrame: Math.max(0, ticksToFrames(sequence.in, rate)),
          outFrame: Math.max(0, ticksToFrames(sequence.out, rate)),
        }
      : null;

  return {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    capturedAt: input.capturedAt,
    revision: input.revision,
    project: { id: input.projectId as ProjectSnapshot["project"]["id"], name: project.name },
    sequence: {
      id: id(sequence.id) as ProjectSnapshot["sequence"]["id"],
      name: sequence.name ?? "Sequence",
      rate,
      width: sequence.settings.width,
      height: sequence.settings.height,
      sampleRate: sequence.settings.sample_rate || 48000,
      durationFrames,
      tracks,
    },
    assets,
    selection: {
      clipIds: sequence.selection.map((c) => id(c) as ClipId),
      trackIds: [],
      assetIds: (project.projectSelection ?? [])
        .filter((i) => assets.some((a) => a.id === assetIdOf(i)))
        .map(assetIdOf),
      inOut,
    },
    playheadFrame: Math.max(0, ticksToFrames(sequence.playhead ?? 0, rate)),
    capabilities: { tools: [...input.tools] },
    recentActions: [...input.recentActions],
  };
}
