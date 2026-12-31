// Voice input adapters.
//
// Two engines sit behind the same small interface, so the rest of the app never
// changes when you swap one for the other (or add another later):
//   OpenAISpeechInput  records your mic, detects when you stop talking, and sends
//                      the utterance to OpenAI speech-to-text through the gateway.
//                      Most accurate; the default when OPENAI_API_KEY is set.
//   WebSpeechInput     the browser's own recognizer (Chrome/Edge). Shows live
//                      captions while you talk; a fallback with no key.
//
//
//   const input = createSpeechInput({ silenceMs });
//   input.supported            -> boolean
//   input.on("partial", ({text}) => ...)  live guess, replaces the previous one
//   input.on("final",   ({text}) => ...)  settled phrase, append it
//   input.on("turn",    ({text}) => ...)  the user finished speaking: the whole utterance
//   input.on("state",   ({state}) => ...) "listening" | "idle"
//   input.on("speechstart", () => ...)     the user started talking (used for barge-in)
//   input.on("transcribing", () => ...)    audio sent, waiting for the text (OpenAI engine)
//   input.on("level",   ({level}) => ...)  mic loudness 0..1 for a meter (OpenAI engine)
//   input.on("error",   ({code}) => ...)
//   input.start(); input.stop(); input.cancel();
//
// End of turn is decided by a pause after the last words (silenceMs), or when
// the user presses the mic again. Raise silenceMs for people who pause to think.

class Emitter {
  #h = {};
  on(ev, fn) { (this.#h[ev] ||= []).push(fn); return () => (this.#h[ev] = this.#h[ev].filter((f) => f !== fn)); }
  emit(ev, data) { for (const fn of this.#h[ev] || []) fn(data); }
}

export class WebSpeechInput extends Emitter {
  constructor({ lang = "en-US", silenceMs = 1300 } = {}) {
    super();
    const SR = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
    this.supported = Boolean(SR);
    this.silenceMs = silenceMs;
    this.listening = false;
    if (!SR) return;
    const rec = new SR();
    rec.lang = lang;
    rec.continuous = true;      // keep listening through short pauses
    rec.interimResults = true;  // live partial transcript
    rec.maxAlternatives = 1;
    this.rec = rec;
    this.#reset();

    rec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) {
          this.finals = (this.finals + " " + r[0].transcript).trim();
          this.emit("final", { text: r[0].transcript.trim(), confidence: r[0].confidence });
        } else interim += r[0].transcript;
      }
      this.partial = interim.trim();
      if (this.partial) this.emit("partial", { text: this.partial });
      this.#armSilence();
    };
    rec.onerror = (e) => {
      if (e.error === "no-speech" || e.error === "aborted") return;
      this.emit("error", { code: e.error });
    };
    rec.onend = () => {
      // Chrome ends a session on its own after a while; finish the turn with what we have.
      const wasListening = this.listening;
      this.listening = false;
      this.emit("state", { state: "idle" });
      if (wasListening && !this.cancelled) this.#finishTurn();
    };
  }

  #reset() { this.finals = ""; this.partial = ""; this.cancelled = false; clearTimeout(this.timer); }

  #armSilence() {
    clearTimeout(this.timer);
    if (this.silenceMs > 0 && (this.finals || this.partial)) this.timer = setTimeout(() => this.stop(), this.silenceMs);
  }

  #finishTurn() {
    clearTimeout(this.timer);
    const text = (this.finals + " " + this.partial).trim();
    this.finals = this.partial = "";
    if (text) this.emit("turn", { text });
  }

  start() {
    if (!this.rec || this.listening) return;
    this.#reset();
    try {
      this.rec.start();
      this.listening = true;
      this.emit("state", { state: "listening" });
    } catch (e) {
      this.emit("error", { code: e.name || "start-failed" });
    }
  }

  /** Stop and send what was heard. */
  stop() {
    if (!this.rec || !this.listening) return;
    clearTimeout(this.timer);
    this.rec.stop(); // onend finishes the turn after the last words arrive
  }

  /** Stop and throw away what was heard. */
  cancel() {
    if (!this.rec) return;
    this.cancelled = true;
    clearTimeout(this.timer);
    try { this.rec.abort(); } catch {}
  }
}

// ---------------------------------------------------------------------------
// OpenAI engine: record, detect the end of the turn locally, transcribe in the gateway.

const pickMime = () =>
  ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"].find((m) => globalThis.MediaRecorder?.isTypeSupported?.(m)) || "";

export class OpenAISpeechInput extends Emitter {
  constructor({ silenceMs = 1300, endpoint = "/api/stt", noSpeechMs = 8000, maxMs = 60000 } = {}) {
    super();
    this.supported = Boolean(globalThis.navigator?.mediaDevices?.getUserMedia && globalThis.MediaRecorder);
    this.silenceMs = silenceMs;
    this.endpoint = endpoint;
    this.noSpeechMs = noSpeechMs;
    this.maxMs = maxMs;
    this.listening = false;
    this.finals = "";
  }

  async #mic() {
    if (this.stream?.active) return this.stream;
    // Echo cancellation lets you talk over Tantra without it hearing itself.
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    this.ctx ||= new AudioContext();
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.ctx.createMediaStreamSource(this.stream).connect(this.analyser);
    this.buf = new Float32Array(this.analyser.fftSize);
    return this.stream;
  }

  #rms() {
    this.analyser.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (const v of this.buf) sum += v * v;
    return Math.sqrt(sum / this.buf.length);
  }

  async start() {
    if (!this.supported || this.listening) return;
    this.listening = true;
    this.cancelled = false;
    this.emit("state", { state: "listening" });
    let stream;
    try {
      stream = await this.#mic();
      if (this.ctx.state === "suspended") await this.ctx.resume();
    } catch (e) {
      this.listening = false;
      this.emit("state", { state: "idle" });
      this.emit("error", { code: e?.name === "NotAllowedError" ? "not-allowed" : "audio-capture" });
      return;
    }
    if (!this.listening) return; // cancelled while the mic was opening

    const mimeType = pickMime();
    const chunks = [];
    const rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    this.rec = rec;
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = () => this.#finish(new Blob(chunks, { type: rec.mimeType || mimeType || "audio/webm" }));
    rec.start(250);

    // Voice activity detection: learn the room's noise floor, then watch for speech and the pause after it.
    const t0 = performance.now();
    let floor = 0.01, voicedMs = 0, lastVoice = 0;
    this.spoke = false;
    clearInterval(this.vad);
    this.vad = setInterval(() => {
      const now = performance.now(), rms = this.#rms();
      if (now - t0 < 300) floor = Math.max(floor * 0.8 + rms * 0.2, 0.004);
      const thr = Math.max(0.015, floor * 3);
      this.emit("level", { level: Math.min(1, rms / (thr * 4)) });
      if (rms > thr) {
        voicedMs += 50; lastVoice = now;
        if (!this.spoke && voicedMs >= 150) { this.spoke = true; this.emit("speechstart", {}); }
      } else voicedMs = Math.max(0, voicedMs - 25);
      if (this.spoke && this.silenceMs > 0 && now - lastVoice > this.silenceMs) this.stop();
      else if (!this.spoke && now - t0 > this.noSpeechMs) this.cancel();
      else if (now - t0 > this.maxMs) this.stop();
    }, 50);
  }

  /** Stop and send what was heard. */
  stop() {
    if (!this.listening) return;
    clearInterval(this.vad);
    if (this.rec?.state === "recording") this.rec.stop();
    else { this.listening = false; this.emit("state", { state: "idle" }); }
  }

  /** Stop and throw away what was heard. */
  cancel() {
    this.cancelled = true;
    this.stop();
  }

  async #finish(blob) {
    this.listening = false;
    this.emit("level", { level: 0 });
    this.emit("state", { state: "idle" });
    if (this.cancelled || !this.spoke) return;
    this.emit("transcribing", {});
    try {
      const res = await fetch(this.endpoint, { method: "POST", headers: { "content-type": blob.type }, body: blob });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return this.emit("error", { code: body.code || "stt", message: body.error });
      const text = String(body.text || "").trim();
      if (text) this.emit("turn", { text });
      else this.emit("error", { code: "no-speech" });
    } catch {
      this.emit("error", { code: "network" });
    }
  }
}

/** engine: "openai" or "browser" */
export function createSpeechInput({ engine = "browser", ...opts } = {}) {
  if (engine === "openai") {
    const o = new OpenAISpeechInput(opts);
    if (o.supported) return o;
  }
  return new WebSpeechInput(opts);
}
