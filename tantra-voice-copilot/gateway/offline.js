// Offline brain: a small rule-based stand-in for the AI model.
// It needs no key and no network, so the whole voice loop can be demoed and
// tested anywhere. It understands the demo commands only; use the OpenAI
// provider for real, open-ended conversation.

const WORDS = {
  zero: 0, a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, half: 0.5,
};
const NUM = String.raw`(\d+(?:\.\d+)?|${Object.keys(WORDS).join("|")})`;
const toNum = (s) => (s in WORDS ? WORDS[s] : Number(s));
const norm = (s) => String(s).toLowerCase().replace(/[-_]/g, " ").replace(/[^a-z0-9. ]/g, "").replace(/\s+/g, " ").trim();
const r1 = (n) => Math.round(n * 100) / 100;

function allClips(project) {
  return project.tracks.flatMap((t) => t.clips.map((c) => ({ ...c, track: t.id, kind: t.kind })));
}

/** Find the clip the user means: by name, by a distinctive word of its name, or "it/this/that". */
function findClip(text, project, after = 0) {
  const t = " " + norm(text).slice(after) + " ";
  const clips = allClips(project);
  let best = null, bestScore = 0;
  for (const c of clips) {
    const n = norm(c.name), squashed = n.replace(/ /g, "");
    let score = 0;
    if (t.includes(" " + n + " ") || t.includes(" " + squashed + " ")) score = 3;
    else if (n.split(" ").some((w) => w.length > 3 && t.includes(" " + w))) score = 1;
    if (score > bestScore) { best = c; bestScore = score; }
  }
  if (!best && /\b(it|this|that|selected)\b/.test(t) && project.selected_clip) {
    best = clips.find((c) => c.id === project.selected_clip) || null;
  }
  return best;
}

function findAsset(text, project) {
  const t = norm(text).replace(/b roll/g, "broll");
  return project.media_bin.find((a) => {
    const n = norm(a.file.replace(/\.\w+$/, "")).replace(/b roll/g, "broll");
    return t.includes(n) || n.split(" ").filter((w) => w.length > 3).every((w) => t.includes(w));
  });
}

const trackEnd = (project, id) => Math.max(0, ...project.tracks.find((t) => t.id === id).clips.map((c) => c.end));

function overview(project) {
  const s = project.sequence;
  const lines = [`Sequence: ${s.resolution} at ${s.fps} fps, ${r1(s.duration_s)} s long.`];
  for (const t of project.tracks) {
    lines.push(t.clips.length
      ? `- ${t.id} (${t.kind}): ` + t.clips.map((c) => `${c.name}, ${c.start}-${c.end} s`).join("; ")
      : `- ${t.id} (${t.kind}): empty`);
  }
  const unused = project.media_bin.filter((a) => !a.used).map((a) => a.file);
  if (unused.length) lines.push(`Unused media: ${unused.join(", ")}.`);
  const video = project.tracks.filter((t) => t.kind === "video").flatMap((t) => t.clips);
  const audio = project.tracks.filter((t) => t.kind === "audio").flatMap((t) => t.clips);
  const spoken = `It's a ${Math.round(s.duration_s)} second ${s.resolution === "1920x1080" ? "1080p" : ""} sequence with ${video.length} video clip${video.length === 1 ? "" : "s"} and ${audio.length} audio clip${audio.length === 1 ? "" : "s"}. The details are on screen.`;
  return { spoken, display: lines.join("\n"), plan: null };
}

function summary(project) {
  const h = project.action_history || [];
  if (!h.length) return { spoken: "You haven't changed anything yet in this session.", display: "No edits yet in this session.", plan: null };
  return {
    spoken: `You made ${h.length} change${h.length === 1 ? "" : "s"}. The list is on screen.`,
    display: "In this session you:\n" + h.map((x) => "- " + x.replace(/^rev \d+: /, "")).join("\n"),
    plan: null,
  };
}

/** Turn the request into a plan, or null if it isn't an edit we understand. */
function planFor(text, project) {
  const t = norm(text);
  let m;

  if ((m = t.match(new RegExp(`\\b(?:trim|cut|shorten|take|trip)\\b.*?${NUM}\\s*(?:seconds?|secs?|s)\\b`)))) {
    const c = findClip(t, project); if (!c) return { ask: "Which clip should I trim?" };
    const s = toNum(m[1]);
    const fromStart = /\b(start|beginning|front|head|in point)\b/.test(t);
    const op = fromStart ? "trim_start" : "trim_end";
    const label = fromStart
      ? `Trim ${s} s from the start of ${c.name}`
      : `Trim ${s} s from the end of ${c.name} (${c.duration} s -> ${r1(c.duration - s)} s)`;
    return { title: `Trim ${s} seconds from the ${fromStart ? "start" : "end"} of ${c.name}`, steps: [{ op, args: { clip: c.id, seconds: s }, label }] };
  }
  if ((m = t.match(new RegExp(`\\b(?:extend|lengthen)\\b.*?${NUM}\\s*(?:seconds?|secs?|s)\\b`)))) {
    const c = findClip(t, project); if (!c) return { ask: "Which clip should I extend?" };
    const s = toNum(m[1]);
    return { title: `Extend ${c.name} by ${s} seconds`, steps: [{ op: "extend_end", args: { clip: c.id, seconds: s }, label: `Extend ${c.name} by ${s} s` }] };
  }
  if (/\bgaps?\b/.test(t)) {
    const c = findClip(t, project);
    const track = c ? c.track : "V1";
    return { title: `Close the gaps on ${track}`, steps: [{ op: "close_gaps", args: { track }, label: `Slide the clips on ${track} together so there are no gaps` }] };
  }
  if ((m = t.match(new RegExp(`\\bsplit\\b.*?\\bat\\s+${NUM}`)))) {
    const c = findClip(t, project); if (!c) return { ask: "Which clip should I split?" };
    const at = toNum(m[1]);
    return { title: `Split ${c.name} at ${at} seconds`, steps: [{ op: "split", args: { clip: c.id, at }, label: `Split ${c.name} at ${at} s` }] };
  }
  if ((m = t.match(new RegExp(`\\b(?:move|put|place|push|shift|slide)\\b.*?\\bto\\s+${NUM}\\s*(?:seconds?|secs?|s)?\\b`)))) {
    const c = findClip(t, project); if (!c) return { ask: "Which clip should I move?" };
    const start = toNum(m[1]);
    return { title: `Move ${c.name} to ${start} seconds`, steps: [{ op: "move", args: { clip: c.id, start }, label: `Move ${c.name} to start at ${start} s` }] };
  }
  if (/\b(delete|remove)\b/.test(t)) {
    const c = findClip(t, project); if (!c) return { ask: "Which clip should I delete?" };
    return { title: `Delete ${c.name}`, steps: [{ op: "delete", args: { clip: c.id }, label: `Delete ${c.name} from ${c.track}` }] };
  }
  if ((m = t.match(/\brename\b(.*?)\bto\b\s+(.+)$/))) {
    const c = findClip(m[1], project) || findClip(t, project); if (!c) return { ask: "Which clip should I rename?" };
    const name = text.split(/\bto\b/i).pop().trim().replace(/^["']|["'.]$/g, "");
    return { title: `Rename ${c.name}`, steps: [{ op: "rename", args: { clip: c.id, name }, label: `Rename ${c.name} to ${name}` }] };
  }
  if (/\b(add|insert|append|put|use)\b/.test(t)) {
    const a = findAsset(t, project); if (!a) return { ask: "Which file from the media bin should I add?" };
    const track = a.kind === "video" ? "V1" : "A1";
    const anchorIdx = t.search(/\b(after|following)\b/);
    const anchor = anchorIdx >= 0 ? findClip(t, project, anchorIdx) : null;
    let start = anchor ? anchor.end : trackEnd(project, track);
    const clash = project.tracks.find((x) => x.id === track).clips.some((c) => c.start < start + a.length_s && c.end > start);
    if (clash) start = trackEnd(project, track);
    const name = a.file.replace(/\.\w+$/, "").replace(/-/g, " ");
    return { title: `Add ${name} to ${track}`, steps: [{ op: "add", args: { asset: a.id, track, start }, label: `Add ${a.file} on ${track} at ${start} s` }] };
  }
  return null;
}

export function askOffline({ text, mode, project }) {
  const t = norm(text);
  if (/\b(what did i do|what have i done|summari[sz]e|recap|so far|history)\b/.test(t)) return summary(project);
  if (/\b(explain|overview|describe|tell me about|what is in|whats in|what's in)\b/.test(t) && !/\b(trim|move|delete|add|split)\b/.test(t)) return overview(project);
  if (/\b(hello|hi|hey)\b/.test(t) && t.split(" ").length <= 4) {
    return { spoken: "Hi. What would you like to do with the project?", display: "Hi. Ask me about the project or tell me what to change.", plan: null };
  }

  const plan = planFor(text, project);
  if (!plan) {
    return {
      spoken: "I can't do that in offline demo mode. Try trimming, moving, adding or deleting a clip.",
      display: "Offline demo mode understands: explain the project, trim, extend, move, split, delete, add from the media bin, rename, close gaps, and session summaries. Add OPENAI_API_KEY in .env for open-ended requests.",
      plan: null,
    };
  }
  if (plan.ask) return { spoken: plan.ask, display: plan.ask, plan: null };

  const first = plan.steps[0].label;
  if (mode === "assistant") {
    return { spoken: `I'd ${lc(plan.title)}. Switch to Copilot mode and I can do it.`, display: `Suggested: ${first}.\nSwitch to Copilot mode to apply it.`, plan: null };
  }
  if (mode === "autopilot") return { spoken: `Done. ${plan.title}.`, display: plan.title + ".", plan };
  return { spoken: `I'll ${lc(plan.title)}. Say apply or cancel.`, display: `Here's the plan. It needs your OK because Copilot mode asks before changing the project.`, plan };
}

const lc = (s) => s.charAt(0).toLowerCase() + s.slice(1);
