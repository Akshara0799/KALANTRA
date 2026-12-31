/**
 * The JSON the Kalantra engine returns, as read from `crates/engine` on main:
 * - `project.inspect`  -> `inspect_project` (crates/engine/src/commands.rs)
 * - `sequence.inspect` -> `inspect_sequence` (same file)
 * - `history.list`     -> the undo and redo labels (same file)
 * Fields marked E1/E2/E3 come from the engine changes for agents (transactions,
 * change events, media details); an older engine leaves them out.
 * Only the fields the adapter uses are typed. Ids are the engine's u64 values.
 */

/** E3: a media item's streams and status (`media_json` in commands.rs). */
export interface KMediaInfo {
  /** `MediaKind`: Movie, AudioOnly, Still, ImageSequence, Synthetic. */
  kind: string;
  video: { width: number; height: number; frameRate: { num: number; den: number } } | null;
  audio: { sampleRate: number; channels: number } | null;
  /** `media.status`: online, offline, missing, unreadable, generated. */
  status: string | null;
}

export interface KBinItem {
  item: number;
  name: string | null;
  /** `Item::type_label()`: Movie, Audio, Still Image, Image Sequence, Synthetic, Sequence, Graphic, ... */
  type: string | null;
  /** Media duration in ticks. */
  duration: number | null;
  label?: string | null;
  /** E3; null for items that are not media (sequences, graphics). */
  media?: KMediaInfo | null;
}

export interface KBin {
  id: number;
  name: string;
  children: Array<KBin | KBinItem>;
}

export interface KProjectInspect {
  name: string;
  path: string | null;
  dirty: boolean;
  revision: number;
  root: KBin;
  activeSequence: number | null;
  sourceItem?: number | null;
  /** E2: changes when another project replaces the open one. */
  documentEpoch?: number;
  /** E1: the open transaction's label. */
  transaction?: string | null;
  /** E3: items selected in the Project panel. */
  projectSelection?: number[];
}

export interface KEffect {
  effect: string;
  enabled: boolean;
}

export interface KClip {
  clip: number;
  item: number;
  name: string;
  start: number;
  duration: number;
  startFrame: number;
  durationFrames: number;
  sourceIn: number;
  speed: number;
  reverse?: boolean;
  end?: number;
  endFrame?: number;
  gainDb: number;
  enabled: boolean;
  /** Clips sharing a link value are partners (picture and its sound). */
  link: number | null;
  effects: KEffect[];
}

export interface KTransition {
  id: number;
  effect: string;
  start: number;
  duration: number;
  from: number | null;
  to: number | null;
}

export interface KTrack {
  id: number;
  name: string;
  locked: boolean;
  syncLock?: boolean;
  enabled: boolean;
  muted: boolean;
  solo?: boolean;
  items: KClip[];
  transitions: KTransition[];
}

export interface KSequenceInspect {
  id: number;
  name: string | null;
  settings: {
    width: number;
    height: number;
    frame_rate: { num: number; den: number };
    sample_rate: number;
  };
  duration: number;
  durationFrames: number;
  playhead: number | null;
  in: number | null;
  out: number | null;
  video: KTrack[];
  audio: KTrack[];
  selection: number[];
}

export interface KHistoryList {
  undo: string[];
  redo: string[];
  /** E1: present (a label or null) when the engine has history.begin. */
  transaction?: string | null;
}

/** The engine keeps at most this many undo steps (`History::limit`). */
export const ENGINE_HISTORY_LIMIT = 200;

export function isBin(entry: KBin | KBinItem): entry is KBin {
  return "children" in entry;
}

export function binItems(bin: KBin): KBinItem[] {
  return bin.children.flatMap((c) => (isBin(c) ? binItems(c) : [c]));
}
