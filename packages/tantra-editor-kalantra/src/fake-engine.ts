/**
 * FakeKalantraEngine: an in-memory stand-in for the Kalantra engine that speaks
 * its JSON, for testing the adapter without the wasm build.
 *
 * It follows the engine code on main (crates/engine/src/commands.rs and
 * friends) for the commands the adapter uses: ticks, u64 ids from one counter,
 * linked partners, whole-project undo copies (limit 200), one undo step and one
 * revision bump per successful edit, nothing on failure, the engine's error
 * texts, and clamping where the engine clamps (trims stop at the media and at
 * neighbours, transitions at the room around the cut, gain at +-96 dB).
 *
 * It is a model, not the engine: where the real one differs, the real one
 * wins, and the conformance run against the web build is what counts.
 */
import type { ProjectSnapshot, Rational } from "@kalantra/tantra-contracts";
import {
  ENGINE_HISTORY_LIMIT,
  type KBinItem,
  type KClip,
  type KHistoryList,
  type KProjectInspect,
  type KSequenceInspect,
  type KTrack,
  type KTransition,
} from "./engine-json";
import { GRAPHIC_TYPE } from "./snapshot";
import {
  framesToTicks,
  MAX_GAIN_DB,
  MIN_GAIN_DB,
  percentToDb,
  TICKS_PER_SECOND,
  ticksToFrames,
} from "./time";
import type { KalantraTransport } from "./transport";

interface FItem {
  id: number;
  name: string;
  type: string;
  /** Media length in ticks; null = unlimited (stills, graphics). */
  duration: number | null;
  video: boolean;
  audio: boolean;
}

interface FClip {
  id: number;
  item: number;
  name: string;
  start: number;
  duration: number;
  sourceIn: number;
  speed: number;
  gainDb: number;
  enabled: boolean;
  link: number | null;
}

interface FTrack {
  id: number;
  name: string;
  locked: boolean;
  enabled: boolean;
  muted: boolean;
  items: FClip[];
  transitions: KTransition[];
}

interface FState {
  name: string;
  items: FItem[];
  nextId: number;
  seq: {
    id: number;
    name: string;
    rate: Rational;
    width: number;
    height: number;
    sampleRate: number;
    video: FTrack[];
    audio: FTrack[];
    playhead: number;
    in: number | null;
    out: number | null;
  };
  selection: number[];
}

type Params = Record<string, unknown>;

class EngineFailure extends Error {}
const bad = (cmd: string, msg: string) => new EngineFailure(`invalid parameters for \`${cmd}\`: ${msg}`);
const editError = (msg: string) => new EngineFailure(`edit failed: ${msg}`);
const LOCKED = () => editError("track is locked");
const NO_ITEM = (id: number) => editError(`no such track item ClipId(${id})`);

const clone = <T>(v: T): T => structuredClone(v);
const endOf = (c: FClip) => c.start + c.duration;

export interface FakeEngineFailure {
  command: string;
  message: string;
  /** How many matching calls fail. Default 1. */
  times?: number;
}

export class FakeKalantraEngine implements KalantraTransport {
  private state: FState;
  private revision = 0;
  private readonly undoStack: Array<{ label: string; state: FState }> = [];
  private readonly redoStack: Array<{ label: string; state: FState }> = [];
  private readonly failures: Array<FakeEngineFailure & { remaining: number }> = [];
  /** Settings > Linked Selection. */
  linkedSelection = true;
  /**
   * Engine changes E1 (history.begin / savepoint / commit / rollback) and E2/E3
   * (documentEpoch, projectSelection, media details). Off by default: the
   * emulation path is tested too.
   */
  agentFeatures = false;
  private tx:
    | {
        label: string;
        start: { state: FState; undo: number; redo: Array<{ label: string; state: FState }> };
        savepoints: Array<{ state: FState; undo: number }>;
      }
    | undefined;
  /** Project panel selection (E3). */
  projectSelection: number[] = [];
  /** `Session::document_epoch` (E2): bump it to act as if another project was opened. */
  documentEpoch = 0;
  /** Every command the engine received, in order (for tests). */
  readonly calls: Array<{ command: string; params: Params }> = [];

  private constructor(state: FState) {
    this.state = state;
  }

  /**
   * Builds the engine state for a Tantra snapshot: tracks, clips, assets and
   * transitions get engine ids (in order); labels become clip names. Returns
   * the engine and the id it gave each snapshot id.
   */
  static fromSnapshot(snapshot: ProjectSnapshot): { engine: FakeKalantraEngine; ids: Map<string, number> } {
    const rate = snapshot.sequence.rate;
    const ids = new Map<string, number>();
    let next = 1;
    const alloc = (key?: string) => {
      const n = next++;
      if (key) ids.set(key, n);
      return n;
    };
    const seqId = alloc(snapshot.sequence.id);
    const items: FItem[] = snapshot.assets.map((a) => ({
      id: alloc(a.id),
      name: a.name,
      type: a.mediaType === "audio" ? "Audio" : a.mediaType === "image" ? "Still Image" : "Movie",
      duration: a.duration
        ? Math.round((a.duration.value * TICKS_PER_SECOND * a.duration.rate.den) / a.duration.rate.num)
        : null,
      video: a.mediaType !== "audio",
      audio: a.mediaType === "audio",
    }));
    const t = (frames: number) => framesToTicks(frames, rate);
    const makeTrack = (track: ProjectSnapshot["sequence"]["tracks"][number]): FTrack => {
      const out: FTrack = {
        id: alloc(track.id),
        name: track.name,
        locked: track.locked,
        enabled: !track.hidden,
        muted: track.muted,
        items: [],
        transitions: [],
      };
      for (const c of track.clips) {
        let item = c.assetId ? ids.get(c.assetId) : undefined;
        if (item === undefined) {
          item = alloc();
          items.push({
            id: item,
            name: c.text ?? c.label ?? "Graphic",
            type: GRAPHIC_TYPE,
            duration: null,
            video: true,
            audio: false,
          });
        }
        out.items.push({
          id: alloc(c.id),
          item,
          name: c.label ?? c.text ?? "",
          start: t(c.startFrame),
          duration: t(c.durationFrames),
          sourceIn: t(c.sourceInFrame),
          speed: c.speed,
          gainDb: percentToDb(c.volumePercent),
          enabled: !c.muted,
          link: null,
        });
      }
      for (const c of track.clips) {
        const id = ids.get(c.id)!;
        const clip = out.items.find((i) => i.id === id)!;
        if (c.transitionIn) {
          const prev = out.items.find((i) => endOf(i) === clip.start);
          if (!prev || !track.clips.some((p) => ids.get(p.id) === prev.id && p.transitionOut)) {
            const d = t(c.transitionIn.durationFrames);
            out.transitions.push({
              id: alloc(),
              effect: effectFor(c.transitionIn.type),
              start: clip.start,
              duration: d,
              from: null,
              to: id,
            });
          }
        }
        if (c.transitionOut) {
          const nextClip = out.items.find((i) => i.start === endOf(clip));
          const d = t(c.transitionOut.durationFrames);
          out.transitions.push(
            nextClip
              ? {
                  id: alloc(),
                  effect: effectFor(c.transitionOut.type),
                  start: endOf(clip) - Math.round(d / 2),
                  duration: d,
                  from: id,
                  to: nextClip.id,
                }
              : {
                  id: alloc(),
                  effect: effectFor(c.transitionOut.type),
                  start: endOf(clip) - d,
                  duration: d,
                  from: id,
                  to: null,
                },
          );
        }
      }
      return out;
    };
    const video = snapshot.sequence.tracks
      .filter((x) => x.kind === "video")
      .sort((a, b) => a.index - b.index)
      .map(makeTrack);
    const audio = snapshot.sequence.tracks
      .filter((x) => x.kind === "audio")
      .sort((a, b) => a.index - b.index)
      .map(makeTrack);
    const engine = new FakeKalantraEngine({
      name: snapshot.project.name,
      items,
      nextId: next,
      seq: {
        id: seqId,
        name: snapshot.sequence.name,
        rate,
        width: snapshot.sequence.width,
        height: snapshot.sequence.height,
        sampleRate: snapshot.sequence.sampleRate,
        video,
        audio,
        playhead: t(snapshot.playheadFrame),
        in: snapshot.selection.inOut ? t(snapshot.selection.inOut.inFrame) : null,
        out: snapshot.selection.inOut ? t(snapshot.selection.inOut.outFrame) : null,
      },
      selection: snapshot.selection.clipIds
        .map((c) => ids.get(c))
        .filter((n): n is number => n !== undefined),
    });
    return { engine, ids };
  }

  /** Links clips as picture and sound partners (test setup). */
  link(clipIds: number[]): void {
    const link = this.state.nextId++;
    for (const id of clipIds) {
      const found = this.find(id);
      if (found) found.clip.link = link;
    }
  }

  /** Makes the next matching call fail with `message`, as the engine would. */
  failNext(failure: FakeEngineFailure): void {
    this.failures.push({ ...failure, remaining: failure.times ?? 1 });
  }

  /** An edit by the user in the editor (outside Tantra), as one undo step. */
  userEdit(command: string, params: Params): Promise<unknown> {
    return this.execute(command, params);
  }

  get engineRevision(): number {
    return this.revision;
  }

  /** Imports a media file as the browser would (one undoable edit); returns the new item id. */
  importItem(name: string, mediaType: "video" | "image" | "audio", seconds: number): number {
    let id = 0;
    this.edit("Import", (s) => {
      id = s.nextId++;
      s.items.push({
        id,
        name,
        type: mediaType === "audio" ? "Audio" : mediaType === "image" ? "Still Image" : "Movie",
        duration: mediaType === "image" ? null : Math.round(seconds * TICKS_PER_SECOND),
        video: mediaType !== "audio",
        audio: mediaType === "audio",
      });
    });
    return id;
  }

  // ------------------------------------------------------------ KalantraTransport

  async execute(command: string, params: Params = {}): Promise<unknown> {
    this.calls.push({ command, params: clone(params) });
    const injected = this.failures.find((f) => f.command === command && f.remaining > 0);
    if (injected) {
      injected.remaining--;
      throw new Error(injected.message);
    }
    try {
      return this.dispatch(command, params);
    } catch (error) {
      if (error instanceof EngineFailure) throw new Error(error.message);
      throw error;
    }
  }

  // ------------------------------------------------------------ Commands

  private dispatch(command: string, p: Params): unknown {
    switch (command) {
      case "project.inspect":
        return this.inspectProject();
      case "sequence.inspect":
        return this.inspectSequence();
      case "history.list":
        return {
          undo: this.undoStack.map((h) => h.label),
          redo: this.redoStack.map((h) => h.label),
          ...(this.agentFeatures ? { transaction: this.tx?.label ?? null } : {}),
        } satisfies KHistoryList;
      case "history.begin":
      case "history.savepoint":
      case "history.commit":
      case "history.rollback":
        if (!this.agentFeatures) throw new EngineFailure(`unknown command \`${command}\``);
        return this.transaction(command, p);
      case "history.deleteRedoable": {
        const n = this.redoStack.length;
        this.redoStack.length = 0;
        return { deleted: n };
      }
      case "edit.undo": {
        if (this.tx)
          throw new EngineFailure("command `edit.undo` is not available right now: a transaction is open");
        const step = this.undoStack.pop();
        if (!step) throw new EngineFailure("command `edit.undo` is not available right now: nothing to undo");
        this.redoStack.push({ label: step.label, state: this.state });
        this.state = step.state;
        this.revision++;
        return { undone: step.label };
      }
      case "edit.redo": {
        if (this.tx)
          throw new EngineFailure("command `edit.redo` is not available right now: a transaction is open");
        const step = this.redoStack.pop();
        if (!step) throw new EngineFailure("command `edit.redo` is not available right now: nothing to redo");
        this.undoStack.push({ label: step.label, state: this.state });
        this.state = step.state;
        this.revision++;
        return { redone: step.label };
      }
      case "timeline.trim":
        return this.edit("Trim", (s) => this.trim(s, p));
      case "timeline.razor":
        return this.edit("Razor", (s) => this.razor(s, p));
      case "timeline.move":
        return this.edit("Move", (s) => this.move(s, p));
      case "timeline.delete":
        return this.edit(p.ripple === true ? "Ripple Delete" : "Clear", (s) => this.remove(s, p));
      case "timeline.place":
        return this.edit("Place", (s) => this.place(s, p));
      case "clip.audioGain":
        return this.edit("Audio Gain", (s) => this.audioGain(s, p));
      case "clip.enable":
        return this.edit("Enable", (s) => this.enable(s, p));
      case "sequence.applyVideoTransition":
        return this.edit("Apply Transition", (s) => this.transition(s, p, "video"));
      case "sequence.applyAudioTransition":
        return this.edit("Apply Transition", (s) => this.transition(s, p, "audio"));
      case "graphics.newText":
        return this.edit("New Graphic", (s) => this.newText(s, p));
      case "clip.rename":
        return this.edit("Rename", (st) => {
          const name = typeof p.name === "string" ? p.name : "";
          const item = st.items.find((i) => i.id === Number(p.item));
          if (p.item !== undefined) {
            if (!item) throw bad("clip.rename", "no such item");
            item.name = name;
            return null;
          }
          const found = this.find(Number(p.clip), st);
          if (!found) throw NO_ITEM(Number(p.clip));
          found.clip.name = name;
          return null;
        });
      case "timeline.setTrack":
        return this.edit("Track Settings", (s) => this.setTrack(s, p));
      default:
        throw new EngineFailure(`unknown command \`${command}\``);
    }
  }

  /** E1, as crates/engine/src/transactions.rs. */
  private transaction(command: string, p: Params): unknown {
    const bad = (msg: string) => new EngineFailure(`invalid parameters for \`${command}\`: ${msg}`);
    if (command === "history.begin") {
      if (this.tx) throw bad(`a transaction is already open: ${this.tx.label}`);
      const label = typeof p.label === "string" && p.label.trim() ? p.label : "Transaction";
      this.tx = {
        label,
        start: { state: this.state, undo: this.undoStack.length, redo: [...this.redoStack] },
        savepoints: [],
      };
      return { label, revision: this.revision };
    }
    const tx = this.tx;
    if (!tx) throw bad("no transaction is open (history.begin)");
    const restore = (to: { state: FState; undo: number }) => {
      this.undoStack.length = to.undo;
      this.state = to.state;
      this.revision++;
    };
    if (command === "history.savepoint") {
      tx.savepoints.push({ state: this.state, undo: this.undoStack.length });
      return { savepoint: tx.savepoints.length - 1 };
    }
    if (command === "history.rollback") {
      if (p.to !== undefined && p.to !== null) {
        const i = Number(p.to);
        const sp = tx.savepoints[i];
        if (!sp) throw bad("`to` is not a savepoint of this transaction");
        tx.savepoints.length = i;
        restore(sp);
        return { rolledBackTo: i, open: true, revision: this.revision };
      }
      this.tx = undefined;
      restore(tx.start);
      this.redoStack.splice(0, this.redoStack.length, ...tx.start.redo);
      return { open: false, revision: this.revision };
    }
    // history.commit
    this.tx = undefined;
    const steps = this.undoStack.length - tx.start.undo;
    if (steps > 0) {
      const first = this.undoStack[tx.start.undo]!;
      this.undoStack.length = tx.start.undo;
      this.undoStack.push({ label: tx.label, state: first.state });
    }
    while (this.undoStack.length > ENGINE_HISTORY_LIMIT) this.undoStack.shift();
    return { label: tx.label, steps, revision: this.revision };
  }

  /** One undoable edit: works on a copy; on success pushes one step and bumps the revision. */
  private edit(label: string, f: (s: FState) => unknown): unknown {
    const draft = clone(this.state);
    const result = f(draft);
    this.dropOrphanTransitions(draft);
    this.undoStack.push({ label, state: this.state });
    if (!this.tx && this.undoStack.length > ENGINE_HISTORY_LIMIT) this.undoStack.shift();
    this.redoStack.length = 0;
    this.state = draft;
    this.revision++;
    return result ?? null;
  }

  private inspectProject(): KProjectInspect {
    const s = this.state;
    const children: KBinItem[] = [
      ...s.items.map((i) => ({
        item: i.id,
        name: i.name,
        type: i.type,
        duration: i.duration,
        label: "Violet",
        ...(this.agentFeatures && i.type !== GRAPHIC_TYPE
          ? {
              media: {
                kind: i.type === "Audio" ? "AudioOnly" : i.type === "Still Image" ? "Still" : "Movie",
                video: i.video
                  ? { width: s.seq.width, height: s.seq.height, frameRate: { ...s.seq.rate } }
                  : null,
                audio: i.audio ? { sampleRate: 48000, channels: 2 } : null,
                status: "online",
              },
            }
          : {}),
      })),
      { item: s.seq.id, name: s.seq.name, type: "Sequence", duration: this.seqEnd(s), label: "Forest" },
    ];
    return {
      name: s.name,
      path: null,
      dirty: this.revision > 0,
      revision: this.revision,
      root: { id: 0, name: s.name, children },
      activeSequence: s.seq.id,
      sourceItem: null,
      ...(this.agentFeatures
        ? {
            documentEpoch: this.documentEpoch,
            transaction: this.tx?.label ?? null,
            projectSelection: [...this.projectSelection],
          }
        : {}),
    };
  }

  private inspectSequence(): KSequenceInspect {
    const s = this.state;
    const rate = s.seq.rate;
    const f = (t: number) => ticksToFrames(t, rate);
    const track = (t: FTrack): KTrack => ({
      id: t.id,
      name: t.name,
      locked: t.locked,
      syncLock: true,
      enabled: t.enabled,
      muted: t.muted,
      solo: false,
      items: [...t.items]
        .sort((a, b) => a.start - b.start)
        .map((i): KClip => ({
          clip: i.id,
          item: i.item,
          name: i.name,
          start: i.start,
          duration: i.duration,
          startFrame: f(i.start),
          durationFrames: f(i.duration),
          sourceIn: i.sourceIn,
          speed: i.speed,
          reverse: false,
          end: endOf(i),
          endFrame: f(endOf(i)),
          gainDb: i.gainDb,
          enabled: i.enabled,
          link: i.link,
          effects: [],
        })),
      transitions: clone(t.transitions),
    });
    const end = this.seqEnd(s);
    return {
      id: s.seq.id,
      name: s.seq.name,
      settings: {
        width: s.seq.width,
        height: s.seq.height,
        frame_rate: { ...rate },
        sample_rate: s.seq.sampleRate,
      },
      duration: end,
      durationFrames: f(end),
      playhead: s.seq.playhead,
      in: s.seq.in,
      out: s.seq.out,
      video: s.seq.video.map(track),
      audio: s.seq.audio.map(track),
      selection: [...s.selection],
    };
  }

  // ------------------------------------------------------------ Helpers

  private seqEnd(s: FState): number {
    return Math.max(0, ...[...s.seq.video, ...s.seq.audio].flatMap((t) => t.items.map(endOf)));
  }

  private find(
    id: number,
    s: FState = this.state,
  ): { track: FTrack; clip: FClip; audio: boolean } | undefined {
    for (const [tracks, audio] of [
      [s.seq.video, false],
      [s.seq.audio, true],
    ] as const) {
      for (const track of tracks) {
        const clip = track.items.find((c) => c.id === id);
        if (clip) return { track, clip, audio };
      }
    }
    return undefined;
  }

  private trackById(s: FState, id: unknown, cmd: string): { track: FTrack; audio: boolean } {
    for (const [tracks, audio] of [
      [s.seq.video, false],
      [s.seq.audio, true],
    ] as const) {
      const track = tracks.find((t) => t.id === id || t.name === id);
      if (track) return { track, audio };
    }
    throw bad(cmd, `no track ${String(id)}`);
  }

  private withLinks(s: FState, ids: number[], linked = true): number[] {
    const out = [...new Set(ids)];
    if (!linked || !this.linkedSelection) return out;
    const links = new Set(
      out.map((id) => this.find(id, s)?.clip.link).filter((l): l is number => l !== null && l !== undefined),
    );
    for (const t of [...s.seq.video, ...s.seq.audio])
      for (const c of t.items)
        if (c.link !== null && links.has(c.link) && !out.includes(c.id)) out.push(c.id);
    return out;
  }

  private frame(s: FState): number {
    return framesToTicks(1, s.seq.rate);
  }

  private time(s: FState, v: unknown, cmd: string): number {
    if (typeof v === "number") return v;
    if (v && typeof v === "object" && "frame" in v)
      return framesToTicks(Number((v as { frame: number }).frame), s.seq.rate);
    if (v && typeof v === "object" && "seconds" in v)
      return Math.round(Number((v as { seconds: number }).seconds) * TICKS_PER_SECOND);
    throw bad(cmd, "need a time");
  }

  private mediaLeft(s: FState, clip: FClip): number {
    const item = s.items.find((i) => i.id === clip.item);
    return item?.duration === null || item?.duration === undefined ? Number.POSITIVE_INFINITY : item.duration;
  }

  /** Removes [start, end) from a track, as an overwrite edit does. */
  private clearRange(s: FState, track: FTrack, start: number, end: number, except?: number): void {
    const keep: FClip[] = [];
    for (const c of track.items) {
      if (c.id === except || endOf(c) <= start || c.start >= end) {
        keep.push(c);
        continue;
      }
      if (c.start < start && endOf(c) > end) {
        keep.push({ ...c, duration: start - c.start });
        keep.push({
          ...c,
          id: s.nextId++,
          start: end,
          duration: endOf(c) - end,
          sourceIn: c.sourceIn + Math.round((end - c.start) * c.speed),
        });
      } else if (c.start < start) {
        keep.push({ ...c, duration: start - c.start });
      } else if (endOf(c) > end) {
        keep.push({
          ...c,
          start: end,
          duration: endOf(c) - end,
          sourceIn: c.sourceIn + Math.round((end - c.start) * c.speed),
        });
      }
    }
    track.items = keep;
  }

  /** Opens room at `at` for `length`: splits a clip across it and shifts later clips. */
  private insertRoom(s: FState, track: FTrack, at: number, length: number, except?: number): void {
    const spanning = track.items.find((c) => c.id !== except && c.start < at && endOf(c) > at);
    if (spanning) {
      track.items.push({
        ...spanning,
        id: s.nextId++,
        start: at,
        duration: endOf(spanning) - at,
        sourceIn: spanning.sourceIn + Math.round((at - spanning.start) * spanning.speed),
      });
      spanning.duration = at - spanning.start;
    }
    for (const c of track.items) if (c.id !== except && c.start >= at) c.start += length;
  }

  private dropOrphanTransitions(s: FState): void {
    for (const t of [...s.seq.video, ...s.seq.audio]) {
      const ids = new Set(t.items.map((c) => c.id));
      t.transitions = t.transitions.filter(
        (x) => (x.from === null || ids.has(x.from)) && (x.to === null || ids.has(x.to)),
      );
      for (const x of t.transitions) {
        const from = x.from === null ? undefined : t.items.find((c) => c.id === x.from);
        const to = x.to === null ? undefined : t.items.find((c) => c.id === x.to);
        if (from && to && endOf(from) !== to.start) t.transitions = t.transitions.filter((y) => y !== x);
      }
    }
  }

  // ------------------------------------------------------------ Edits

  private trim(s: FState, p: Params): unknown {
    const id = Number(p.clip);
    const found = this.find(id, s);
    if (!found) throw NO_ITEM(id);
    if (found.track.locked) throw LOCKED();
    const edge = p.edge === "in" ? "in" : "out";
    const ripple = p.mode === "ripple";
    let d = typeof p.delta === "number" ? p.delta : framesToTicks(Number(p.deltaFrames ?? 0), s.seq.rate);
    const clips = this.withLinks(s, [id], p.linked !== false)
      .map((c) => this.find(c, s)!)
      .filter((c) => !c.track.locked);
    const min = this.frame(s);
    // clamp across the clip and its partners: media, one frame, neighbours (regular trims)
    for (const { track, clip } of clips) {
      if (edge === "in") {
        d = Math.min(d, clip.duration - min);
        d = Math.max(d, -Math.floor(clip.sourceIn / clip.speed));
        if (!ripple) {
          const prevEnd = Math.max(
            0,
            ...track.items.filter((c) => c !== clip && endOf(c) <= clip.start).map(endOf),
          );
          d = Math.max(d, prevEnd - clip.start);
        }
      } else {
        d = Math.max(d, min - clip.duration);
        d = Math.min(d, Math.floor((this.mediaLeft(s, clip) - clip.sourceIn) / clip.speed) - clip.duration);
        if (!ripple) {
          const nextStart = Math.min(
            Number.POSITIVE_INFINITY,
            ...track.items.filter((c) => c !== clip && c.start >= endOf(clip)).map((c) => c.start),
          );
          d = Math.min(d, nextStart - endOf(clip));
        }
      }
    }
    for (const { track, clip } of clips) {
      const oldEnd = endOf(clip);
      if (edge === "in") {
        clip.sourceIn += Math.round(d * clip.speed);
        clip.duration -= d;
        if (ripple) {
          for (const c of track.items) if (c !== clip && c.start >= oldEnd) c.start -= d;
        } else clip.start += d;
      } else {
        clip.duration += d;
        if (ripple) for (const c of track.items) if (c !== clip && c.start >= oldEnd) c.start += d;
      }
    }
    return { delta: d };
  }

  private razor(s: FState, p: Params): unknown {
    const t = this.time(s, p.time, "timeline.razor");
    const ids = p.clip !== undefined ? this.withLinks(s, [Number(p.clip)]) : [];
    let cuts = 0;
    for (const id of ids) {
      const found = this.find(id, s);
      if (!found || found.track.locked) continue;
      const { track, clip } = found;
      if (t <= clip.start || t >= endOf(clip)) continue;
      const right: FClip = {
        ...clip,
        id: s.nextId++,
        start: t,
        duration: endOf(clip) - t,
        sourceIn: clip.sourceIn + Math.round((t - clip.start) * clip.speed),
      };
      clip.duration = t - clip.start;
      track.items.push(right);
      for (const x of track.transitions) if (x.from === clip.id) x.from = right.id;
      cuts++;
    }
    return { cuts };
  }

  private move(s: FState, p: Params): unknown {
    const moves = Array.isArray(p.moves)
      ? (p.moves as Array<{ clip: number; track: unknown; time: unknown }>)
      : [];
    if (moves.length === 0) throw bad("timeline.move", "need `moves`");
    for (const m of moves) {
      const found = this.find(Number(m.clip), s);
      if (!found) throw NO_ITEM(Number(m.clip));
      if (found.track.locked) throw LOCKED();
      const target =
        m.track === undefined
          ? { track: found.track, audio: found.audio }
          : this.trackById(s, m.track, "timeline.move");
      if (target.track.locked) throw LOCKED();
      if (target.audio !== found.audio)
        throw bad("timeline.move", "a clip moves only to a track of its own kind");
      const time = this.time(s, m.time, "timeline.move");
      if (time < 0) throw bad("timeline.move", "time must not be negative");
      const delta = time - found.clip.start;
      const group = [
        found,
        ...this.withLinks(s, [found.clip.id], p.linked !== false)
          .filter((c) => c !== found.clip.id)
          .map((c) => this.find(c, s)!),
      ];
      for (const g of group) {
        const dest = g === found ? target.track : g.track;
        g.track.items = g.track.items.filter((c) => c !== g.clip);
        const start = g.clip.start + delta;
        if (p.insert === true) this.insertRoom(s, dest, start, g.clip.duration);
        else this.clearRange(s, dest, start, start + g.clip.duration);
        g.clip.start = start;
        dest.items.push(g.clip);
      }
    }
    return null;
  }

  private remove(s: FState, p: Params): unknown {
    const named = Array.isArray(p.clips)
      ? (p.clips as number[])
      : p.clip !== undefined
        ? [Number(p.clip)]
        : [];
    if (named.length === 0)
      throw new EngineFailure("command `timeline.delete` is not available right now: nothing is selected");
    const ids = this.withLinks(s, named);
    const gone: Array<{ track: FTrack; clip: FClip }> = [];
    for (const id of ids) {
      const found = this.find(id, s);
      if (!found) continue;
      if (found.track.locked) {
        if (named.includes(id)) throw LOCKED();
        continue;
      }
      gone.push(found);
    }
    for (const { track, clip } of gone) track.items = track.items.filter((c) => c !== clip);
    if (p.ripple === true) {
      for (const { track, clip } of [...gone].sort((a, b) => b.clip.start - a.clip.start)) {
        for (const c of track.items) if (c.start >= endOf(clip)) c.start -= clip.duration;
      }
    }
    s.selection = s.selection.filter((c) => !ids.includes(c));
    return null;
  }

  private place(s: FState, p: Params): unknown {
    const item = s.items.find((i) => i.id === Number(p.item));
    if (!item) throw bad("timeline.place", "no such item");
    const { track, audio } = this.trackById(s, p.track, "timeline.place");
    if (!audio && !item.video)
      throw bad(
        "timeline.place",
        "`track` names a video track and this item has no picture: name an audio track",
      );
    if (audio && !item.audio)
      throw bad("timeline.place", "`track` names an audio track and this item has no sound");
    if (track.locked) throw LOCKED();
    const at = this.time(s, p.time ?? s.seq.playhead, "timeline.place");
    const sourceIn = p.sourceIn === undefined ? 0 : this.time(s, p.sourceIn, "timeline.place");
    const available = item.duration === null ? 5 * TICKS_PER_SECOND : item.duration - sourceIn;
    const duration =
      p.duration === undefined ? available : Math.min(this.time(s, p.duration, "timeline.place"), available);
    if (duration < this.frame(s)) throw editError("edit would make a clip shorter than one frame");
    if (p.insert === true) this.insertRoom(s, track, at, duration);
    else this.clearRange(s, track, at, at + duration);
    const clip: FClip = {
      id: s.nextId++,
      item: item.id,
      name: item.name,
      start: at,
      duration,
      sourceIn,
      speed: 1,
      gainDb: 0,
      enabled: true,
      link: null,
    };
    track.items.push(clip);
    return { clips: [clip.id] };
  }

  private audioGain(s: FState, p: Params): unknown {
    const ids = Array.isArray(p.clips) ? (p.clips as number[]) : [];
    if (ids.length === 0)
      throw new EngineFailure("command `clip.audioGain` is not available right now: nothing is selected");
    const db = typeof p.db === "number" ? p.db : 0;
    const applied: Array<{ clip: number; gainDb: number }> = [];
    for (const t of s.seq.audio) {
      for (const c of t.items) {
        if (!ids.includes(c.id)) continue;
        if (t.locked) throw LOCKED();
        c.gainDb =
          p.mode === "adjust"
            ? Math.min(MAX_GAIN_DB, Math.max(MIN_GAIN_DB, c.gainDb + db))
            : Math.min(MAX_GAIN_DB, Math.max(MIN_GAIN_DB, db));
        applied.push({ clip: c.id, gainDb: c.gainDb });
      }
    }
    return { mode: p.mode ?? "adjust", clips: applied.length, gainDb: applied };
  }

  private enable(s: FState, p: Params): unknown {
    const ids = this.withLinks(s, Array.isArray(p.clips) ? (p.clips as number[]) : []);
    for (const id of ids) {
      const found = this.find(id, s);
      if (found) found.clip.enabled = !found.clip.enabled;
    }
    return null;
  }

  private transition(s: FState, p: Params, kind: "video" | "audio"): unknown {
    const id = Number(p.clip);
    const found = this.find(id, s);
    if (!found || (kind === "audio") !== found.audio)
      throw new EngineFailure("no edit point at the playhead on targeted tracks");
    const { track, clip } = found;
    if (track.locked) throw LOCKED();
    const effect =
      typeof p.effect === "string" ? p.effect : kind === "video" ? "cross_dissolve" : "constant_power";
    const known =
      kind === "video"
        ? ["cross_dissolve", "dip_to_black", "dip_to_white", "film_dissolve"]
        : ["constant_power", "constant_gain", "exponential_fade"];
    if (!known.includes(effect)) throw bad("transition", `unknown transition \`${effect}\``);
    const rate = s.seq.rate;
    let dur = framesToTicks(typeof p.frames === "number" ? p.frames : 30, rate);
    const useIn = p.edge === "in";
    const prev = track.items.find((c) => endOf(c) === clip.start);
    const next = track.items.find((c) => c.start === endOf(clip));
    const [from, to, cut] = useIn ? [prev, clip, clip.start] : [clip, next, endOf(clip)];
    const lo = from ? from.start : to!.start;
    const hi = to ? endOf(to) : endOf(from!);
    const room = from && to ? 2 * Math.min(cut - lo, hi - cut) : to ? hi - cut : cut - lo;
    dur = Math.min(dur, room);
    if (dur < this.frame(s))
      throw bad(
        "transition",
        "no room for a transition at this cut: the clip(s) around it are shorter than a frame",
      );
    const start = from && to ? cut - Math.round(dur / 2) : to ? cut : cut - dur;
    track.transitions = track.transitions.filter(
      (x) => !((x.from ?? null) === (from?.id ?? null) && (x.to ?? null) === (to?.id ?? null)),
    );
    const tid = s.nextId++;
    track.transitions.push({
      id: tid,
      effect,
      start,
      duration: dur,
      from: from?.id ?? null,
      to: to?.id ?? null,
    });
    return { transition: tid };
  }

  private newText(s: FState, p: Params): unknown {
    const text = typeof p.text === "string" ? p.text : "New Text";
    const seconds = Math.max(0.01, typeof p.seconds === "number" ? p.seconds : 5);
    const rate = s.seq.rate;
    const dur = Math.max(this.frame(s), framesToTicks(Math.round((seconds * rate.num) / rate.den), rate));
    const at = this.time(s, p.time ?? s.seq.playhead, "graphics.newText");
    const free = (t: FTrack) => !t.items.some((c) => c.start < at + dur && at < endOf(c));
    let index = typeof p.track === "number" ? p.track : undefined;
    if (index !== undefined && index < s.seq.video.length && !free(s.seq.video[index]!)) {
      throw bad("graphics.newText", `V${index + 1} is not free here`);
    }
    if (index === undefined || index >= s.seq.video.length) {
      index = s.seq.video.findIndex((t) => free(t) && !t.locked);
      if (index < 0) {
        s.seq.video.push({
          id: s.nextId++,
          name: `Video ${s.seq.video.length + 1}`,
          locked: false,
          enabled: true,
          muted: false,
          items: [],
          transitions: [],
        });
        index = s.seq.video.length - 1;
      }
    }
    const name = text.split("\n").find((l) => l.trim()) ?? "Graphic";
    const item: FItem = {
      id: s.nextId++,
      name,
      type: GRAPHIC_TYPE,
      duration: null,
      video: true,
      audio: false,
    };
    s.items.push(item);
    const clip: FClip = {
      id: s.nextId++,
      item: item.id,
      name,
      start: at,
      duration: dur,
      sourceIn: 0,
      speed: 1,
      gainDb: 0,
      enabled: true,
      link: null,
    };
    s.seq.video[index]!.items.push(clip);
    s.selection = [clip.id];
    return { clip: clip.id, layer: 0 };
  }

  private setTrack(s: FState, p: Params): unknown {
    const { track } = this.trackById(s, p.track, "timeline.setTrack");
    if (typeof p.locked === "boolean") track.locked = p.locked;
    if (typeof p.enabled === "boolean") track.enabled = p.enabled;
    if (typeof p.muted === "boolean") track.muted = p.muted;
    if (typeof p.name === "string") track.name = p.name;
    return null;
  }
}

function effectFor(type: string): string {
  return type === "cross_dissolve" ? "cross_dissolve" : "dip_to_black";
}
