// Tantra voice playground: wires the voice adapters, the Tantra agent and the
// typed tool registry to the playground UI.
//
// Flow for one spoken request:
//   mic -> speechInput (live transcript, end-of-turn on pause)
//       -> local command? (apply / cancel / undo / stop ...) handled instantly
//       -> otherwise gateway -> AI -> { spoken, display, plan }
//       -> plan goes through ProjectStore.runPlan (validated, atomic, undoable)
//       -> speechOutput speaks the short line while the chat shows the full text

import { ProjectStore, end, fmt } from "./project/toolRegistry.js";
import { createSpeechInput } from "./voice/speechInput.js";
import { createSpeechOutput } from "./voice/speechOutput.js";
import { parseLocalCommand } from "./voice/localCommands.js";
import { earcons } from "./voice/earcons.js";
import { askTantra, gatewayHealth } from "./agent/tantraClient.js";

const $ = (s) => document.querySelector(s);

const MODES = {
  assistant: "Answers and suggests. Never changes your project.",
  copilot: 'Prepares changes and waits for your OK. Say "apply" or "cancel".',
  autopilot: "Makes safe changes directly; asks before risky ones.",
};
const CHIPS = [
  "Explain this project",
  "Trim the opening shot two seconds from the end",
  "Close the gap after the opening shot",
  "Add the city b-roll after the product close-up",
  "What did I do in this session?",
];

const store = new ProjectStore();
// Ask the gateway which services have keys, then pick the best engines:
// OpenAI speech-to-text and ElevenLabs voice when configured, the browser's own otherwise.
const health = await gatewayHealth();
const enginePref = (k) => { try { return localStorage.getItem("tantra." + k) || "auto"; } catch { return "auto"; } };
const sttEngine = enginePref("sttEngine") === "browser" ? "browser" : health?.stt || "browser";
const ttsEngine = enginePref("ttsEngine") === "browser" ? "browser" : health?.tts || "browser";
const input = createSpeechInput({ engine: sttEngine, silenceMs: 1300 });
const output = createSpeechOutput({ engine: ttsEngine });

const state = {
  mode: "copilot",
  selected: null,
  turns: [],          // conversation for the agent: {role, content}
  pending: null,      // plan waiting for apply/cancel
  lastSpoken: "",
  busy: false,
  ctl: null,          // AbortController of the request in flight
  tStart: 0,          // when the user finished, for the latency readout
};

// ---------- settings, remembered in this browser ----------
const prefs = {
  get: (k) => { try { return localStorage.getItem("tantra." + k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem("tantra." + k, v); } catch {} },
};
for (const id of ["rate", "pause"]) {
  const v = prefs.get(id); if (v !== null) $("#" + id).value = v;
  $("#" + id).addEventListener("change", (e) => prefs.set(id, e.target.value));
}
for (const id of ["speak", "handsfree", "bargein"]) {
  const v = prefs.get(id); if (v !== null) $("#" + id).checked = v === "1";
  $("#" + id).addEventListener("change", (e) => prefs.set(id, e.target.checked ? "1" : "0"));
}
input.silenceMs = Number($("#pause").value);
$("#pause").addEventListener("change", () => (input.silenceMs = Number($("#pause").value)));

for (const [id, avail, label] of [["sttEngine", health?.stt === "openai", "OpenAI"], ["ttsEngine", health?.tts === "elevenlabs", "ElevenLabs"]]) {
  const sel = $("#" + id);
  sel.options[0].textContent = avail ? label : `${label} (no key set)`;
  sel.options[0].disabled = !avail;
  sel.value = enginePref(id) === "browser" || !avail ? "browser" : "auto";
  sel.addEventListener("change", (e) => { prefs.set(id, e.target.value); location.reload(); });
}

function fillVoices() {
  const sel = $("#voice"), saved = prefs.get("voice") || "";
  sel.length = 1;
  sel.options[0].textContent = output.defaultVoice ? "Default voice" : "System default";
  for (const v of output.voices()) sel.add(new Option(`${v.name} (${v.lang})`, v.id));
  sel.value = [...sel.options].some((o) => o.value === saved) ? saved : "";
}
output.on("voices", fillVoices);
fillVoices();
$("#voice").addEventListener("change", (e) => prefs.set("voice", e.target.value));

// ---------- rendering ----------
function render(flash = []) {
  const clips = store.clips;
  const len = Math.max(36, Math.ceil((store.duration() + 4) / 5) * 5);
  $("#tlInfo").textContent = `Timeline: ${fmt(store.duration())} · revision ${store.rev}`;
  const ruler = $("#ruler"); ruler.textContent = "";
  for (let t = 0; t <= len; t += 5) {
    const s = document.createElement("span"); s.style.left = (t / len) * 100 + "%"; s.textContent = t + "s"; ruler.append(s);
  }
  const lanes = $("#lanes"); lanes.textContent = "";
  for (const tr of store.tracks) {
    const row = document.createElement("div"); row.className = "row";
    const b = document.createElement("b"); b.textContent = tr.id; row.append(b);
    const lane = document.createElement("div"); lane.className = "lane";
    for (const c of clips.filter((c) => c.track === tr.id)) {
      const el = document.createElement("button");
      el.className = `clip ${tr.kind === "video" ? "v" : "a"}${state.selected === c.id ? " sel" : ""}${flash.includes(c.id) ? " flash" : ""}`;
      el.style.left = (c.start / len) * 100 + "%";
      el.style.width = (c.dur / len) * 100 + "%";
      el.textContent = c.name;
      el.title = `${c.name}: ${fmt(c.start)} to ${fmt(end(c))}`;
      el.onclick = () => { state.selected = state.selected === c.id ? null : c.id; render(); };
      lane.append(el);
    }
    row.append(lane); lanes.append(row);
  }
  const bin = $("#bin"); bin.textContent = "";
  for (const a of store.assets) {
    const d = document.createElement("div"), s = document.createElement("span");
    s.textContent = a.kind + " ";
    d.append(s, a.file + (clips.some((c) => c.asset === a.id) ? "" : " (unused)"));
    bin.append(d);
  }
  $("#undo").disabled = !store.undoStack.length;
  $("#redo").disabled = !store.redoStack.length;
  const h = $("#hist"); h.textContent = "";
  if (!store.actions.length) { const d = document.createElement("div"); d.textContent = "No edits yet."; h.append(d); }
  for (const a of [...store.actions].reverse()) {
    const d = document.createElement("div"), b = document.createElement("b");
    b.textContent = `Rev ${a.rev}: `; d.append(b, a.text); h.append(d);
  }
  if (flash.length) setTimeout(() => document.querySelectorAll(".flash").forEach((e) => e.classList.remove("flash")), 900);
}

function setMode(m) {
  state.mode = m;
  document.querySelectorAll(".modes button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.m === m)));
  $("#modeHint").textContent = MODES[m];
}
document.querySelectorAll(".modes button").forEach((b) => (b.onclick = () => setMode(b.dataset.m)));

function status(s, text) { const el = $("#status"); el.dataset.s = s; el.textContent = text; }
function idleStatus() { state.pending ? status("waiting", "Waiting for your OK") : status("ready", "Ready"); }
function note(t) { const n = $("#note"); n.textContent = t; n.style.display = t ? "block" : "none"; }

function bubble(who, text, cls = "") {
  const d = document.createElement("div");
  d.className = `msg ${who}${cls ? " " + cls : ""}`;
  d.textContent = text;
  $("#log").append(d);
  d.scrollIntoView({ block: "end" });
  return d;
}
function userBubble(text, byVoice) {
  const d = bubble("u", text);
  if (byVoice) { const s = document.createElement("small"); s.textContent = "Spoken"; d.prepend(s); }
}

// ---------- voice out ----------
function say(text) {
  state.lastSpoken = text;
  if (!$("#speak").checked || !output.supported) return afterReply();
  if (input.listening && !$("#bargein").checked) input.cancel();
  output.speak(text, { voiceId: $("#voice").value, rate: Number($("#rate").value) }).then(afterReply);
}
output.on("state", ({ state: s }) => {
  if (s === "speaking") {
    if (state.tStart) { $("#metric").textContent = `Reply started ${((performance.now() - state.tStart) / 1000).toFixed(1)} s after you finished.`; state.tStart = 0; }
    status("speaking", "Speaking");
    $("#mic").dataset.s = input.listening ? "listening" : "speaking";
    // Interrupt by voice: keep the mic open while Tantra talks (headphones avoid it hearing itself).
    if ($("#bargein").checked && !input.listening) input.start();
  } else if (!input.listening) {
    $("#mic").dataset.s = "idle";
    if (!state.busy) idleStatus();
  }
});
// Hands-free: start listening again once Tantra has finished talking.
function afterReply() {
  if ($("#handsfree").checked && input.supported && !input.listening && !state.busy) setTimeout(() => !output.speaking && startListening(), 250);
}

// ---------- voice in ----------
function showLive(partial = "") {
  const el = $("#live"); el.textContent = "";
  const b = document.createElement("b"); b.textContent = input.finals || "";
  el.append(b, " " + partial);
  if (!input.finals && !partial) el.textContent = "Listening...";
}
function startListening() {
  if (!input.supported) return;
  output.stop();                                   // barge-in: Tantra stops talking at once
  if (state.busy && state.ctl) state.ctl.abort();  // and drops the answer it was preparing
  input.start();
}
function micToggle() {
  if (!input.supported) return;
  if (input.listening && !output.speaking) input.stop(); else startListening();
}
input.on("state", ({ state: s }) => {
  $("#mic").dataset.s = s === "listening" ? "listening" : output.speaking ? "speaking" : "idle";
  if (s === "listening") { status("listening", "Listening"); showLive(); earcons.listen(); }
  else { $("#live").textContent = "Press the mic or the space bar to speak again."; if (!state.busy && !output.speaking) idleStatus(); }
});
input.on("partial", ({ text }) => {
  showLive(text);
  // Interrupt by voice: two or more words while Tantra is talking cut it off.
  if (output.speaking && text.split(/\s+/).length >= 2) output.stop();
});
input.on("final", () => showLive());
// OpenAI listening: the mic records, then the clip is transcribed after you pause.
input.on("speechstart", () => { if (output.speaking) output.stop(); }); // interrupt by voice
input.on("level", ({ level }) => $("#mic").style.setProperty("--lvl", level.toFixed(2)));
input.on("transcribing", () => { status("thinking", "Transcribing..."); $("#live").textContent = "Transcribing..."; });
output.on("error", () => note("The ElevenLabs voice failed for that reply, so the browser voice spoke it instead."));
input.on("turn", ({ text }) => { earcons.sent(); if (!input.listening) $("#live").textContent = "Press the mic or the space bar to speak again."; state.tStart = performance.now(); handle(text, true); });
input.on("error", ({ code }) => {
  if (code === "not-allowed" || code === "service-not-allowed") note("Microphone access is blocked. Allow it in the browser's site settings, or type instead.");
  else if (code === "network") note("The speech service could not be reached. Check your connection, or type instead.");
  else if (code === "no-speech") { $("#live").textContent = "I didn't hear anything. Press the mic to try again."; }
  else if (code === "bad_key") note("OpenAI rejected the API key for speech-to-text. Check OPENAI_API_KEY in the .env file.");
  else note(`Voice input stopped (${code}).`);
});

$("#mic").onclick = micToggle;
document.addEventListener("keydown", (e) => {
  if (e.target.closest("input,select,textarea,button,summary")) return;
  if (e.code === "Space") { e.preventDefault(); micToggle(); }
  if (e.key === "Escape") stopAll();
});
function stopAll() {
  output.stop();
  if (state.ctl) state.ctl.abort();
  input.cancel();
  $("#mic").dataset.s = "idle";
  idleStatus();
}

// ---------- local commands ----------
function runLocal(cmd) {
  switch (cmd.type) {
    case "apply": return applyPending();
    case "cancel": return cancelPending();
    case "stop": output.stop(); return idleStatus();
    case "repeat": return say(state.lastSpoken || "I haven't said anything yet.");
    case "undo": case "redo": {
      const label = cmd.type === "undo" ? store.undo() : store.redo();
      render();
      const m = label ? `${cmd.type === "undo" ? "Undid" : "Redid"} ${label}.` : `There is nothing to ${cmd.type}.`;
      bubble("t", m, label ? "done" : "");
      return say(m);
    }
    case "mode": {
      setMode(cmd.mode);
      const m = `${cmd.mode[0].toUpperCase() + cmd.mode.slice(1)} mode. ${MODES[cmd.mode]}`;
      bubble("t", m);
      return say(m);
    }
  }
}

// ---------- the agent ----------
async function handle(text, byVoice) {
  userBubble(text, byVoice);
  const cmd = parseLocalCommand(text, { pendingPlan: Boolean(state.pending) });
  if (cmd) { state.tStart = 0; return runLocal(cmd); }
  if (state.pending) cancelPending(true);

  state.busy = true;
  status("thinking", "Thinking...");
  const ctl = (state.ctl = new AbortController());
  // A slow answer gets a short spoken acknowledgment, so silence never feels like a crash.
  const filler = setTimeout(() => { if (state.busy && state.ctl === ctl && !input.listening) say("One moment."); }, 2500);
  const timeout = setTimeout(() => ctl.abort("timeout"), 30000);
  let reply;
  try {
    reply = await askTantra({ text, mode: state.mode, project: store.snapshot(state.selected), history: state.turns.slice(-12), signal: ctl.signal });
  } catch (e) {
    clearTimeout(filler); clearTimeout(timeout);
    state.busy = false;
    if (ctl.signal.aborted && ctl.signal.reason !== "timeout") return idleStatus(); // the user interrupted
    const m = ctl.signal.reason === "timeout"
      ? "The AI model didn't answer within 30 seconds, so I didn't change anything."
      : e.code === "refused" ? "I can't help with that request, so I didn't change anything."
      : e.code === "bad_key" ? "OpenAI rejected the API key, so I didn't change anything. Check OPENAI_API_KEY in the .env file."
      : e.code === "rate_limited" ? "OpenAI says the account is over its rate or credit limit, so I didn't change anything. Try again shortly."
      : "I couldn't get an answer from the AI model, so I didn't change anything.";
    earcons.error();
    bubble("t", m, "err");
    say(m);
    return idleStatus();
  }
  clearTimeout(filler); clearTimeout(timeout);
  state.busy = false;
  if (state.ctl !== ctl) return;

  state.turns.push({ role: "user", content: text }, { role: "assistant", content: reply.display });
  const d = bubble("t", reply.display);
  let plan = state.mode === "assistant" ? null : reply.plan;
  if (!plan) { say(reply.spoken); return idleStatus(); }
  plan.title = String(plan.title || "Edit");

  if (state.mode === "autopilot" && !store.isRisky(plan)) {
    const r = store.runPlan(plan);
    if (r.ok) { render(r.touched); earcons.done(); bubble("t", "Done: " + r.done.join("; ") + ".", "done"); say(reply.spoken); }
    else { earcons.error(); const m = `I couldn't do that: ${r.error}. Nothing changed.`; bubble("t", m, "err"); say(m); }
    return idleStatus();
  }
  const why = state.mode === "autopilot" ? "Autopilot asks before deleting anything." : "Copilot mode asks before changing the project.";
  showPlan(d, plan, why);
  say(state.mode === "autopilot" ? `${plan.title}. This deletes a clip, so say apply or cancel.` : reply.spoken);
}

function showPlan(d, plan, why) {
  const box = document.createElement("div"); box.className = "plan";
  const h = document.createElement("h3"); h.textContent = plan.title;
  const ol = document.createElement("ol");
  for (const s of plan.steps) { const li = document.createElement("li"); li.textContent = String(s.label || s.op); ol.append(li); }
  const p = document.createElement("p"); p.textContent = "Needs your OK: " + why;
  const row = document.createElement("div"); row.className = "tools";
  const a = document.createElement("button"); a.className = "btn pri"; a.textContent = "Apply";
  const c = document.createElement("button"); c.className = "btn"; c.textContent = "Don't apply";
  a.onclick = () => state.pending?.plan === plan && applyPending();
  c.onclick = () => state.pending?.plan === plan && cancelPending();
  row.append(a, c); box.append(h, ol, p, row); d.append(box);
  state.pending = { plan, row, p };
  status("waiting", "Waiting for your OK");
  d.scrollIntoView({ block: "end" });
}
function closePending(text) { state.pending.row.remove(); state.pending.p.textContent = text; state.pending = null; }
function applyPending() {
  if (!state.pending) return;
  const r = store.runPlan(state.pending.plan);
  if (r.ok) {
    closePending("Applied.");
    render(r.touched); earcons.done();
    bubble("t", "Done: " + r.done.join("; ") + ".", "done");
    say("Done. " + r.done.join(". ") + ".");
  } else {
    closePending("Not applied.");
    earcons.error();
    const m = `I couldn't do that: ${r.error}. Nothing changed.`;
    bubble("t", m, "err"); say(m);
  }
  state.turns.push({ role: "user", content: "apply" }, { role: "assistant", content: r.ok ? "Applied: " + r.done.join("; ") : "Failed: " + r.error });
  idleStatus();
}
function cancelPending(silent = false) {
  if (!state.pending) return;
  closePending("Cancelled.");
  state.turns.push({ role: "user", content: "cancel" }, { role: "assistant", content: "Plan cancelled, nothing changed." });
  if (!silent) { bubble("t", "Okay, I left the project as it was."); say("Okay, I left it as it was."); }
  idleStatus();
}

// ---------- buttons, typing, chips ----------
$("#undo").onclick = () => runLocal({ type: "undo" });
$("#redo").onclick = () => runLocal({ type: "redo" });
$("#reset").onclick = () => {
  stopAll();
  store.reset();
  state.turns = []; state.pending = null; state.selected = null;
  $("#log").textContent = "";
  render(); idleStatus(); greet();
};
$("#f").addEventListener("submit", (e) => {
  e.preventDefault();
  const t = $("#q").value.trim(); if (!t) return;
  $("#q").value = "";
  output.stop();
  state.tStart = performance.now();
  handle(t, false);
});
for (const c of CHIPS) {
  const b = document.createElement("button"); b.type = "button"; b.textContent = c;
  b.onclick = () => { output.stop(); state.tStart = performance.now(); handle(c, false); };
  $("#chips").append(b);
}

function greet() {
  bubble("t", "Hi, I'm Tantra. Ask me about this project or tell me what to change. Try \"Trim the opening shot two seconds from the end\".");
}

// ---------- start ----------
setMode("copilot");
render();
greet();
if (!input.supported) {
  $("#mic").hidden = true;
  $("#live").textContent = "This browser can't record voice. Use Chrome or Edge for voice input; you can still type, and replies are spoken.";
}
if (!health) note("The Tantra gateway isn't running. Start everything with `npm run dev`.");
else {
  const brain = health.brain === "openai" ? `Brain: OpenAI ${health.model}` : "Brain: offline demo (no OpenAI key)";
  const voice = ttsEngine === "elevenlabs" ? "Voice: ElevenLabs" : "Voice: browser";
  $("#brain").textContent = `${brain} · ${voice}`;
}
