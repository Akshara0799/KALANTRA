# backend-ts and Tantra: plan to a working service

For: Navneet (Person 2, backend). From: Person 4 (Tantra). Written 24 Dec 2026, against `main` at `289523c`.

This plan builds on `INTEGRATION.md` section 3.0, which made `backend-ts` the one backend. It lists what is still missing, in the order to build it. Each step ends with how to check it. Steps 1 to 3 are your code; Person 4 can pair on any of them or open a PR for you to review.

## Where it stands

`backend-ts` already has:

- sign-in with hashed, refreshable, revocable sessions (`requireAuth`);
- projects, revisions, collaborators, review and QC;
- media upload and download (`/api/v1/projects/:id/media`, files in `MEDIA_STORAGE_DIR`);
- governance: local-only AI, consent, and a monthly USD budget (`studio_governance`, `monthlySpendUsd`);
- the job routes `/v1/jobs` (`createJobRoutes` from `@kalantra/tantra-gateway`), over `createDbMediaToolsPort`. That port gives duplicate-job protection by idempotency key, server-side cost, budget checks and SQLite records.

It runs in the pnpm workspace, and CI type-checks, lints and tests it (#18).

What is missing, in short:

| #   | Gap                                                                        | Effect today                                                                                                                  |
| --- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| G1  | Nothing runs a job: `submit` stores a `queued` row and nothing moves it on | Every media job stays `queued`; Tantra waits, then reports a timeout                                                          |
| G2  | The editor's project and the backend's project are not linked              | Tantra sends `projectId: "kalantra:<file path>"`; the backend knows only its own ids, so `submit` answers "Project not found" |
| G3  | `/v1/*` checks the session, not the project                                | Any signed-in user could read or cancel another project's jobs (`createJobRoutes` has an `authorize` option for this)         |
| G4  | The model gateway, voice and Tantra's storage are not mounted              | Tantra still needs the separate reference gateway (`pnpm gateway`) with its shared-token access                               |
| G5  | Prices: `SERVER_JOB_COST_USD` is flat                                      | Video is priced as one 5 s clip whatever its length                                                                           |

## Step 1: link the editor's project to a backend project (G2)

Tantra uses `snapshot.project.id` as the job's `projectId`. Make that id a backend project id:

- **Option A (recommended):** the editor stores the backend project id in the project file once the project is linked ("Link to Kalantra Studio" or at first sign-in). The Tantra adapter (`KalantraEditor`, `projectId` option) then uses it instead of `kalantra:<path>`. This touches Person 1's project file (one field) and Person 4's adapter (one option).
- **Option B (stopgap):** the backend accepts `kalantra:<path>` ids and creates a backend project for each one on first use, owned by the caller. This is quick, but the same file opened on two machines becomes two projects.

**Check:** a job submitted from the desktop panel reaches `createDbMediaToolsPort.submit` and passes its governance lookup.

## Step 2: run the jobs with Person 3's engine (G1, G3, G5)

Keep your port as the front door (governance, idempotency, cost, the record), and hand execution to the media service that already works in the reference gateway (`apps/tantra-gateway/src/media.ts`, `createMediaService`):

1. Build the service once: `createMediaService({ outputDir: <MEDIA_STORAGE_DIR>/generated, engine: { keys, runFfmpeg: ffmpegRunner(path) }, ffmpeg: await ffmpegAvailable(path), authorize })`. Keys and FFmpeg come from the environment, as `mediaConfigFromEnv` reads them (`TANTRA_MEDIA_GOOGLE_API_KEY`, `OPENAI_API_KEY`, `ELEVENLABS_API_KEY`, `TANTRA_FFMPEG`).
2. In your `submit`, after the governance, idempotency and cost checks, call `service.port.submit(request)`. Store the engine's `jobId` next to your row.
3. `service.port.subscribe(...)` moves your row through `running` to `succeeded` / `failed` / `cancelled`, writes `result_json` and `error_json`, and counts the cost into the monthly spend when a job succeeds. `get` and `cancel` delegate to the engine for running jobs. Events go to your listeners, so `/v1/projects/:id/jobs/events` keeps working.
4. Mount the service's routes behind your auth: `app.route("/", service.routes)`. Those are `POST /v1/projects/:id/snapshot`, `GET /v1/projects/:id/assets/:assetId[/file]` and `POST /v1/projects/:id/assets/:assetId/source`. Tantra's client (`GatewayMedia`) already calls exactly these.
5. Pass `authorize` to both `createJobRoutes(port, { authorize, estimateCostUsd })` and `createMediaService`. `authorize` returns the user when they may open the project (owner or collaborator), else `null`, which closes G3.
6. Price with Person 3's table: `estimateCostUsd: (r) => ENGINE_COST_USD[r.kind](r)` from `@kalantra/tantra-media-engine`, which prices video by length (G5). Then remove `SERVER_JOB_COST_USD`.
7. Optional, later: copy each finished file into `media_assets`, so generated media shows in your media list and survives a restart. The service keeps its records in memory for now.

**Check:**

- `mediaToolsPortChecks` from `@kalantra/tantra-conformance` passes against your port with the engine on fake providers. Copy the setup from `apps/tantra-gateway/src/media.test.ts`.
- A project member's job succeeds and its file downloads; another user gets 401 or 404.
- An over-budget job is refused before any provider is called.

## Step 3: mount the model gateway, voice and storage (G4)

All of these come from `@kalantra/tantra-gateway`:

- `app.route("/", createGateway({ languageModel, routes, authorize, governance }))`. `routes` and providers come from the same environment variables `pnpm gateway` reads (`config.ts`). `governance.beforeCall` refuses on local-only AI or a spent budget; `afterCall` adds the call's cost to the monthly spend. This replaces the shared token and the loopback rule.
- Voice comes with `createGateway` (its `voice` option, as in `apps/tantra-gateway/src/server.ts`).
- `app.route("/", createStorageRoutes(projectDbStorage, { authorize }))`: Tantra's conversation and change ledger per project, stored in your database. The client side is `createHttpStorage` in `@kalantra/tantra-core`.
- CORS: allow the panel's origins (`http://tantra.localhost` for the desktop web view, the web app's origin).

**Check:** the desktop panel works with `TANTRA_GATEWAY_URL` pointing at `backend-ts` and no reference gateway running. Run `scripts/media-live.ts`, `scripts/voice-live.ts` and `scripts/workflows.ts` against it.

## Step 4: Tantra's side (Person 4)

- The panel sends the session token on every request. `HttpModelClient`, `GatewayMedia` and `createHttpStorage` already take `headers` as a function, so a refreshed token is used. The panel needs a way to get the token: a sign-in in the desktop app, or a dev token from the environment until then.
- The adapter uses the linked project id (Step 1, Option A).
- The panel uses server storage instead of IndexedDB when signed in.

**Status (24 Dec, updated 28 Dec): ready on Tantra's side.** Built with `VITE_TANTRA_BACKEND_URL` (the backend's address), the panel shows a sign-in strip (`apps/tantra-kalantra/src/backend.ts`, `BackendAccount.tsx`):

- It signs in with `POST /api/v1/auth/login`, keeps the session in the web view and refreshes it 10 minutes before it runs out. Sign-out revokes the session.
- It links the open project to a backend project, created on first use with `project_meta.kalantra_project` set to the editor's project id, and Tantra then uses the backend id. This is Option B done by the panel, without a backend change; Option A replaces it when the project file stores the id.
- The history goes to the backend once `/v1/projects/:id/tantra/...` answers (Step 3), and stays in the app until then.
- The token goes only to the backend.
- **Since 28 Dec (Steps 2 and 3 done on the backend):** signed in and linked, the panel sends to the backend whatever its `/health` says it runs: the AI model (`model`), media jobs (`media`) and voice (`voice.stt` or `voice.tts`). Every call carries the session and `X-Kalantra-Project-Id`, so the backend's consent, local-only and budget checks apply to model calls too. What the backend does not run stays as before: the demo model, simulated media, the browser's voice.
- A strip under the account shows the project's cloud-AI rules (`GET /api/v1/projects/:id/governance`). The owner can allow cloud AI there (`PATCH … { cloud_consent_granted: true }`), after a note that the project's details go to the AI providers. Collaborators are told to ask the owner, because they cannot read the rules. Until consent is given, Tantra's reply says the backend refused and why.
- **Done on the backend:** `http://tantra.localhost` is allowed in its CORS list, and steps 2 and 3 are mounted.
- **Open, for the backend:** model calls without `X-Kalantra-Project-Id` skip governance entirely (`beforeCall` returns early). Model call costs are logged in `tantra_model_calls` and count toward the monthly budget.
- **Checks:** `apps/tantra-kalantra/src/backend.node.test.ts` runs against `createApp` in process, and `packages/tantra-editor-kalantra/scripts/backend-live.ts` runs in the web app against the running backend.

## Decisions needed

| Decision                                | Who                    | Suggestion                                                        |
| --------------------------------------- | ---------------------- | ----------------------------------------------------------------- |
| Project linking: Option A or B          | Person 2 with Person 1 | A; B only as a stopgap for a demo                                 |
| How the desktop app signs in            | Person 2 with Person 1 | A sign-in dialog that stores a refresh token in the OS keychain   |
| Where generated files live long term    | Person 2               | `MEDIA_STORAGE_DIR/generated/<project>`, listed in `media_assets` |
| Keep the reference gateway after Step 3 | Person 2 and Person 4  | Keep it for local development and evals only                      |

## Order and size

| Step | Owner                              | Size   | Depends on              |
| ---- | ---------------------------------- | ------ | ----------------------- |
| 1    | Person 2 (+ Person 1 for Option A) | small  | none                    |
| 2    | Person 2 (Person 4 can pair)       | medium | 1                       |
| 3    | Person 2                           | medium | none (can run beside 2) |
| 4    | Person 4                           | small  | 1 and 3                 |
