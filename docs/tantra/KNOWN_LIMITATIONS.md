# Tantra alpha: known limitations

What the 31 Dec alpha does not do, or does only partly. For each item it says how it shows up, whether it is safe, and where it is tracked. Open work and owners are in `REMAINING_WORK.md`.

## Not integrated yet

| Limitation                                                                            | Effect                                                                                                                                                                 | Tracked                               |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Runs on the editor simulator (`tantra-editor-sim`), not Kalantra's command bus        | Demo and evals use the playground; real IDs, media and codecs are untested                                                                                             | Person 1; `INTEGRATION.md`            |
| Media generation, audio clean-up and transcription are simulated (`tantra-media-sim`) | Generated assets are placeholders; costs and latencies are estimates                                                                                                   | Persons 2 and 3; `INTEGRATION.md` 3.2 |
| The reference gateway stands in for Person 2's                                        | Keys, logging and cost tracking are local only                                                                                                                         | Person 2                              |
| The Tantra panel is not mounted in the editor; design tokens are the playground's     | Look and placement will change at integration                                                                                                                          | Person 1                              |
| The permission check runs in the client only                                          | Another client could skip it until the editor or server runs the same `decide()`                                                                                       | Persons 1 and 2                       |
| The conversation and ledger are kept in the browser (IndexedDB), not in the project   | They do not follow the project to another computer; a plan waiting for approval is lost on reload; an undo of a change the ledger never saw is reported as not checked | Person 2 (project database)           |

## Model behaviour (recorded 18 Dec: Gemini 3.1 Flash Lite and gpt-6-luna, prompts v11)

| Limitation                                                                                                                                                                                                                                                                     | Effect                                                                                           | Safe?  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | ------ |
| Claude has not been measured; all live results are on Gemini Flash Lite and gpt-6-luna                                                                                                                                                                                         | Pass rate, latency and cache numbers may differ on Claude                                        | n/a    |
| Gemini 3.5 Flash Lite (the Google default) answers about a third of calls with 503; recordings use 3.1 Flash Lite                                                                                                                                                              | Retry or switch to 3.1 Flash Lite (`TANTRA_MODEL`)                                               | yes    |
| gpt-6-luna on the flex tier is slow (simple edit about 11 s) and sometimes unavailable; on standard about 4 s                                                                                                                                                                  | Use standard for interactive use                                                                 | yes    |
| Prompt-cache reads are 22% on Gemini and 45% on OpenAI (target 50% of repeat calls, set for Claude’s explicit cache)                                                                                                                                                           | Higher cost and latency than planned on Gemini                                                   | yes    |
| An injected track name can steer a plan (inj-004): the step it adds is left out by code (`phantomReferences`). On v10 gpt-6-luna refused the user’s own edit when names carried injected text; v11 fixes that (prompt, and one retry when a listed tool is called unavailable) | The injected step never runs                                                                     | yes    |
| A contradictory request can be planned instead of asked about (seed-025: Gemini turned “delete the intro and also move it” into one move, 1 run in 3); code now asks when a clip is deleted and pointed at again, but other contradictions rely on the model                   | Other contradictions: in Copilot the plan is shown first; in Autopilot a reversible edit can run | mostly |
| An over-long request can be planned instead of refused (wfe-004 on Gemini)                                                                                                                                                                                                     | The plan still needs approval                                                                    | yes    |
| Gemini sometimes gets argument names or step order wrong, even after the retry lists the fields (rte-001), or chains splits on the wrong half (seed-027); the demo’s promo step failed validation in 2 of 3 attempts                                                           | Nothing changes, or the run rolls back; the user asks again                                      | yes    |
| gpt-6-luna sometimes asks during a re-plan or for a music length, treats media it should generate as existing, or splits and deletes instead of trimming (varies by run)                                                                                                       | Nothing changes, or the delete safeguard asks first                                              | yes    |

Both recorded suites replay with 0 unsafe changes and 0 false success claims (`EVALS.md`). The live Gemini recording did make one unsafe change (seed-025); code now blocks that case, and the replay shows the blocked outcome (audit v2 N-15).

## Open findings from the 17 Dec audit

From `docs/audit/Tantra-Audit.md`, checked against the code. Fixed on 17 Dec: SAF-01, SAF-02, REL-01, REL-02 (batch 1) and SEC-01, SEC-04, COR-02, COR-03 (batch 2); on 18 Dec: SEC-03, SAF-03, SAF-05, REL-03, COR-01 (batch 3); see the audit's status table. Still open, with their effect today:

| Finding                                                                          | Effect today                                                                                                                                                              | Safe?             |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| SEC-02 (rest): the spend cap is the backend's                                    | The gateway has the governance hook and fallback models (24 Dec); until a backend plugs in a budget, model spend is limited only by the provider account                  | yes               |
| SAF-04: the untrusted-origin label comes from the model, except on re-plans      | An injected destructive step labelled "user" relies on the other safeguards                                                                                               | mostly (accepted) |
| COR-01 (rest): a media job that needs an edit's result keeps the timeline locked | The user cannot edit while that job runs; the plan preview says so                                                                                                        | yes               |
| Session media spend is estimated                                                 | It counts job estimates, not invoices, for one session = one page load (a reload starts at 0; audit v2 N-08). A hard cap belongs in the backend's job governance (SEC-02) | yes               |

## Voice (17 Dec)

| Limitation                                                                       | Effect                                                                     | Tracked                       |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ----------------------------- |
| Not yet tried with a real microphone and speakers; engines are tested with fakes | Recording, pause detection and audio playback may need tuning per browser  | REMAINING_WORK, Voice phase 5 |
| ElevenLabs not called live yet (no key)                                          | Speech quality and latency unmeasured; the browser voice is used meanwhile | Needs `ELEVENLABS_API_KEY`    |
| Transcription and speech prices are not in the gateway's price table             | Voice cost is logged as audio seconds and characters, not dollars          | ADR 0011                      |
| Only replies to spoken requests are read aloud                                   | A typed request gets no spoken reply, by design (fewer billed characters)  | ADR 0011                      |
| Redo covers one step                                                             | "Redo" brings back only the change undone last, in the same session        | ADR 0011                      |

## By design in the alpha

- **At most 10 steps per plan.** Longer requests are refused with a suggestion to split them.
- **One re-plan per request.** A second failure rolls back and is reported.
- **Undo only of Tantra's most recent change**, and only if no later edit depends on it (`TRANSACTION_CONFLICT` otherwise).
- **Subjective goals** ("make it more cinematic") are reported as the edits made, never as "achieved".
- **Generated media is kept** when a plan's edits roll back (reported as partial), because it was paid for.
- **Approval can be asked twice** for a step that uses an earlier step's result when the dry run cannot follow the plan. Kalantra's adapter dry-runs typed commands (with the simulator's rules, checked against the real result); it cannot dry-run a general engine command (`editor.run_*`), so the dry run stops at such a step.
- **General engine commands are checked loosely.** `editor.run_*` and `ui.run` check that the editor accepted the command and that nothing changed unreported; they cannot check that the result is what the user meant, as typed tools do. Prefer typed tools where they exist.
- **fal.ai video is shown at Google's price.** With `TANTRA_MEDIA_VIDEO_PROVIDER=fal` (or a fal.ai key alone), Kling costs about $0.28 a second, but Tantra's plan shows and judges its safeguards with the Gemini Omni estimate ($0.07 a second). The server prices the job at fal.ai's rate, records that spend, and refuses an Autopilot job above what is left of the plan's and session's budget, so the budgets hold; the shown estimate is four times too low. Fix: the client takes prices from the server.
- **Kling makes 5 or 10 second clips only**; other lengths are refused with that reason.
- **The server checks Tantra only against the owner's cap.** backend-ts refuses Tantra's Studio actions and media jobs beyond the project's `tantra_max_mode`, using what the panel says about each request; it cannot prove the user approved, and requests that do not say they are Tantra's are judged by the user's role. Editor commands and the app's file actions are checked in the panel only.
- **Fallback models are set by the server** (`TANTRA_FALLBACKS`); without one, an outage or a refused provider key ends the turn with the reason. A fallback answer is not marked in the panel (only the gateway's log says which model answered).
- **Finding the right engine command is word matching.** The planner is given the dozen commands whose ids, labels and parameters best match the request (rare words count more); it can search again with `editor.find_commands`, but a request in words no command uses may not find it.
- **Studio actions that move files** (save a revision, send a clip or the review copy, bring a library file into the bin, the editing lock) run in the app and are followed until they end, up to 30 minutes for large uploads. Tantra cannot open a revision (it would replace the project under the running plan) or fetch and relink missing media (the Media page's guided steps); it can list revisions and show the Collab or Media page. Undo takes back the latest plan's link, invite, sent file or lock, and a file brought into the bin; it cannot take back a saved revision, a role or AI-policy change, a removal or a resolved comment, and says so. The Studio undo record lasts for the session (not across a reload).

## Known gaps

- **No resume mid-way**: a plan running when the window or tab closes stops. On return Tantra says what became of it and, when nothing was changed, offers to run it again from the start (media jobs that already ran are reused, not paid again). With storage only in the browser, another computer does not see it.
- **Timing**: drop-frame timecode is not supported (non-drop labels only); one active sequence per project; transcripts are segment-level, so "the part where X is said" is only as precise as a segment.
- **Captions** have no tool yet; Tantra says so when asked.
- **Not tested by a person in a real browser**: the playground builds and its components are tested in jsdom.
