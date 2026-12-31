# Tantra integration proposal (v0.1)

For: Person 1 (editor), Person 2 (backend, APIs, gateway), Person 3 (generative media and audio).
From: Person 4 (Tantra). Status: **proposal for review**, 2026-12-12.

**Update 18 Dec: contracts 0.2.0.** A new policy action class `paid_processing`, request size limits for the model gateway, voice contracts, and a rule that the project context never goes to a provider as a system message. Details and who must act: `CONTRACTS.md`, "Changes in 0.2.0".

This is what Tantra needs from each of your systems and what it gives back. Every item is a concrete proposal with a default. If you agree, nothing needs to happen; if you don't, say what you'd change. The source of truth is the Zod code in `packages/tantra-contracts/src`; the same contracts as JSON Schema are in `packages/tantra-contracts/schemas/` (regenerate with `pnpm schemas`).

Proposed: a 30-minute contract review this week, then contracts are versioned (`0.x` = may change with notice; breaking changes announced in the team channel and bumped).

---

## 0. Getting the packages

Two ways, both supported (audit DEP-05):

- **Inside one monorepo** (recommended while we integrate): add this repo's `packages/*` to the workspace. Every package exports its TypeScript source, which Vite, tsx and vitest read directly.
- **As installable packages** (plain Node, another bundler, a separate repo): `pnpm build:packages` builds each package into `dist/` (ES modules plus `.d.ts` declarations); `pnpm pack` in a package directory makes a tarball whose exports point at `dist/`. The packages are private (`0.1.0`, not published): install the tarballs together, with overrides so their `@kalantra/*` dependencies point at each other's tarballs. `pnpm check:packages` does exactly this in a throwaway project and runs a real edit through them in plain Node, then type-checks a consumer with `moduleResolution: "nodenext"`; CI runs it on every push.

Built packages: contracts, core, tools, editor-sim, media-sim, media-client, model-client, voice, ui (with `tantra.css`), conformance, and the reference gateway (`@kalantra/tantra-gateway` for `createGateway`, `@kalantra/tantra-gateway/server` or `pnpm --filter @kalantra/tantra-gateway start:dist` to run it). The UI's Tailwind classes are in its built JavaScript as well as its source; point Tailwind's content paths at either.

## 1. Ground rules that affect everyone

| Rule                                                                                                                                                          | What it means for you                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Time is integer frames** on the sequence rate, rate as a fraction (`{num: 30000, den: 1001}` for 29.97). No float seconds in contracts (ENG-009, ADR 0008). | Positions/durations you send or accept are integers. Use `secondsToFrames` / `framesToSeconds` / `formatTimecode` from `tantra-contracts/src/time.ts` so rounding is identical everywhere. |
| **IDs are stable opaque strings** owned by the system that creates them (ENG-004).                                                                            | They must survive save/reopen, rename, relink and proxy swaps. Tantra never invents them.                                                                                                  |
| **One error vocabulary**: `TantraError { code, message, retryable, details? }`, codes in `errors.ts`.                                                         | Return these instead of free-text errors, so Tantra can decide to retry, re-plan, ask the user or stop.                                                                                    |
| **Tantra uses the same command API as the UI** (Work Division 2.9, Rule 5).                                                                                   | No Tantra-only editing paths in the editor.                                                                                                                                                |
| **Text from users, files and providers is untrusted** (names, labels, transcripts, metadata).                                                                 | Pass it through unchanged; Tantra fences it in prompts. Don't merge it into fields Tantra treats as instructions.                                                                          |

---

## 2. Person 1: editor

### 2.1 Read the project: `ProjectSnapshot` (`snapshot.ts`)

Tantra calls `getSnapshot()` before understanding a request and after every step it executes. Proposed content:

- `revision`: integer that increments on every committed change and never goes down. Inside an open transaction it stays at the value the transaction started from; commit raises it, rollback leaves it (checked by `editor.revision-monotonic`). **New, important**: Tantra uses it to detect that the user edited while a plan was waiting for approval.
- `sequence`: rate, size, `durationFrames`, tracks (`locked`, `muted`, `hidden`), clips (`startFrame`, `durationFrames`, `sourceInFrame`, `speed`, `volumePercent`, `muted`, effects, transitions, `label`).
- `assets`: media type, origin (`imported` / `generated` / `processed`), status, duration as `RationalTime`, transcript if any, provenance for generated media.
- `selection` (clips, tracks, media-bin assets, in/out marks) and `playheadFrame`. Tantra needs both to resolve "this clip" and "here".
- `capabilities.tools`: tool names currently available. Tantra never plans a tool that is not listed.
- `recentActions`: last ~20 operations, manual and Tantra, with their `txId`.

Questions:

1. Clip volume as `volumePercent` (0-200, 100 = unity) or in dB? Proposal: percent in the contract, editor converts.
2. Is one active sequence per snapshot enough for the alpha? Proposal: yes.

### 2.2 Change the project: `EditorCommand` + transactions (`command.ts`)

Alpha commands, all in frames: `clip.trim`, `clip.split`, `clip.move`, `clip.delete`, `clip.set_volume`, `clip.insert`, `transition.apply`, `title.add`.

Each returns `CommandResult { status: success | failed | partial, revision, changes, error? }`, where `changes` lists clips created/modified/deleted and assets created.

Transactions (ENG-011), as in `tantra-core/src/ports/editor.ts`:

- `beginTransaction({label, origin: "tantra"})`, `execute(txId, command)`, `commit(txId)`, `rollback(txId)`.
- **A whole Tantra plan is one transaction, so one Ctrl+Z.** Inside an open transaction, `getSnapshot()` returns the in-progress state, so Tantra can verify each step before committing.
- `rollback` restores the exact pre-transaction state.
- `undo(txId)` undoes a committed Tantra transaction; if later edits depend on it, reject with `TRANSACTION_CONFLICT` rather than guessing.
- While a Tantra transaction is open, user edits should either queue or cause the transaction to fail with `TRANSACTION_CONFLICT`. Your choice; please tell us which.

### 2.3 Events

`subscribe()` with `project.changed`, `transaction.finished`, `selection.changed`, `project.closed` (`events.ts`). Tantra listens from the moment a session is created until `session.dispose()` (audit INT-02): a `project.changed` from the user marks a plan waiting for approval (the card says approving checks it again: when the edit touched nothing the plan depends on (its clips, every clip on their tracks, the tracks it names and their lock, mute and visibility, its assets, the frame rate) and the policy asks for nothing more, the plan runs as approved; otherwise it is re-planned against the current project, and Copilot shows the new plan before anything changes) and drops deleted clips from the conversation focus; `project.closed` stops the running turn and drops the waiting plan.

### 2.4 UI integration

Tantra ships a React panel (`packages/tantra-ui`). To mount it:

```tsx
import { TantraPanel } from "@kalantra/tantra-ui";
import "@kalantra/tantra-ui/tantra.css";

<TantraPanel session={session} onHighlightClips={(ids) => editor.flash(ids)} />;
```

- Add `packages/tantra-ui/src` to Tailwind's content paths (v3) or an `@source` line (v4).
- Map your design tokens onto the `--tantra-*` CSS variables in `tantra.css`.
- `useTantra(session)` gives state and actions if you prefer your own visuals.
- The panel's History button lists Tantra's changes (`session.changeHistory()`, read from the action ledger: applied, undone, not applied), with Undo on the newest applied one. `<HistoryList>` is exported separately if you want it elsewhere, e.g. next to the editor's own undo history.
- React 18.2+ is required (peer dependency).

**Until your API exists**, Tantra builds against `tantra-editor-sim`, an in-memory editor that implements this exact contract. Its editing semantics (trim, split, insert, overwrite, ripple, transitions, undo) are in `packages/tantra-editor-sim/src/apply.ts`; the open choices are listed in `REMAINING_WORK.md` under "Decisions made in Phase 1".

### 2.5 Proving your adapter: conformance checks

`packages/tantra-conformance` lists the guarantees Tantra relies on as runnable checks. The simulator passes all of them; please run them against your `EditorPort` adapter:

```ts
import { editorPortChecks } from "@kalantra/tantra-conformance";

// Load the given project into a fresh editor (any IDs you like) and return the port.
for (const check of editorPortChecks((project) => loadIntoKalantra(project))) {
  it(`${check.id}: ${check.requirement}`, () => check.run());
}
```

The checks: snapshot matches the contract; a committed trim is exact to the frame and reported as a modified clip; the in-transaction snapshot shows uncommitted changes; rollback restores the exact project and revision; the revision never goes down; one transaction is one undo step; a failed command returns a typed error instead of throwing; locked tracks reject commands; a closed transaction rejects; undoing a transaction that a later edit depends on rejects with `TRANSACTION_CONFLICT`; events arrive on commit and stop after unsubscribe. Checks find clips by label, so your adapter may assign its own IDs.

### 2.6 The Kalantra adapter (integration branch)

`packages/tantra-editor-kalantra` implements `EditorPort` over the engine's own commands, through `window.kalantra.execute` in the web app. It uses the engine changes E1-E3 below when the engine has them and works without them on an older engine.

**Status (23 Dec).** On the real web build (`cargo xtask web --dev`, which now also packages the panel), in headless Chrome:

- the 11 conformance checks pass (they also pass on `FakeKalantraEngine`, the unit tests' model of the engine, with and without E1);
- DEMO.md workflows A to E pass with the AI model (OpenAI `gpt-6-luna`, flex tier) through the docked panel: trim, image, music, a slower version of "it", audio clean-up, the promo assembly as one transaction, and its undo in one step; then Assistant mode (only suggests) and Autopilot (applies a trim by itself, still asks before deleting every clip on V1). Each step is checked in the engine (`scripts/workflows.ts`). Media jobs were simulated in the page (placeholder files in the bin) for these runs.
- `scripts/panel-smoke.ts --model gateway`: a two-step plan, a locked track refused with the reason, and an injected engine failure (reported, nothing changed).

**Desktop (Windows):** the same panel runs in a web view beside the desktop editor (ADR 0012); the conformance checks, the panel test and workflows A to E pass there too (`--attach <port>`).

main's earlier Tantra (the `kalantra.tantra.*` commands, the egui Tantra page and the page script's assistant) has been removed on this branch.

To run them: `pnpm --filter @kalantra/tantra-kalantra build`, `cargo xtask web --dev --serve 8766` (or `node apps/tantra-kalantra/serve.mjs`), the gateway with `TANTRA_ALLOWED_ORIGINS=http://127.0.0.1:8766`, then `pnpm exec tsx packages/tantra-editor-kalantra/scripts/conformance-browser.ts`, `panel-smoke.ts [--model gateway]` and `workflows.ts`.

**Transactions.** With E1, a plan runs between `history.begin` and `history.commit`, so it is one step in the editor's own Edit > Undo, under the plan's label; each command runs after `history.savepoint`, and one that fails or is not exactly what was asked is rolled back to it alone. Without E1 the adapter emulates transactions with the undo history (counts the undo steps each command adds; rollback undoes them and clears redo). Either way rollback is exact (the engine keeps a whole-project copy per step), and Tantra's revision is the engine's minus an offset: held during a transaction, unchanged by rollback, never lower.

**Events.** With E2 the adapter looks for the user's changes when the page sends `kalantra:changed`, and reports a new `documentEpoch` as `project.closed`; without it, it polls every second.

**Real media jobs (24 Dec).** With `TANTRA_MEDIA=engine` the reference gateway runs Person 3's media engine behind the job routes (`apps/tantra-gateway/src/media.ts`, one engine per project), and its `/health` says `media: true`. The panel then uses `GatewayMedia` (`packages/tantra-media-client`): it sends the project snapshot before each job (`POST /v1/projects/:projectId/snapshot`), and before reporting a job as done fetches each asset it made (`GET /v1/projects/:projectId/assets/:assetId`), registers it with the editor and imports its file (`.../file`) into the bin. Images and music are real. Clean-up and transcription (24 Dec, desktop) are real too: the desktop app serves the file of a project clip to its panel (`GET /media/<item>`, only media items of the open project, `apps/kalantra/src/tantra_panel.rs`); `GatewayMedia` (`readSource`) uploads it (`POST /v1/projects/:projectId/assets/:assetId/source`, the asset must be in the snapshot, up to 2 GB) and the engine reads it (`resolveAssetPath`). A transcript is added to the clip it came from (the adapter keeps it as that item's information; nothing is imported), and Tantra's context lists transcripts of files that are not on the timeline in the file's own seconds, so it can quote them. Clips without a file (Kalantra's generated demo footage) and the web app, which keeps media in the page, still use the simulator; the panel's header says so. The whole path passes `mediaToolsPortChecks` over HTTP (`media.test.ts`). backend-ts can mount the same `createMediaService` routes with its own `authorize`. Live on the desktop (24 Dec, `scripts/media-live.ts`): Tantra made a 1024×1024 image (Google Imagen) and 15 s of music (Google Lyria, finished by FFmpeg to 48 kHz stereo WAV), both real files in the bin, and placed the music on Audio 1 at exactly 15 s. Clean-up and transcription, live (24 Dec): a speech recording imported into the desktop app was transcribed by OpenAI and Tantra quoted it exactly; its clean-up came back as a new 48 kHz stereo WAV in the bin, the original kept (10 model calls, $0.0012). Music, video, clean-up and transcription need FFmpeg on the gateway's machine (`TANTRA_FFMPEG`); without it the gateway refuses them before calling a provider.

**fal.ai (31 Dec, #50).** With `FAL_KEY` the engine can make images with Flux (`TANTRA_MEDIA_IMAGE_PROVIDER=fal`) and video with Kling 2.1 Master (`TANTRA_MEDIA_VIDEO_PROVIDER=fal`); Google stays the default for both when its key is set, and fal.ai is used alone when it is the only key. The server prices fal.ai video at $0.28 a second (`ENGINE_VIDEO_USD_PER_SECOND`, `engineCostUsd`, `MediaService.estimateCostUsd`), in the gateway and in backend-ts. Kling makes 5 or 10 second clips; reference images and video frames are sent to fal.ai. Tantra's own estimate still uses Google's price (`KNOWN_LIMITATIONS.md`).

**Web app with real media (24 Dec).** The same path works in the web build (`node apps/tantra-kalantra/serve.mjs`, gateway with `TANTRA_ALLOWED_ORIGINS=http://127.0.0.1:8766`): an image made through the gateway (OpenAI, `TANTRA_MEDIA_IMAGE_PROVIDER=openai`) was downloaded into the browser editor's bin as a real 1792×1024 still (`scripts/media-live.ts --url`). Clean-up and transcription stay simulated on the web, where clips live in the page.

**Video generation (24 Dec).** `media.generate_video` (`packages/tantra-tools/src/media/generate-video.ts`) makes a 3 to 15 second clip into the bin (5 to 8 before 0.4.0; the Veo fallback still makes only 5 to 8 and refuses other lengths) (Person 3's engine: Google Gemini Omni, else Veo) and can be placed with `timeline.add_asset`. It is not in the default tool set (`VIDEO_TOOLS`, not `ALPHA_TOOL_SET`): the panel offers it only when the gateway runs real media, because each clip is paid for (Gemini Omni 1.2 Flash at 720p: about $0.07 a second, $0.35 for 5 s; Tantra asks first in Copilot, and in Autopilot when a plan's cost passes the $0.50 auto-approve limit), and so that prompts recorded for evals stay the same. The engine sends the request documented for Omni 1.2 (`response_format` with aspect ratio, duration and 720p) and reports Google's reason when a generation fails. No new intent: a video request routes through the existing media-generation intents, and the understanding prompt already treats video as possible only when a video tool is listed.

**Word timings in transcripts (25 Dec).** `speech.transcribe` now asks for word times (`wordTimestamps`). Each segment then carries its `words`, each with start and end in milliseconds. OpenAI's words are sorted into its segments. ElevenLabs gives words only, which are now grouped into segments at sentence ends, pauses of 0.8 s, new speakers or 30 words, instead of one segment for the whole file. The model sees word-timed transcripts as short time ranges of up to 8 words, split at pauses and sentence ends, so a cut can land between two words. Transcripts without words read as before, so recorded evals are unchanged.

**Generated media.** The media job service hands each new asset to `KalantraEditor.registerAsset`; the page imports a file for it into the bin, and snapshots show it under the job's asset id with its origin and provenance (the editor has no field for these yet). Generated media survives rollback and undo, as in the simulator: what a rollback or undo took out of the bin is imported again.

**Known differences and limits.**

- A user edit made while a Tantra transaction is open becomes part of it (undone with it on rollback, in its undo step on commit). Undo and Redo are not available while a transaction is open.
- Split, delete and mute act on linked partners too (the engine has no switch for them); the partners are reported in `changes`. Muting a clip linked to a picture is refused for now, because `clip.enable` would hide the picture.
- Video assets go on video tracks without their sound, and audio on audio tracks (`timeline.place` with `video`/`audio` set).
- `project.id` is the project path or name. Other sequences in the bin are listed as assets only when used on the timeline.

**Engine changes (made on this branch; for Person 1 to review).**

- **E1** `history.begin {label}`, `history.savepoint`, `history.rollback {to?}`, `history.commit` (`crates/engine/src/transactions.rs`), on `Session::checkpoint` / `roll_back` as `edit_group` uses them. Undo, Redo and Clear History are refused while one is open; opening another project ends it. Unit tests are in the module (checked with `cargo check --tests`, not run: the native test build needs more disk space than this machine has).
- **E2** `documentEpoch` and `transaction` in `project.inspect`; the web app sends `kalantra:changed {revision, documentEpoch, selection}` on `window` (`apps/kalantra-web/src/changes.rs`).
- **E3** `media {kind, video {width, height, frameRate}, audio {sampleRate, channels}, status}` per bin item and `projectSelection` in `project.inspect`.
- **E4** (optional, not made) `graphics.newText` taking a duration in ticks and a track id.

**Questions for Person 1.** Should Tantra's edits follow Linked Selection (move and trim the sound with the picture)? Is clip gain the right "volume", or the Volume effect? Is a per-clip mute wanted? While Tantra applies a plan, should user edits wait?

---

## 3. Person 2: backend, job service, gateway

### 3.0 Language and target shape (decided 24 Dec)

`main` has two first drafts of the backend: `backend/` (Python, FastAPI) and `backend-ts/` (TypeScript, Hono). The contracts below are HTTP, so either language could serve them, but **the long-term backend is `backend-ts/`**, for four reasons:

- It can import `@kalantra/tantra-contracts` (Zod schemas, error codes, time helpers) and `decide()` from `@kalantra/tantra-core`, so the server checks requests and re-checks policy with the same code Tantra runs (3.3). A Python service would have to copy them, and copies drift.
- It runs on the same stack as the reference gateway: the gateway (`createGateway`) and the job router (`createJobRoutes`) from `@kalantra/tantra-gateway` mount into it as Hono routes.
- Person 3's `@kalantra/tantra-media-engine` is a TypeScript `MediaToolsPort` and runs in the same process, behind the job router.
- One toolchain (pnpm, Vitest, CI) for everything on the TypeScript side.

Target: **one service, `backend-ts`**, with these parts:

| Part                                                     | What it does                                              | Where it comes from                                                                                                          |
| -------------------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Accounts, sessions                                       | Register, log in, sessions that expire and can be revoked | `backend-ts` today; tokens stored hashed, login rate-limited                                                                 |
| Projects, revisions, collaborators, review, media upload | Project database and files                                | `backend-ts` plus the features only `backend/` has today; then `backend/` is removed                                         |
| Model gateway and voice (3.1, 3.1a)                      | Routes, providers, keys, cost log                         | `createGateway` mounted in `backend-ts`; the shared token replaced by the user's session                                     |
| Media jobs (3.2)                                         | `/v1/jobs` contract, idempotency, events                  | `createJobRoutes(mediaEngine)` mounted in `backend-ts`; must pass `mediaToolsPortChecks`                                     |
| Governance and budgets                                   | Local-only AI, cloud consent, monthly spend cap           | `backend-ts` today; checked before every model call and job, with the cost computed on the server (never sent by the client) |
| Policy re-check (3.3)                                    | Same `decide()` as Tantra                                 | `@kalantra/tantra-core`                                                                                                      |
| Tantra storage (3.4)                                     | Ledger and conversation per project                       | A server `StoragePort` over the project database, replacing IndexedDB                                                        |

How it mounts (all from `@kalantra/tantra-gateway`; the hooks are in `hooks.ts`):

```ts
const authorize: Authorize = async (request, { projectId }) => {
  const session = await sessionFromRequest(request); // backend-ts: cookie or bearer token
  if (!session) return null; // 401
  if (projectId && !(await canOpen(session.userId, projectId))) return null;
  return { id: session.userId };
};

app.route("/", createGateway({ languageModel, routes, authorize, governance: modelGovernance }));
app.route(
  "/",
  createJobRoutes(mediaEngine, {
    authorize,
    estimateCostUsd: (r) => ENGINE_COST_USD[r.kind](r),
    governance: jobGovernance,
  }),
);
app.route("/", createStorageRoutes(projectDbStorage, { authorize }));
```

- `authorize` replaces the shared token and the loopback rule, and rate limits count per principal. It is called with the project on job and storage routes.
- `governance.beforeCall` (model) and `beforeSubmit` (jobs) return `{ code: "PERMISSION_DENIED" | "BUDGET_EXCEEDED", message }` to refuse; Tantra shows the message. `afterCall` receives each call's usage and cost. A job's cost is estimated on the server (`estimateCostUsd`) and checked against the request's `maxCostUsd`; the client's numbers are never trusted. A resubmission with the same `idempotencyKey` is the same job: count it once.
- On the client, `HttpModelClient`, `HttpMediaTools` and `createHttpStorage` take `headers` as a function, so a refreshed session token is sent on every request.

`backend-ts` should join the pnpm workspace (no separate npm lockfile) so it can import the shared packages and is checked by CI, and errors should be `{ "error": TantraError }` on every route Tantra calls.

### 3.1 Model gateway (`model-gateway.ts`)

- `POST /v1/tantra/model`, response as Server-Sent Events, one `ModelStreamEvent` per `data:` line: `text.delta`, `object` (validated structured output), `done` (provider, model, finish reason, usage incl. cache tokens, latency), `error`.
- The client sends a **route** (`understand`, `plan`, `report`, `chat`), never a model name. The gateway maps route -> provider/model/effort from config.
- Default config: Vercel AI SDK + `@ai-sdk/anthropic`, model `claude-opus-5-5` on every route, effort understand `low`, plan `high`, report `low`, chat `low` (ADR 0005). Gemini (`TANTRA_PROVIDER=google`, default `gemini-3.5-flash-lite`) and OpenAI (`TANTRA_PROVIDER=openai`, default `gpt-6-luna`) are supported to the same standard; effort maps to each provider natively, and each provider's cost controls are set in `providerOptionsFor` (ADR 0005).
- The gateway holds keys and logs cost per request. When a route's model is unavailable (outage, rate limit, timeout) before any output was sent, it tries the route's fallback models in order (`TANTRA_FALLBACKS`, audit SEC-02); the `done` event names the model that answered. A refusal is never sent to another model: Claude requests carry Anthropic's own server-side refusal fallback, and any other refusal is final. Budgets are the backend's: the `governance` hook (3.0) refuses a call before it is made and receives its cost after. The reference gateway listens on this machine only by default (`TANTRA_GATEWAY_HOST`), requires a shared token when opened to the network (`TANTRA_GATEWAY_TOKEN`, sent as `Authorization: Bearer`), answers only loopback host names when it has no token (so a web page cannot reach it through DNS rebinding), rate-limits each client (`TANTRA_RATE_LIMIT`), caps output tokens at each route's limit and limits request sizes (`MODEL_REQUEST_LIMITS`, 2 MB bodies). Your gateway needs real user authentication instead of a shared token.
- Phase 2 ships a reference gateway (`apps/tantra-gateway`, Hono). Long term it is mounted inside `backend-ts` (3.0); a replacement must keep the same contract.

### 3.1a Voice routes (`voice.ts`)

- `GET /v1/voice/status`, `POST /v1/voice/transcribe` (raw audio body, Content-Type `audio/webm`, `ogg`, `mp4` or `wav`, at most 8 MB), `POST /v1/voice/speech` (`SpeechRequest` in, an audio stream out), `GET /v1/voice/voices`. Errors are a `VoiceError`. JSON Schemas: `voice-*.schema.json`.
- The reference gateway transcribes with OpenAI through the AI SDK and speaks with ElevenLabs' streaming HTTP endpoint (ADR 0011). Keys stay on the server. A direction without a provider answers `NOT_CONFIGURED`, and the client falls back to the browser's speech.
- Question: should voice live in your gateway as well, and which speech providers and limits do you want (per-user character budgets, audio length)?

### 3.2 Media job API (`jobs.ts`, port in `tantra-core/src/ports/media-tools.ts`)

- `submit(MediaJobRequest)`, `get(jobId)`, `cancel(jobId)`, `subscribe(job.updated)`.
- `idempotencyKey` is mandatory: re-submitting the same key returns the existing job and never starts a second paid job.
- `maxCostUsd`: reject jobs estimated above it.
- A job is `succeeded` only once its outputs are **registered project assets**; their IDs are in `result.assetIds`, with provenance (ENG-024).
- Requests that do not match the contract are rejected with `INVALID_ARGUMENT`.

Proposed HTTP shape (Tantra's client is `packages/tantra-media-client`; a reference router over any `MediaToolsPort` is `apps/tantra-gateway/src/jobs.ts`):

| Endpoint                                  | Body / response                                   |
| ----------------------------------------- | ------------------------------------------------- |
| `POST /v1/jobs`                           | `MediaJobRequest` -> `MediaJobStatus`             |
| `GET /v1/jobs/:jobId`                     | -> `MediaJobStatus`                               |
| `POST /v1/jobs/:jobId/cancel`             | -> `MediaJobStatus`                               |
| `GET /v1/projects/:projectId/jobs/events` | Server-Sent Events, `job.updated` `MediaJobEvent` |

Errors are a non-2xx status with `{ "error": TantraError }`, so Tantra keeps the code and whether it is retryable. The client also polls unfinished jobs while it listens, so a dropped event stream (proxies) never stalls a plan.

Please run `mediaToolsPortChecks` from `packages/tantra-conformance` against your service (through `HttpMediaTools`, or your own adapter). The reference router passes them over HTTP with and without the event stream.

### 3.3 Policy enforcement (ENG-027)

`TantraPolicy` (`policy.ts`) is data. Tantra checks it before executing; please re-check it server/engine side so a modified client cannot bypass it. **Please sign off the default thresholds** (section 13 makes this a Person 2 + Person 4 decision):

| Safeguard                                      | Default                                                                      |
| ---------------------------------------------- | ---------------------------------------------------------------------------- |
| Deleting clips                                 | 2 or more in one plan: ask                                                   |
| Removing sequence duration                     | more than 25%: ask                                                           |
| Modifying clips                                | 3 or more in one plan: ask                                                   |
| Locked track                                   | never touch: refuse                                                          |
| Step derived from media content (not the user) | ask                                                                          |
| Generation cost                                | above $0.50 estimated: ask                                                   |
| Autopilot limits                               | 10 steps, 10 min per plan, $2/plan, $10/session (media estimates), 1 re-plan |

### 3.4 Storage

Alpha: the action ledger and the conversation (`tantra:<projectId>:ledger` and `tantra:<projectId>:thread`) go through `StoragePort`. `createIndexedDbStorage()` keeps them in the browser; pass it as `storage` with the project's id (required with `storage`: the session refuses to start without it), and call `session.restore()` before the first turn (the playground does). A saved thread that does not match the expected shape is ignored, and the conversation starts empty. The Autopilot spend count is not saved: it covers one page load. A plan waiting for approval is not saved. Undo of a change the ledger has no record of still runs, and the reply says it could not be checked (audit PER-01). Long term they move into the project database: `createHttpStorage({ baseUrl, projectId, headers })` (tantra-core) is the client, `createStorageRoutes(store, { authorize })` (gateway) the server routes, over any `StoragePort` (Person 2: one over the project database). Routes: `GET`/`PUT`/`DELETE /v1/projects/:projectId/tantra/values/:name` and `POST`/`GET /v1/projects/:projectId/tantra/streams/:name` (a read returns at most the newest 1000 records; bodies up to 4 MB). Errors are `{ "error": TantraError }`.

### 3.5 Questions

1. Which providers are approved, and what is the monthly model budget?
2. May project metadata and transcripts be sent to the model provider? (They are, for every request.) Is any zero-retention requirement in force?
3. Do you prefer job events over SSE or WebSocket? Tantra's client uses SSE with a polling fallback; a WebSocket would only change the client's transport.

---

## 4. Person 3: generative media and audio

Alpha media jobs and parameters (`jobs.ts`):

| Job kind            | Key parameters                                                                                  | Tantra's expectation                                                                |
| ------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `image.generate`    | prompt, aspect ratio (16:9, 9:16, 1:1, 4:3, 21:9), style, reference asset, count                | Image registered as a project asset                                                 |
| `music.generate`    | prompt, `durationMs`, mood, genre, tempo, instrumental, `basedOnAssetId` (for "make it slower") | Duration within ±0.5 s of the request; says whether it is new or derived            |
| `audio.cleanup`     | asset, operations (noise reduction, speech enhancement, loudness, hum, hiss), strength          | New asset with `origin: processed` and `derivedFromAssetId`; original untouched     |
| `speech.transcribe` | asset, language hint, word timestamps, diarisation                                              | Segments with **integer millisecond** start/end, attached to the asset's transcript |

Questions:

1. Which of these can you deliver for the alpha, and with which providers/models?
2. Typical latency and cost per job? (Tantra shows estimates before paid jobs.)
3. Can each job report an estimated cost before running, so Tantra can apply the cost safeguard?
4. Transcript timestamps: answered (25 Dec): word-level since contracts 0.4.0. `speech.transcribe` asks for them; OpenAI Whisper and ElevenLabs Scribe both return word times, and segments carry `words`.

---

## 5. What Tantra gives back

- A typed tool registry over these contracts, with JSON manifests for documentation and capability discovery (ENG-026).
- One transaction per plan, labelled `Tantra: …` in the undo history.
- Idempotency keys on every job; no duplicate paid work.
- An action ledger (what was asked, planned, approved, executed and verified) for the history panel and audit (ENG-028).
- No success claims without a passed verification (Rule 5).
