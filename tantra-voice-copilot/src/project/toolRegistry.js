// Typed Tantra tool registry (spec ENG-026), permissions (ENG-027) and
// verification, rollback and audit history (ENG-028), in miniature.
//
// Every edit Tantra makes, by voice or by text, goes through runPlan():
//   1. each step is validated and applied to a copy of the project,
//   2. the result is verified (no overlapping clips),
//   3. only then is it committed, with an undo record.
// If any step fails, nothing is applied.
//
// This module has no DOM code, so it runs in the browser and in Node tests.

import { ASSETS, TRACKS, START_CLIPS, SEQUENCE } from "./demoProject.js";

export const r1 = (n) => Math.round(n * 100) / 100;
export const end = (c) => c.start + c.dur;
export const fmt = (n) => `${r1(n)} s`;

/** Actions that need the user's OK even in Autopilot mode. */
export const RISKY_OPS = new Set(["delete"]);

function num(v, what) {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${what} must be a number`);
  return n;
}

export class ProjectStore {
  constructor({ assets = ASSETS, tracks = TRACKS, clips = START_CLIPS } = {}) {
    this.assets = assets;
    this.tracks = tracks;
    this.initial = structuredClone(clips);
    this.reset();
  }

  reset() {
    this.clips = structuredClone(this.initial);
    this.rev = 0;
    this.nextId = this.clips.length + 1;
    this.undoStack = [];
    this.redoStack = [];
    this.actions = []; // audit history: { rev, text }
  }

  asset(id) {
    return this.assets.find((a) => a.id === String(id) || a.file === String(id));
  }

  findClip(clips, id) {
    const key = String(id).toLowerCase();
    const c = clips.find((c) => c.id.toLowerCase() === key || c.name.toLowerCase() === key);
    if (!c) throw new Error(`No clip called "${id}"`);
    return c;
  }

  duration() {
    return Math.max(0, ...this.clips.map(end));
  }

  /** The project as the agent sees it. Plain JSON, sorted, with ids. */
  snapshot(selectedClip = null) {
    return {
      sequence: { ...SEQUENCE, duration_s: this.duration() },
      revision: this.rev,
      tracks: this.tracks.map((t) => ({
        id: t.id,
        kind: t.kind,
        clips: this.clips
          .filter((c) => c.track === t.id)
          .sort((a, b) => a.start - b.start)
          .map((c) => ({ id: c.id, name: c.name, asset: c.asset, start: c.start, end: r1(end(c)), duration: c.dur })),
      })),
      media_bin: this.assets.map((a) => ({
        id: a.id, file: a.file, kind: a.kind, length_s: a.len, used: this.clips.some((c) => c.asset === a.id),
      })),
      selected_clip: selectedClip,
      action_history: this.actions.map((a) => `rev ${a.rev}: ${a.text}`),
    };
  }

  // ---- the typed operations ------------------------------------------------
  // Each takes (clips, args), changes the clips array in place, and returns a
  // one-line description of what it did. Throwing aborts the whole plan.
  ops = {
    trim_end: (cl, a) => {
      const c = this.findClip(cl, a.clip), s = num(a.seconds, "seconds");
      if (s <= 0 || s >= c.dur) throw new Error(`Can't trim ${fmt(s)} from ${c.name} (${fmt(c.dur)} long)`);
      const was = c.dur;
      c.dur = r1(c.dur - s);
      return `Trim ${fmt(s)} from the end of ${c.name} (${fmt(was)} → ${fmt(c.dur)})`;
    },
    trim_start: (cl, a) => {
      const c = this.findClip(cl, a.clip), s = num(a.seconds, "seconds");
      if (s <= 0 || s >= c.dur) throw new Error(`Can't trim ${fmt(s)} from ${c.name}`);
      c.start = r1(c.start + s); c.in = r1(c.in + s); c.dur = r1(c.dur - s);
      return `Trim ${fmt(s)} from the start of ${c.name} (now ${fmt(c.start)} to ${fmt(end(c))})`;
    },
    extend_end: (cl, a) => {
      const c = this.findClip(cl, a.clip), s = num(a.seconds, "seconds");
      const room = this.asset(c.asset).len - c.in - c.dur;
      if (s <= 0 || s > room + 1e-6) throw new Error(`${c.name} has only ${fmt(room)} more source media`);
      c.dur = r1(c.dur + s);
      return `Extend ${c.name} by ${fmt(s)} (now ${fmt(c.dur)})`;
    },
    move: (cl, a) => {
      const c = this.findClip(cl, a.clip), s = num(a.start, "start");
      if (s < 0) throw new Error("Start must be 0 or later");
      if (a.track) {
        const t = this.tracks.find((t) => t.id === String(a.track));
        if (!t) throw new Error(`No track ${a.track}`);
        if (t.kind !== this.asset(c.asset).kind) throw new Error(`${c.name} can't go on ${t.id}`);
        c.track = t.id;
      }
      c.start = r1(s);
      return `Move ${c.name} to ${fmt(c.start)} on ${c.track}`;
    },
    split: (cl, a) => {
      const c = this.findClip(cl, a.clip), t = num(a.at, "at");
      if (t <= c.start || t >= end(c)) throw new Error(`${fmt(t)} is not inside ${c.name}`);
      const off = t - c.start;
      cl.push({ ...c, id: "C" + this.nextId++, name: c.name + " (2)", start: r1(t), in: r1(c.in + off), dur: r1(c.dur - off) });
      c.dur = r1(off);
      return `Split ${c.name} at ${fmt(t)}`;
    },
    delete: (cl, a) => {
      const c = this.findClip(cl, a.clip);
      cl.splice(cl.indexOf(c), 1);
      return `Delete ${c.name}`;
    },
    add: (cl, a) => {
      const as = this.asset(a.asset);
      if (!as) throw new Error(`No media called ${a.asset}`);
      const t = this.tracks.find((t) => t.id === String(a.track));
      if (!t || t.kind !== as.kind) throw new Error(`${as.file} needs an ${as.kind} track`);
      const s = num(a.start, "start");
      const d = a.duration == null ? as.len : num(a.duration, "duration");
      if (s < 0) throw new Error("Start must be 0 or later");
      if (d <= 0 || d > as.len) throw new Error(`Duration must be up to ${fmt(as.len)}`);
      const name = String(a.name || as.file.replace(/\.\w+$/, "").replace(/-/g, " "));
      cl.push({ id: "C" + this.nextId++, name, asset: as.id, track: t.id, start: r1(s), dur: r1(d), in: 0 });
      return `Add ${name} on ${t.id} at ${fmt(s)}`;
    },
    close_gaps: (cl, a) => {
      const t = String(a.track || "V1");
      const list = cl.filter((c) => c.track === t).sort((x, y) => x.start - y.start);
      for (let i = 1; i < list.length; i++) list[i].start = r1(end(list[i - 1]));
      return `Close gaps on ${t}`;
    },
    rename: (cl, a) => {
      const c = this.findClip(cl, a.clip), was = c.name;
      c.name = String(a.name).slice(0, 40);
      return `Rename ${was} to ${c.name}`;
    },
  };

  checkOverlaps(clips) {
    for (const t of this.tracks) {
      const l = clips.filter((c) => c.track === t.id).sort((x, y) => x.start - y.start);
      for (let i = 1; i < l.length; i++) {
        if (l[i].start < end(l[i - 1]) - 1e-6) throw new Error(`${l[i].name} would overlap ${l[i - 1].name} on ${t.id}`);
      }
    }
  }

  /** Is this plan risky enough to need an OK in Autopilot? */
  isRisky(plan) {
    return plan.steps.some((s) => RISKY_OPS.has(s.op));
  }

  /**
   * Apply a plan atomically.
   * @returns {{ok: true, done: string[], touched: string[]} | {ok: false, error: string}}
   */
  runPlan(plan) {
    if (!plan || !Array.isArray(plan.steps) || !plan.steps.length) return { ok: false, error: "The plan has no steps" };
    const work = structuredClone(this.clips);
    const savedNextId = this.nextId;
    const done = [], touched = [];
    try {
      for (const st of plan.steps) {
        const fn = this.ops[st.op];
        if (!fn) throw new Error(`Unsupported action "${st.op}"`);
        done.push(fn(work, st.args || {}));
        if (st.args?.clip) touched.push(String(st.args.clip).toLowerCase());
      }
      this.checkOverlaps(work);
    } catch (e) {
      this.nextId = savedNextId; // roll back: nothing applied
      return { ok: false, error: e.message };
    }
    this.undoStack.push({ clips: structuredClone(this.clips), label: plan.title || done.join("; ") });
    this.redoStack = [];
    this.clips = work;
    this.rev++;
    for (const d of done) this.actions.push({ rev: this.rev, text: d });
    const ids = touched.map((k) => work.find((c) => c.id.toLowerCase() === k || c.name.toLowerCase() === k)?.id);
    return { ok: true, done, touched: ids.filter(Boolean) };
  }

  undo() {
    const u = this.undoStack.pop();
    if (!u) return null;
    this.redoStack.push({ clips: structuredClone(this.clips), label: u.label });
    this.clips = u.clips;
    this.rev++;
    this.actions.push({ rev: this.rev, text: "Undo: " + u.label });
    return u.label;
  }

  redo() {
    const u = this.redoStack.pop();
    if (!u) return null;
    this.undoStack.push({ clips: structuredClone(this.clips), label: u.label });
    this.clips = u.clips;
    this.rev++;
    this.actions.push({ rev: this.rev, text: "Redo: " + u.label });
    return u.label;
  }
}
