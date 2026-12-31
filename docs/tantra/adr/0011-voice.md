# ADR 0011: Voice is an input and output layer over the same Tantra session

- Status: Accepted (2026-12-17)
- Source: the `VOICE` branch (Akshara, commit `67a9f43`, "Add Tantra voice copilot"), merged into this architecture rather than as a separate app.

## Context

Spec page 14 (KAL-TAN-0771 to 0782) asks for voice: talk to Tantra, hear it answer, approve edits by voice. The `VOICE` branch built this as a standalone app, `tantra-voice-copilot/`, with:

- a voice layer: microphone recording with end-of-turn detection, OpenAI speech to text, ElevenLabs speech streamed sentence by sentence, barge-in, instant spoken commands, status tones, and browser speech as a fallback;
- a second Tantra: its own OpenAI "brain" and prompt, its own tool registry and undo, its own demo project and gateway.

The second part duplicates `tantra-core` without its safeguards, verification against the editor, ledger or evals.

## Decision

Voice changes only how the user talks to Tantra. Every spoken request goes through the same `TantraSession` as a typed one: understanding, resolution, planning, validation, permissions, approval, execution, verification and the deterministic report.

1. **Gateway (phase 1, done).** Voice routes in the reference gateway, typed in `tantra-contracts/src/voice.ts`: `GET /v1/voice/status`, `POST /v1/voice/transcribe`, `POST /v1/voice/speech`, `GET /v1/voice/voices`. Keys stay on the server.
   - Speech to text through the AI SDK's `transcribe` (OpenAI `gpt-transcribe` by default, with a vocabulary hint and an optional language), so the provider can change like the model routes.
   - Text to speech through ElevenLabs' **HTTP streaming endpoint**, one sentence per request with the neighbouring sentences for intonation. The AI SDK's ElevenLabs provider streams speech only over a WebSocket that authenticates with a header, and Node's built-in WebSocket cannot send headers, so it would need an extra `ws` dependency and could only be tested with mocks.
   - Each direction is on when its key is set (`OPENAI_API_KEY`, `ELEVENLABS_API_KEY`) and otherwise answers `NOT_CONFIGURED`, so the client uses the browser's own speech.
2. **`packages/tantra-voice` (phase 2).** Framework-free TypeScript ports of the branch's speech input and output engines, spoken-text cleanup, status tones, and a controller that drives a `TantraSession`: a turn timeout cancels an answer still being prepared (never an executing plan, which gets "Still working on it" instead; audit v2 N-03), barge-in stops speech and aborts its request, "one moment" when a reply is slow.
3. **Core (phase 3).** Spoken replies are built in code from what Tantra already reports (a sentence or two; plan cards read as their steps and "say apply or cancel"), with no extra model call and no prompt change. Approve, reject and undo words are shared with the typed path in `preRoute`; voice-only commands (stop, repeat, mode switches) live in `tantra-voice`.
4. **UI (phase 4).** A mic button, live caption and level meter in the Composer, voice settings, and a `useVoice()` hook in `tantra-ui`; enabled in the playground.
5. **Kalantra's panel (24 Dec).** The same voice controller in `apps/tantra-kalantra` (web app and desktop web view): the mic button, gateway transcription when the gateway has it, else the browser's; replies to spoken requests read aloud (ElevenLabs when its key is set, else the browser voice). The header says which engines are in use. Tested on the Windows desktop with Chromium's fake microphone (`KALANTRA_TANTRA_BROWSER_ARGS`, `scripts/voice-live.ts`): "How long is the current timeline?" was transcribed by OpenAI, answered ("The current timeline is 32 seconds long.") and read aloud. The fake microphone reads as silence through voice processing, so that test asks for the raw stream; a real microphone, and the web view's microphone permission prompt, are checked by hand.

Not brought over: the branch's model brain, prompt and offline brain, `ProjectStore` and its tool registry, its demo project (the same "Launch promo" project exists as a fixture), its client, app shell and npm lockfile.

6. **Redo (31 Dec).** "Redo that", typed or spoken, brings back the change Tantra undid last (`EditorPort.redo`, optional). It makes no model call and asks for no new approval, because it is the same change the user approved before; Assistant mode refuses it, and so does any edit made since the undo. What an undo took back on Kalantra Studio stays taken back.

## Consequences

- One pipeline: voice gets the safeguards, verification, evals and providers that typed requests have, and the playground's scripted model covers the offline case.
- Cost stays small: only short spoken lines are sent to ElevenLabs (billed per character), each request is capped at 1,000 characters, recordings at 8 MB, a recording too short for a word is not sent, and barge-in aborts the upstream request.
- Transcription and speech prices are not in the gateway's price table yet, so their cost is logged as characters and audio seconds, not dollars.
- Voice routes are behind the same access control as the model route (loopback by default, optional token, rate limit; audit SEC-01, fixed 17 Dec).
