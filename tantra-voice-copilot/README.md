# Tantra Voice Copilot

Voice input and voice output for **Tantra**, the AI copilot in Kalantra (spec page 14, features KAL-TAN-0771 to 0782). You talk to Tantra, it answers out loud, and it edits the timeline through typed, validated, undoable tools.

It uses two services, and only these two:

- **OpenAI** is the brain (it understands the request, answers, and plans the edits) and also turns your speech into text.
- **ElevenLabs** is the voice, for smooth, natural speech.

It still runs with no keys at all (an offline demo brain plus the browser's own speech), so you can try it before adding them.

## Quick start

Requirements: Node.js 22.9 or newer, and a recent Chrome or Edge.

```bash
npm install
cp .env.example .env     # then put OPENAI_API_KEY and ELEVENLABS_API_KEY in .env
npm run dev
```

Open http://localhost:5173. The header shows `Brain: OpenAI gpt-6.2-sol · Voice: ElevenLabs` when both keys work. Press the mic (or the space bar) and say:

1. "Explain this project"
2. "Trim the opening shot two seconds from the end", then "apply"
3. "Close the gap after the opening shot", then "apply"
4. "Undo", then "redo"
5. "What did I do in this session?"

`npm run dev` starts two processes: the web app (Vite, port 5173) and the Tantra gateway (port 8787). On start, the gateway prints which services it found keys for.

## Keys and settings (`.env`)

| Variable | Default | What it does |
| --- | --- | --- |
| `OPENAI_API_KEY` | | Turns on the OpenAI brain and OpenAI speech-to-text. Create one at platform.openai.com/api-keys |
| `OPENAI_MODEL` | `gpt-6.2-sol` | The brain. `gpt-6-luna` is faster and cheaper; `gpt-6.3-astra` is the strongest but slower |
| `OPENAI_REASONING` | `low` | How long the model thinks. Keep `low` (or `none`) for voice; higher adds delay |
| `OPENAI_STT_MODEL` | `gpt-transcribe` | Speech-to-text model |
| `OPENAI_STT_LANGUAGE` | auto | Language hint such as `en` or `hi` |
| `ELEVENLABS_API_KEY` | | Turns on the ElevenLabs voice. Create one at elevenlabs.io under Developers, API keys |
| `ELEVENLABS_VOICE_ID` | `JBFqnCBsd6RMkjVDRZzb` | Default voice. The voice picker in the app lists every voice in your account |
| `ELEVENLABS_MODEL` | `eleven_v4_turbo` | Lowest delay. `eleven_flash_v2_5` costs less |
| `ELEVENLABS_OUTPUT` | `mp3_44100_128` | Audio format streamed to the browser |

The keys stay in the gateway and are never sent to the browser. The browser only talks to the gateway's `/api/*` routes. If you add only one key, that part uses the real service and the other falls back to the browser. In the app's Voice settings you can also switch Listening or Voice engine back to the browser.

## How it works

```
mic ─► speechInput ─► end of turn (pause) ─► /api/stt (OpenAI gpt-transcribe) ─► local command? ── yes ─► apply / cancel / undo / stop / mode
                                                │ no
                                                ▼
                               gateway /api/tantra ─► OpenAI (or offline)
                                                │  { spoken, display, plan }
                                                ▼
              chat shows `display`   ◄──────────┼──────────►  speechOutput: /api/tts (ElevenLabs, streamed)
                                                ▼
                     plan ─► ProjectStore.runPlan: validate every step, apply to a copy,
                             check for overlaps, then commit with an undo record
```

- **Two texts per reply.** The model returns a short `spoken` line and a full `display` text. Reading a 15-line project overview aloud takes a minute; Tantra says one sentence and shows the rest.
- **Modes.** Assistant never edits. Copilot shows a plan card and waits for "apply" or "cancel" (spoken or clicked). Autopilot applies safe edits directly and still asks before deleting.
- **Instant local commands.** Apply, cancel, stop, repeat, undo, redo and mode switches never wait for the AI.
- **Smooth voice.** The mic detects when you start and stop talking, sends the clip to OpenAI after a configurable pause, and shows a level meter. ElevenLabs streams each sentence as MP3, so playback starts before the whole reply is generated, while the next sentence is generated in the background, with the neighbouring sentences sent along so the intonation flows; pressing the mic while Tantra talks interrupts it at once (barge-in) and drops the pending answer; a spoken "One moment" when the AI is slow; short tones for listening, sent, done and error; spoken errors ("nothing changed") and a 30-second timeout.
- **Safety.** Every edit goes through the typed tool registry, which rejects unknown clips, impossible trims and overlaps, and rolls back the whole plan if any step fails. Clip and file names are passed as data, never as instructions.

## Project layout

| Path | What it is |
| --- | --- |
| `src/main.js` | Wires voice, agent and tools to the UI |
| `src/voice/speechInput.js` | Speech-to-text: OpenAI (records, detects pauses, uploads) or the browser |
| `src/voice/speechOutput.js` | Text-to-speech: ElevenLabs (streamed, prefetched) or the browser |
| `src/voice/spokenText.js` | Makes text sound natural: strips markdown and ids, reads units |
| `src/voice/localCommands.js` | Instant commands handled without the AI |
| `src/voice/earcons.js` | Short status tones |
| `src/agent/tantraClient.js` | Calls the gateway |
| `src/project/toolRegistry.js` | Typed tools, atomic plans, undo/redo, audit history |
| `src/project/demoProject.js` | The "Launch promo" demo project |
| `gateway/server.js` | HTTP gateway; keeps keys off the browser |
| `gateway/openai.js` | OpenAI brain (Responses API) and speech-to-text |
| `gateway/elevenlabs.js` | ElevenLabs streaming voice and voice list |
| `gateway/offline.js` | Rule-based demo brain, no key needed |
| `gateway/prompt.js` | Tantra's instructions and reply parser |
| `tests/` | `npm test`: tool registry, voice text, local commands, offline brain |

## Gateway routes

| Route | What it does |
| --- | --- |
| `GET /api/health` | Which services are configured (`brain`, `stt`, `tts`, models) |
| `POST /api/tantra` | `{ text, mode, project, history }` to `{ spoken, display, plan }` |
| `POST /api/stt` | Raw audio body (webm/ogg/mp4) to `{ text }` |
| `POST /api/tts` | `{ text, voiceId, speed, previousText, nextText }` to a streamed MP3 |
| `GET /api/voices` | Your ElevenLabs voices |

## Wiring into Kalantra

Replace `ProjectStore` with Kalantra's real project model and route each `op` to the editor's typed command API (ENG-026), its permission engine (ENG-027) and its verification and rollback (ENG-028). Keep the same plan shape, and the voice layer works unchanged.

## Known limits

- Voice input needs microphone access; Chrome, Edge and recent Safari and Firefox can all record. If a browser can't, you can still type.
- Without headphones, keep "Interrupt by voice" off, or Tantra can hear itself. Pressing the mic or space bar always interrupts.
- If ElevenLabs fails for a reply (quota, key, network), that reply is spoken with the browser voice and a note says why.
- The offline brain (no OpenAI key) handles the demo commands only.
