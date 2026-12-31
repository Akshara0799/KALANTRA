// ElevenLabs: Tantra's speaking voice.
//
// Credential: ELEVENLABS_API_KEY. Settings from .env:
//   ELEVENLABS_VOICE_ID  default JBFqnCBsd6RMkjVDRZzb (pick any voice from your ElevenLabs library)
//   ELEVENLABS_MODEL     default eleven_v4_turbo (about 100 ms; eleven_flash_v2_5 is cheaper per character)
//   ELEVENLABS_OUTPUT    default mp3_44100_128

const BASE = process.env.ELEVENLABS_BASE_URL || "https://api.elevenlabs.io";
const KEY = () => process.env.ELEVENLABS_API_KEY;
export const VOICE_ID = process.env.ELEVENLABS_VOICE_ID || "JBFqnCBsd6RMkjVDRZzb";
const MODEL = process.env.ELEVENLABS_MODEL || "eleven_v4_turbo";
const OUTPUT = process.env.ELEVENLABS_OUTPUT || "mp3_44100_128";

function fail(status, detail) {
  const code = status === 401 || status === 403 ? "bad_key" : status === 429 ? "rate_limited" : "tts_error";
  const msg = code === "bad_key" ? "ElevenLabs rejected the API key. Check ELEVENLABS_API_KEY in .env."
    : code === "rate_limited" ? "ElevenLabs rate limit or character quota reached."
    : `ElevenLabs error ${status}: ${String(detail).slice(0, 200)}`;
  return Object.assign(new Error(msg), { code, status: 502 });
}

/**
 * Start streaming speech for one sentence. Returns the fetch Response, whose body
 * is MP3 audio arriving as it is generated, so playback can start almost at once.
 * previous/next text let ElevenLabs keep the intonation smooth across sentences.
 */
export async function streamSpeech({ text, voiceId, speed, previousText, nextText, signal }) {
  const id = /^[A-Za-z0-9]{8,40}$/.test(voiceId || "") ? voiceId : VOICE_ID;
  const res = await fetch(`${BASE}/v1/text-to-speech/${id}/stream?output_format=${OUTPUT}`, {
    method: "POST",
    headers: { "xi-api-key": KEY(), "content-type": "application/json", accept: "audio/mpeg" },
    body: JSON.stringify({
      text,
      model_id: MODEL,
      ...(previousText ? { previous_text: previousText } : {}),
      ...(nextText ? { next_text: nextText } : {}),
      voice_settings: { stability: 0.5, similarity_boost: 0.75, speed: Math.min(1.2, Math.max(0.7, Number(speed) || 1)) },
    }),
    signal,
  });
  if (!res.ok) throw fail(res.status, await res.text().catch(() => ""));
  return res;
}

/** The voices in the account's ElevenLabs library, for the voice picker. */
export async function listVoices() {
  const res = await fetch(`${BASE}/v1/voices`, { headers: { "xi-api-key": KEY() } });
  if (!res.ok) throw fail(res.status, await res.text().catch(() => ""));
  const body = await res.json();
  return (body.voices || []).map((v) => ({ id: v.voice_id, name: v.name, lang: v.labels?.accent || "" }));
}

export const elevenInfo = { ttsModel: MODEL, voiceId: VOICE_ID };
