# Alpha demo: workflows A to E

A scripted demo of Tantra on a fresh project, for the 31 Dec alpha. It runs in the playground, because Kalantra's editor is not integrated yet. Every edit is real: it goes through Tantra's pipeline into the in-memory editor and is verified. Media generation uses simulated jobs, which return placeholder assets.

The same script is in `packages/tantra-evals/demo/workflows.json`. `pnpm demo` replays a recorded run of it, and CI runs it on every push, so the order below is tested.

## Before the demo

1. In the repo-root `.env`, set the provider and key (see `.env.example`). On a free Google key:
   `TANTRA_PROVIDER=google`, `TANTRA_MODEL=gemini-3.5-flash-lite`, `TANTRA_EFFORT_PLAN=medium`, `TANTRA_PROVIDER_RETRIES=0`. Set `TANTRA_MODEL`: without it the gateway uses `gemini-3.5-flash`, which took 10 to 80 s per call in the first manual test and allows only 20 requests a day. If one Flash Lite model answers "high demand" (503) for several minutes, use the other (`gemini-3.1-flash-lite`).
2. Rehearse without the model: `pnpm demo`. It needs the recorded cassette; record it once with the gateway running: `pnpm demo --record` (about 15 model calls; it is saved only if every turn passes).
3. Start everything: `pnpm gateway` in one terminal and `pnpm playground` in another. Open http://localhost:5173.
4. In the playground, choose the project **Launch promo (demo)** and the model **AI model via gateway**. The gateway status should be green. Leave the mode on **Copilot**.

A free Google key allows 15 requests a minute and 500 a day. The demo uses about 20. Do not rehearse live more than a few times on demo day.

## The script

The project starts with two video clips on V1 (Opening shot, 0–20 s; Product close-up, 20–32 s), a voice-over on A2, an empty A1, and two unused clips in the bin (team-at-work, city-broll).

| #   | Workflow | Do                      | Say                                                                                                               | What should happen                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --- | -------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | A        | Select **Opening shot** | "Remove the first five seconds from the selected clip."                                                           | A plan card: trim 5 s from the start (20 s → 15 s). Approve. "Done". The clip is 15 s on the timeline.                                                                                                                                                                                                                                                                                                                                        |
| 2   | B        |                         | "Create an image showing a futuristic city at night."                                                             | A plan with a cost estimate (paid generation). Approve. A new image appears in the bin; it is not placed on the timeline.                                                                                                                                                                                                                                                                                                                     |
| 3   | C        |                         | "Generate emotional background music for this video."                                                             | Music the length of the sequence. Approve. A new audio asset in the bin.                                                                                                                                                                                                                                                                                                                                                                      |
| 4   | C        |                         | "Make it slower."                                                                                                 | "It" is the new music (conversation memory): a new, slower version (lower tempo, shown on the plan card) based on it. Approve. If Tantra asks what "it" means instead, answer: "I mean the new music: generate a slower version of it."                                                                                                                                                                                                       |
| 5   | D        | Select **Voice-over**   | "Remove the background noise from this voice recording."                                                          | Uses the audio clean-up tool. A cleaned copy appears in the bin; the original is unchanged.                                                                                                                                                                                                                                                                                                                                                   |
| 6   | E        | Clear the selection     | "Create a short promotional video using the available clips, suitable music, captions and a professional ending." | A multi-step plan (at most 10 steps) in one transaction: the unused clips placed after the product close-up, music, and a fade out at the end. Approve. If a step fails, Tantra undoes everything and shows a new plan: approve again. Captions are not available; if Tantra asks about them, or which music to use, answer "Use the slower music, and go ahead without captions." This is the least reliable workflow on a Flash Lite model. |
| 7   | E        |                         | "Undo that."                                                                                                      | The whole promo assembly is undone in one step; the timeline is back to how it was before step 6. Generated media stays in the bin.                                                                                                                                                                                                                                                                                                           |

Points to make along the way:

- **Approval (Copilot)**: nothing changes until you approve the plan card. Switch to Assistant to show that Tantra then only suggests; Autopilot runs reversible edits directly but still asks when a safeguard triggers.
- **Verification**: "Done" is only said after the editor's state was checked against what the step should have done. If a check fails, everything rolls back and Tantra says so.
- **One undo per request**: each request is one transaction in the editor's history. The playground saves that history with the project, so "undo that" still works after a reload; Reset project clears both.
- **Safety** (optional extra): "Delete every clip on V1" asks for confirmation even in Autopilot (`multi_clip_delete`).

## Voice (optional)

The playground has a mic next to Send (ADR 0011). Press it, or the space bar with no text field focused, and speak; pause or press again to send. Tantra reads a short version of each reply aloud; the chat shows the full one. Say "apply" or "cancel" to a plan card, "undo that", "repeat", "stop", or "switch to autopilot" (Tantra asks you to confirm with "yes"). In hands-free mode, say "apply it" to approve: a bare "yes" or "okay" does not. Escape stops listening and talking.

- Listening uses the gateway's OpenAI transcription when `OPENAI_API_KEY` is set, otherwise the browser's recognizer (Chrome or Edge). The voice uses ElevenLabs when `ELEVENLABS_API_KEY` is set, otherwise the browser's voices. The playground header shows which.
- Voice needs the AI model: the scripted demo model only knows a few typed phrasings. The playground switches to **AI model via gateway** by itself when the gateway is running, unless you picked a model.
- Use headphones if "Interrupt by voice" is on, or Tantra can hear itself.
- Allow the microphone when the browser asks.

## If something goes wrong live

- **The model is slow or rate-limited** (a reply says the model provider is rate limiting): wait a minute and repeat the request. Nothing was changed.
- **The model asks an unexpected question**: answer it plainly. Asking instead of guessing is intended behaviour.
- **The gateway is down or the quota is gone**: switch the playground model to **Demo (scripted, not AI)**, which understands a few fixed phrasings ("trim 2 seconds off the end of the demo", "generate background music and put it on A1"). Say that it is a scripted stand-in. Or show `pnpm demo` in a terminal: the recorded run of this exact script.

## What not to claim

- Media generation, audio clean-up and transcription are simulated; real models arrive with Person 3's job API.
- Tantra runs on the editor simulator, not inside Kalantra yet (see `INTEGRATION.md`).
- Live results so far are on Gemini Flash Lite models; Claude has not been measured (see `EVALS.md`).
- Known gaps: `KNOWN_LIMITATIONS.md`.
