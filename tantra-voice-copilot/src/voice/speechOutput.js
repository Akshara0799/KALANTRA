// Voice output adapters.
//
// Two engines behind one small interface (same idea as speechInput.js):
//   ElevenLabsSpeechOutput  natural ElevenLabs voices, streamed through the gateway.
//                           The default when ELEVENLABS_API_KEY is set.
//   WebSpeechOutput         the browser's built-in voices; no key, and the fallback
//                           if ElevenLabs fails mid-reply.
//
//
//   const out = createSpeechOutput();
//   out.voices()                -> [{id, name, lang}]
//   out.speak(text, {voiceId, rate}) -> Promise that resolves when done (or interrupted)
//   out.stop()                  -> stops at once (barge-in)
//   out.on("state", ({state}) => ...)  "speaking" | "idle"
//   out.speaking                -> boolean
//
// Text is spoken sentence by sentence, so the first sentence starts playing
// right away instead of after the whole reply is prepared.

import { sentences } from "./spokenText.js";

class Emitter {
  #h = {};
  on(ev, fn) { (this.#h[ev] ||= []).push(fn); return () => (this.#h[ev] = this.#h[ev].filter((f) => f !== fn)); }
  emit(ev, data) { for (const fn of this.#h[ev] || []) fn(data); }
}

export class WebSpeechOutput extends Emitter {
  constructor() {
    super();
    this.synth = globalThis.speechSynthesis;
    this.supported = Boolean(this.synth && globalThis.SpeechSynthesisUtterance);
    this.speaking = false;
    this.token = 0;
    this._voices = [];
    if (this.supported) {
      const load = () => { this._voices = this.synth.getVoices(); this.emit("voices", this.voices()); };
      load();
      this.synth.addEventListener?.("voiceschanged", load);
    }
  }

  voices() {
    return this._voices
      .filter((v) => /^en/i.test(v.lang))
      .map((v) => ({ id: v.voiceURI, name: v.name, lang: v.lang }));
  }

  #setState(s) {
    const speaking = s === "speaking";
    if (speaking === this.speaking) return;
    this.speaking = speaking;
    this.emit("state", { state: s });
  }

  speak(text, { voiceId = "", rate = 1 } = {}) {
    if (!this.supported) return Promise.resolve();
    this.stop();
    const my = ++this.token;
    const parts = sentences(text);
    if (!parts.length) return Promise.resolve();
    const voice = this._voices.find((v) => v.voiceURI === voiceId);
    return new Promise((resolve) => {
      parts.forEach((part, i) => {
        const u = new SpeechSynthesisUtterance(part);
        u.rate = rate;
        if (voice) u.voice = voice;
        if (i === 0) u.onstart = () => my === this.token && this.#setState("speaking");
        const last = i === parts.length - 1;
        u.onend = () => { if (last && my === this.token) { this.#setState("idle"); resolve(); } };
        u.onerror = () => { if (my === this.token) { this.#setState("idle"); resolve(); } };
        this.synth.speak(u);
      });
    });
  }

  stop() {
    if (!this.supported) return;
    this.token++;
    this.synth.cancel();
    this.#setState("idle");
  }
}

// ---------------------------------------------------------------------------
// ElevenLabs engine.
//
// Smoothness tricks:
//  - the reply is split into sentences; sentence 1 starts playing as soon as its
//    first audio bytes arrive (streamed with MediaSource), while sentence 2 is
//    already being generated;
//  - each request carries the neighbouring sentences (previous_text/next_text)
//    so the intonation flows across sentence boundaries;
//  - stop() aborts every request and the gateway stops the ElevenLabs stream,
//    so a barge-in is instant and no characters are wasted.

const canStream = () => Boolean(globalThis.MediaSource?.isTypeSupported?.("audio/mpeg"));

export class ElevenLabsSpeechOutput extends Emitter {
  constructor({ endpoint = "/api/tts", voicesEndpoint = "/api/voices" } = {}) {
    super();
    this.endpoint = endpoint;
    this.supported = true;
    this.speaking = false;
    this.token = 0;
    this._voices = [];
    this.defaultVoice = "";
    this.fallback = new WebSpeechOutput();
    this.fallback.on("state", (e) => this.#setState(e.state));
    this.audio = new Audio();
    this.audio.preload = "auto";
    fetch(voicesEndpoint).then((r) => r.json()).then((b) => {
      this._voices = (b.voices || []).map((v) => ({ id: v.id, name: v.name, lang: v.lang || "ElevenLabs" }));
      this.defaultVoice = b.defaultVoice || "";
      this.emit("voices", this.voices());
    }).catch(() => {});
  }

  voices() { return this._voices; }

  #setState(s) {
    const speaking = s === "speaking";
    if (speaking === this.speaking) return;
    this.speaking = speaking;
    this.emit("state", { state: s });
  }

  #request(parts, i, opts, signal) {
    return fetch(this.endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: parts[i], voiceId: opts.voiceId || this.defaultVoice, speed: opts.rate,
        previousText: parts.slice(Math.max(0, i - 2), i).join(" "), nextText: parts[i + 1] || "",
      }),
      signal,
    }).then(async (res) => {
      if (!res.ok) { const b = await res.json().catch(() => ({})); throw Object.assign(new Error(b.error || "TTS failed"), { code: b.code }); }
      return res;
    });
  }

  /** Play one streamed MP3 response; resolves when it has finished playing. */
  #play(res, my) {
    const audio = this.audio;
    return new Promise(async (resolve, reject) => {
      const done = () => { audio.onended = audio.onerror = null; resolve(); };
      audio.onended = done;
      audio.onerror = () => reject(new Error("Audio playback failed"));
      try {
        if (canStream()) {
          const ms = new MediaSource();
          audio.src = URL.createObjectURL(ms);
          await new Promise((r) => ms.addEventListener("sourceopen", r, { once: true }));
          const sb = ms.addSourceBuffer("audio/mpeg");
          const reader = res.body.getReader();
          let started = false;
          for (;;) {
            const { done: end, value } = await reader.read();
            if (my !== this.token) { reader.cancel().catch(() => {}); return resolve(); }
            if (end) break;
            sb.appendBuffer(value);
            await new Promise((r) => sb.addEventListener("updateend", r, { once: true }));
            if (!started) { started = true; await audio.play(); this.#setState("speaking"); }
          }
          if (ms.readyState === "open") ms.endOfStream();
          if (!started) resolve();
        } else {
          audio.src = URL.createObjectURL(await res.blob());
          if (my !== this.token) return resolve();
          await audio.play();
          this.#setState("speaking");
        }
      } catch (e) {
        if (my !== this.token) resolve(); else reject(e);
      }
    });
  }

  async speak(text, opts = {}) {
    this.stop();
    const my = ++this.token;
    const parts = sentences(text);
    if (!parts.length) return;
    const ctl = (this.ctl = new AbortController());
    const pending = [];
    const get = (i) => (pending[i] ||= this.#request(parts, i, opts, ctl.signal));
    try {
      for (let i = 0; i < parts.length; i++) {
        const res = await get(i);
        if (i + 1 < parts.length) get(i + 1).catch(() => {}); // generate the next sentence while this one plays
        if (my !== this.token) return;
        await this.#play(res, my);
        if (my !== this.token) return;
      }
      this.#setState("idle");
    } catch (e) {
      if (my !== this.token || e?.name === "AbortError") return;
      // ElevenLabs failed (quota, key, network): finish the reply with the browser voice.
      this.emit("error", { code: e.code || "tts", message: e.message });
      await this.fallback.speak(text, { rate: opts.rate });
    }
  }

  stop() {
    this.token++;
    this.ctl?.abort();
    try { this.audio.pause(); } catch {}
    this.audio.removeAttribute("src");
    this.fallback.stop();
    this.#setState("idle");
  }
}

/** engine: "elevenlabs" or "browser" */
export function createSpeechOutput({ engine = "browser" } = {}) {
  return engine === "elevenlabs" ? new ElevenLabsSpeechOutput() : new WebSpeechOutput();
}
