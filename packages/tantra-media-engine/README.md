# `@kalantra/tantra-media-engine` (Person 3 — Generative Media & Audio)

Production `MediaToolsPort` implementation for Kalantra, built to satisfy `@kalantra/tantra-contracts` (`jobs.ts`), `@kalantra/tantra-conformance` (`mediaToolsPortChecks`), and `docs/tantra/INTEGRATION.md` §4.

## 1. Capability & Provider Matrix

| Capability               | Job Kind / Module                               | Provider(s) & Model(s)                                                                               | Typical Latency | Est. Cost (USD)                                       | Notes / Limitations                                                                                                                                    |
| :----------------------- | :---------------------------------------------- | :--------------------------------------------------------------------------------------------------- | :-------------- | :---------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Image Generation**     | `image.generate` (`providers/image.ts`)         | Google `imagen-3.0-generate-002` (fallback `gemini-2.5-flash-image`), or OpenAI `dall-e-3`           | 5–15 s          | \$0.04 / image                                        | Supports `16:9`, `9:16`, `1:1`, `4:3`, `21:9` and `count` 1–4.                                                                                         |
| **Video Generation**     | `providers/video.ts` (`generateVideo`)          | Google `gemini-omni-1.2-flash` (Interactions API), else `veo-2.0-generate-001`                       | 30–120 s        | ~\$0.07 / s at 720p                                   | 3–15 s clips with Omni (`16:9` or `9:16`); the Veo fallback makes 5–8 s and refuses other lengths. `video.generate` in `tantra-contracts/src/jobs.ts`. |
| **Music Generation**     | `music.generate` (`providers/music.ts`)         | ElevenLabs `eleven_music_v1` + FFmpeg normalization                                                  | 10–30 s         | \$0.10 / 30 s                                         | Output is normalized to 48 kHz stereo WAV and trimmed/looped to exact `durationMs` (±0.5 s).                                                           |
| **Audio Cleanup**        | `audio.cleanup` (`providers/audio-cleanup.ts`)  | Local FFmpeg DSP (`afftdn`, `highpass`, `lowpass`, `loudnorm`) + ElevenLabs `eleven_audio_isolation` | 2–15 s          | \$0.00 (FFmpeg) / \$0.02 (with AI speech enhancement) | Non-destructive: always creates a new `.wav` with `origin: "processed"` and `derivedFromAssetId`.                                                      |
| **Speech Transcription** | `speech.transcribe` (`providers/transcribe.ts`) | OpenAI `whisper-1` or ElevenLabs `scribe_v1` + FFmpeg audio extraction                               | 3–15 s          | \$0.01 / job                                          | Extracts 16 kHz mono `.mp3` from video containers automatically; returns integer-ms segments.                                                          |

## 2. Answers to `INTEGRATION.md` §4 Questions

1. **Alpha deliverables & providers:** All 4 Alpha jobs (`image.generate`, `music.generate`, `audio.cleanup`, `speech.transcribe`) are implemented and pass `mediaToolsPortChecks`, plus `video.generate` is ready in `providers/video.ts`.
2. **Latency & cost:** See table above (`ENGINE_COST_USD` in `src/types.ts`).
3. **Pre-run cost estimation:** Yes — `ENGINE_COST_USD[request.kind](request)` computes the estimate before execution and enforces `request.maxCostUsd` (rejecting with `BUDGET_EXCEEDED`).
4. **Word-level timestamps:** Segment-level integer-ms timestamps are returned by default; word-level timestamps are supported by both OpenAI Whisper (`timestamp_granularities[]=word`) and ElevenLabs Scribe (`words[]`).

## 3. Responsible Use & Licensing (Work Division §4.9)

- All generated/processed assets record `provenance` (`provider`, `model`, `jobId`, `prompt`, `inputAssetIds`, `createdAt`, `costUsd`).
- Source assets are never mutated or overwritten.
- API keys (`GOOGLE_GENERATIVE_AI_API_KEY`, `OPENAI_API_KEY`, `ELEVENLABS_API_KEY`) are read only on the server from `.env` and never exposed to the browser.

## 4. Testing

```powershell
# Run conformance & unit tests (mocked HTTP/FFmpeg, zero API spend)
pnpm test packages/tantra-media-engine/src/media-engine.test.ts

# Run the live Person 3 Workbench + Tantra UI
pnpm gateway
pnpm --filter @kalantra/tantra-media-workbench dev
pnpm --filter @kalantra/tantra-media-workbench ui
```
