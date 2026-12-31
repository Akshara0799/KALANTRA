// OpenAI: the brain that answers and plans edits, and the speech-to-text for voice input.
//
// Credential: OPENAI_API_KEY. Models come from .env:
//   OPENAI_MODEL      default gpt-6.2-sol   (gpt-6-luna is faster, gpt-6.3-astra is the most capable)
//   OPENAI_REASONING  default low           (none, minimal, low, medium, high; "off" to not send it)
//   OPENAI_STT_MODEL  default gpt-transcribe
//   OPENAI_STT_LANGUAGE optional, e.g. en, hi, ta (helps accuracy and speed)

import OpenAI, { toFile } from "openai";
import { SYSTEM_PROMPT, userTurn, parseReply, cleanHistory } from "./prompt.js";

const MODEL = process.env.OPENAI_MODEL || "gpt-6.2-sol";
const REASONING = (process.env.OPENAI_REASONING || "low").toLowerCase();
const STT_MODEL = process.env.OPENAI_STT_MODEL || "gpt-transcribe";
const STT_LANGUAGE = process.env.OPENAI_STT_LANGUAGE || undefined;

let client = null;
const openai = () => (client ||= new OpenAI()); // reads OPENAI_API_KEY
let reasoningSupported = REASONING !== "off";

function mapError(e) {
  const status = e?.status;
  if (status === 401 || status === 403) return Object.assign(new Error("OpenAI rejected the API key. Check OPENAI_API_KEY in .env."), { code: "bad_key" });
  if (status === 429) return Object.assign(new Error("OpenAI rate limit or quota reached. Check your OpenAI billing and limits."), { code: "rate_limited" });
  return Object.assign(new Error(e?.message || "OpenAI request failed"), { code: "model_error" });
}

export async function askOpenAI({ text, mode, project, history = [] }) {
  const input = cleanHistory(history).map((m) => ({ role: m.role, content: m.content }));
  input.push({ role: "user", content: userTurn({ mode, project, text }) });

  const req = {
    model: MODEL,
    instructions: SYSTEM_PROMPT,
    input,
    text: { format: { type: "json_object" } }, // the reply is one JSON object
    max_output_tokens: 4000,
  };

  let response;
  try {
    response = await openai().responses.create(reasoningSupported ? { ...req, reasoning: { effort: REASONING } } : req);
  } catch (e) {
    // Some models don't take a reasoning effort: retry once without it and remember.
    if (reasoningSupported && e?.status === 400 && /reasoning/i.test(String(e?.message))) {
      reasoningSupported = false;
      try { response = await openai().responses.create(req); } catch (e2) { throw mapError(e2); }
    } else {
      throw mapError(e);
    }
  }
  if (response.status === "incomplete" && response.incomplete_details?.reason === "content_filter") {
    throw Object.assign(new Error("The model declined this request"), { code: "refused" });
  }
  return parseReply(response.output_text || "");
}

/** Speech to text: one recorded utterance in, plain text out. */
export async function transcribe(buffer, mimeType = "audio/webm") {
  const ext = mimeType.includes("ogg") ? "ogg" : mimeType.includes("mp4") ? "mp4" : mimeType.includes("wav") ? "wav" : "webm";
  try {
    const file = await toFile(buffer, `speech.${ext}`, { type: mimeType });
    const r = await openai().audio.transcriptions.create({
      file,
      model: STT_MODEL,
      ...(STT_LANGUAGE ? { language: STT_LANGUAGE } : {}),
      // A hint with the editor's vocabulary improves recognition of these words.
      prompt: "Video editing commands for Tantra in Kalantra: trim, split, clip, timeline, b-roll, voice-over, close-up, apply, cancel, undo, copilot, autopilot.",
    });
    return String(r.text || "").trim();
  } catch (e) {
    throw mapError(e);
  }
}

export const openaiInfo = { model: MODEL, reasoning: REASONING, sttModel: STT_MODEL };
