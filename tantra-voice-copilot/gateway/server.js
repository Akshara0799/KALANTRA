// Tantra gateway: the only part that talks to OpenAI and ElevenLabs.
// API keys stay on this server and never reach the browser.
//
//   GET  /api/health   which services are configured
//   POST /api/tantra   { text, mode, project, history } -> { spoken, display, plan }   (OpenAI)
//   POST /api/stt      raw recorded audio -> { text }                                (OpenAI speech-to-text)
//   POST /api/tts      { text, voiceId, speed, previousText, nextText } -> MP3 stream   (ElevenLabs)
//   GET  /api/voices   ElevenLabs voices for the picker

import http from "node:http";
import { Readable } from "node:stream";
import { askOffline } from "./offline.js";

const PORT = Number(process.env.GATEWAY_PORT || 8787);
const HAS_OPENAI = Boolean(process.env.OPENAI_API_KEY);
const HAS_ELEVEN = Boolean(process.env.ELEVENLABS_API_KEY);
const MODES = new Set(["assistant", "copilot", "autopilot"]);

const openai = HAS_OPENAI ? await import("./openai.js") : null;
const eleven = HAS_ELEVEN ? await import("./elevenlabs.js") : null;

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function readBody(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > max) { reject(Object.assign(new Error("Request too large"), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
async function readJson(req) {
  const buf = await readBody(req, 512 * 1024);
  try { return JSON.parse(buf.toString("utf8") || "{}"); } catch { throw Object.assign(new Error("Body is not JSON"), { status: 400 }); }
}

function fail(res, e, t0) {
  const status = e.status && e.status < 500 ? e.status : 502;
  console.error(`[tantra] error after ${Math.round(performance.now() - t0)} ms:`, e.message);
  if (!res.headersSent) send(res, status, { error: e.message || "Request failed", code: e.code || "error" });
  else res.destroy();
}

const routes = {
  "GET /api/health": async (req, res) => send(res, 200, {
    ok: true,
    brain: HAS_OPENAI ? "openai" : "offline",
    stt: HAS_OPENAI ? "openai" : "browser",
    tts: HAS_ELEVEN ? "elevenlabs" : "browser",
    ...(openai ? openai.openaiInfo : {}),
    ...(eleven ? eleven.elevenInfo : {}),
  }),

  "POST /api/tantra": async (req, res, t0) => {
    const body = await readJson(req);
    const text = String(body.text || "").trim().slice(0, 2000);
    const mode = MODES.has(body.mode) ? body.mode : "copilot";
    const project = body.project;
    if (!text) return send(res, 400, { error: "Say something first", code: "empty" });
    if (!project || !Array.isArray(project.tracks)) return send(res, 400, { error: "Missing project data", code: "bad_project" });
    const history = Array.isArray(body.history) ? body.history : [];
    const reply = openai ? await openai.askOpenAI({ text, mode, project, history }) : askOffline({ text, mode, project });
    if (mode === "assistant") reply.plan = null; // Assistant mode never edits, whatever the model says.
    console.log(`[tantra] ${openai ? "openai" : "offline"} ${mode} ${Math.round(performance.now() - t0)} ms: ${JSON.stringify(text).slice(0, 80)}`);
    send(res, 200, { ...reply, provider: openai ? "openai" : "offline" });
  },

  "POST /api/stt": async (req, res, t0) => {
    if (!openai) return send(res, 503, { error: "Set OPENAI_API_KEY to use OpenAI speech-to-text", code: "not_configured" });
    const audio = await readBody(req, 15 * 1024 * 1024);
    if (audio.length < 1000) return send(res, 200, { text: "" }); // too short to hold speech
    const text = await openai.transcribe(audio, String(req.headers["content-type"] || "audio/webm"));
    console.log(`[tantra] stt ${Math.round(performance.now() - t0)} ms: ${JSON.stringify(text).slice(0, 80)}`);
    send(res, 200, { text });
  },

  "POST /api/tts": async (req, res, t0) => {
    if (!eleven) return send(res, 503, { error: "Set ELEVENLABS_API_KEY to use ElevenLabs voices", code: "not_configured" });
    const b = await readJson(req);
    const text = String(b.text || "").trim().slice(0, 1000);
    if (!text) return send(res, 400, { error: "No text", code: "empty" });
    const ctl = new AbortController();
    res.on("close", () => ctl.abort()); // the browser stopped listening (barge-in): stop paying for audio
    const upstream = await eleven.streamSpeech({
      text, voiceId: b.voiceId, speed: b.speed, previousText: b.previousText, nextText: b.nextText, signal: ctl.signal,
    });
    res.writeHead(200, { "content-type": "audio/mpeg", "cache-control": "no-store" });
    Readable.fromWeb(upstream.body).on("error", () => res.destroy()).pipe(res);
    console.log(`[tantra] tts first byte ${Math.round(performance.now() - t0)} ms: ${JSON.stringify(text).slice(0, 60)}`);
  },

  "GET /api/voices": async (req, res) => {
    if (!eleven) return send(res, 200, { voices: [] });
    send(res, 200, { voices: await eleven.listVoices(), defaultVoice: eleven.VOICE_ID });
  },
};

const server = http.createServer(async (req, res) => {
  const t0 = performance.now();
  const route = routes[`${req.method} ${req.url.split("?")[0]}`];
  if (!route) return send(res, 404, { error: "Not found" });
  try { await route(req, res, t0); } catch (e) { fail(res, e, t0); }
});

server.listen(PORT, () => {
  console.log(`[tantra] gateway on http://localhost:${PORT}`);
  console.log(`[tantra] brain + speech-to-text: ${HAS_OPENAI ? `OpenAI (${openai.openaiInfo.model}, ${openai.openaiInfo.sttModel})` : "offline demo brain + browser speech (set OPENAI_API_KEY)"}`);
  console.log(`[tantra] voice: ${HAS_ELEVEN ? `ElevenLabs (${eleven.elevenInfo.ttsModel})` : "browser voice (set ELEVENLABS_API_KEY)"}`);
});
