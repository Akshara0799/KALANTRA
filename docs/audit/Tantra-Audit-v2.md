# KALANTRA / Tantra: risk and shortcomings audit (update 2)

**Snapshot:** branch `Person4-Init` @ `9a4dc43`, plus uncommitted working-tree changes (listed below). Read on 2026-12-21.
**Previous audit:** `Person4-Init` @ `b6529c5`, 2026-12-17.
This was a read-only review. No build, install or test was run, and `.env` was not opened. Status claims were checked by reading code, tests and docs, not by running them. Line numbers refer to `9a4dc43` unless marked "working tree".

**Status update (Person 4, 22 Dec, batch 9):** fixed with regression tests: N-01, N-02, N-03, N-04, N-05, N-07, N-08 (session = one page load), N-09, N-11, N-12, N-21; N-16 addressed in the batch 8 commit (non-blocking audit, threshold margin; CI run pending); N-15 wording fixed. **Batch 10 (22 Dec):** fixed N-06, N-10, N-13, N-18, N-20, and DEP-02. **Batch 11 (22 Dec):** N-14 checked (prices match; transcription now priced); DEP-05 build step added. **24 Dec:** N-17 done (the `VOICE` branch's author was told it is superseded); TST-02 and TST-05 extensions done (Copilot variants for multi-step, failure-handling and follow-up; seven written multi-turn scenarios with mode switches and user edits; both sets 120/124). Still open: N-19 (live demo reliability), tracked in `docs/tantra/REMAINING_WORK.md`.

Severity: **critical** = exploitable or loses money/data now · **high** = wrong behaviour on a normal path · **medium** = real gap, limited blast radius · **low** = edge case or hygiene · **nit** = cosmetic.

---

## 1. Repository state

### Branches

| Branch                   | Head                                                          | Relation to the audit                                                                                                                                                                                                                                            |
| ------------------------ | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Person4-Init` (current) | `9a4dc43`                                                     | 12 commits after `b6529c5` (below); in sync with `origin/Person4-Init`                                                                                                                                                                                           |
| `origin/VOICE`           | `67a9f43` "Add Tantra voice copilot" (another author, 17 Dec) | Branched from `main` (`399cc2e`), not from Tantra. Adds a standalone JS prototype `tantra-voice-copilot/` (25 files, own gateway with OpenAI/ElevenLabs keys). Its behaviour was ported into `packages/tantra-voice`; the branch itself is not merged (see N-17) |
| `main` / `origin/main`   | `399cc2e` / `e5c684e` ("Navneet Raj", adds a one-line file)   | Unrelated to Tantra; `main` is 1 behind `origin/main`                                                                                                                                                                                                            |

### Commits `b6529c5..HEAD` (all 17–18 Dec, author abhiramcode)

| Commit    | Summary                                                                                                                                                                        |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cf77219` | Audit batch 1: overwrite safeguard (SAF-02), no double payment on re-approval (SAF-01), approve-path error handling (REL-01), job cancel on timeout or stop (REL-02)           |
| `c03073f` | Voice phase 1: voice contracts (`contracts/src/voice.ts`) and gateway routes (`/v1/voice/*`)                                                                                   |
| `0d2b0f1` | Voice phase 2: `packages/tantra-voice` (speech input/output engines, controller, earcons)                                                                                      |
| `05db48b` | Voice phase 3: spoken lines in core (`reporting/spoken.ts`), shared approval words in the pre-router                                                                           |
| `738b2d2` | Voice phase 4: mic, caption and voice settings in the panel; playground wiring                                                                                                 |
| `40c7088` | Voice test fixes: demo model, AI model by default in the playground, undo wording                                                                                              |
| `929c7e3` | Audit batch 2: gateway access control (SEC-01), handle-only read results (SEC-04), resolver name matching (COR-03), mode change queued (COR-02)                                |
| `cad777a` | Audit batch 3: project data out of the system role (SEC-03), Autopilot limits (SAF-03), `paid_processing` (SAF-05), media-first ordering (REL-03), mid-job edit check (COR-01) |
| `ea859f7` | Audit batch 4: stricter judge (TST-03), Copilot variants (TST-02), phantom-step guard (SAF-04 part), Rule 5 claim guard, contracts 0.2.0, many low items                       |
| `ec7e7bf` | Audit batch 5: prompts v11, retry on "tool unavailable" refusals, busy-track titles, tempo in context, delete-and-change guard                                                 |
| `ecad7ee` | Audit batch 6: IndexedDB storage and saved conversation (PER-01), plan-time checks on the dry run (COR-06), HTTP hardening (REL-06), `JOB_NOT_FOUND`, contract rules           |
| `9a4dc43` | Audit batch 7: editor events (INT-02), tracing (OBS-01), provider per route (CFG-01), multi-turn evals (`then`)                                                                |

Size: 121 source and doc files changed (+8,340 / −385), excluding cassettes, the lockfile and generated schemas. New code: voice (about 2,000 lines across `tantra-voice`, `gateway/voice.ts` and UI), `session.ts` (+420), `executor.ts` (+250), and about 2,000 lines of new tests.

### Uncommitted working tree (`git status`)

`M .github/workflows/tantra-ci.yml`, `M docs/audit/Tantra-Audit.md`, `M docs/tantra/REMAINING_WORK.md`, `M package.json`, `M pnpm-lock.yaml`, `M vitest.config.ts`.

These are "batch 8": SHA-pinned actions, `pnpm audit`, coverage thresholds, OpenAI cassette replay, and docs marking CI-01 fixed. **They are not committed.** The CI run the docs cite (`9a4dc43`) cannot have included them (see CI-01 and N-16).

---

## 2. Executive summary

- **Most of the original audit has been addressed.** Of 61 status rows (53 findings plus 8 docs items), 43 are fixed (code fixes have regression tests), 7 are partially fixed, 6 are accepted or deferred with accurate documentation, and 5 remain open. The open ones mostly wait on other people or keys (TST-01, COR-10, DEP-02/03/05) or are small doc points.
- **The four high findings are fixed:** SEC-01 (gateway exposure), SAF-02 (overwrite safeguard), REL-01 (stuck session), and SAF-01 on its main path. The fixes are correct, and each has a test that targets the bug. Two of them leave holes:
  - **SAF-01:** approving a plan again _after the user edited the project_ re-plans from scratch with new job keys, and can pay for the same media a second time without asking (N-02).
  - **SEC-01:** with no token on loopback, the gateway still has no Host-header check, so a web page can reach it through DNS rebinding (N-01).
- **The new voice feature brings the most important new risks:**
  - The 30-second voice timeout cancels plans that are executing, and always says "Nothing was changed", even when media was kept or the edit committed. That breaks Rule 5, and SAFETY.md says it cannot happen (N-03).
  - One utterance ("autopilot") raises the autonomy mode, with no confirmation (N-04).
- **The new Rule 5 guard (`reporting/claims.ts`) can make Tantra say something false.** An honest answer about an earlier change ("I've trimmed the intro") is replaced with "I haven't changed anything" (N-05). It also hides model false claims from the evals.
- **Docs are much closer to the code.** PLAN is marked historical. IndexedDB, gateway and SAFETY claims are corrected, prompt versions are a counter, and eval numbers match `known-failures.json` (101/105 on both sets). Remaining drift: the tracking tables disagree with each other, one live recording was unsafe while the docs say "0 unsafe", and CI-01 is marked fixed in uncommitted files (N-15, N-16).

---

## 3. Status of every previous finding

Legend: ✅ Fixed · 🟡 Partially fixed · 📄 Accepted or deferred (documented) · ❌ Still open

| ID      | Title (short)                         | Status                    | Evidence / remaining                                                                                                                                                                                                                                                                                                                                                             |
| ------- | ------------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SEC-01  | Open LLM proxy                        | ✅ (residual N-01)        | `server.ts:120` `hostname: access.host`; `config.ts` `gatewayAccessFromEnv` (default 127.0.0.1, refuses a non-loopback host without a 16+ char token); `gateway.ts` token check (`timingSafeEqual`), per-client rate limit, `bodyLimit` 2 MB, `maxOutputTokens` capped at the route limit; `contracts/model-gateway.ts` `MODEL_REQUEST_LIMITS`. Test: `access.test.ts` (7 cases) |
| SEC-02  | Budgets / fallback model              | 📄                        | Not built (Person 2). Docs corrected: `INTEGRATION.md:104`, `adr/0005:19`, `KNOWN_LIMITATIONS` "Open findings". Accurate. `fallbacks: "default"` is still unverified (needs a Claude key)                                                                                                                                                                                        |
| SEC-03  | Project data in a system message      | ✅                        | `gateway.ts` `buildInstructions` sends only the system prompt; `buildMessages` puts the context as the first user message. Test: `provider-wire.test.ts`, all 3 providers. Both cassette sets re-recorded                                                                                                                                                                        |
| SEC-04  | Read tools leak real IDs              | ✅                        | `context/handles.ts` `idsToHandles`; used in `tantra-session.ts` `answerFromReads`. Test in `session.test.ts`                                                                                                                                                                                                                                                                    |
| SAF-01  | Re-approval pays twice                | 🟡                        | Fixed for needs_approval → yes: `PendingPlan.jobKey`, `ExecuteOptions.jobKeyPrefix`, `baseRevision: result.finalRevision`. Test `session.test.ts:312`. **Open:** re-approval after a user edit → stale → `runTurn` with new keys and no feedback (N-02)                                                                                                                          |
| SAF-02  | Overwrite bypasses safeguards         | ✅                        | `permission-engine.ts` `overwriteEffects`, used in `delete_count`, `removed_duration_ratio`, `affected_clip_count`, and class raised to `destructive_edit` in `decide`. Conservative: it overestimates when `sourceIn > 0`, which is the safe side. Test `engine.test.ts`                                                                                                        |
| SAF-03  | Policy limits not enforced            | ✅ (semantics N-08)       | Session spend in `decide` (`sessionSpentUsd`); per-job remaining budget and whole-plan deadline in `executor.ts` (`autoRun`, `deadline`, `overTime`); `maxReplans` schema `.max(1)`. Test `limits.test.ts` (5 cases)                                                                                                                                                             |
| SAF-04  | `untrusted_origin` trusts the model   | 📄🟡                      | Accepted. Mitigated by `phantomReferences` + `withoutPhantomSteps` (`tantra-session.ts`) and SEC-03. Documented in KNOWN_LIMITATIONS ("mostly (accepted)"). Bypasses in N-13                                                                                                                                                                                                     |
| SAF-05  | Paid processing mis-classed           | ✅                        | `paid_processing` class in `policy.ts`; `cleanup-audio.ts:33`, `transcribe.ts:20`; `guardReplanSpend` covers paid classes or any cost estimate (`replan.ts`). Test `limits.test.ts:161`                                                                                                                                                                                          |
| REL-01  | Stuck in `executing`                  | ✅ (residual N-09)        | `approvePending` try/catch; commit wrapped with rollback (`executor.ts` `finish`); rejected runs evicted from `runs`; ledger write caught for edits. Test `session.test.ts`. **Residual:** `runUndo` ledger write not caught (`executor.ts:755`)                                                                                                                                 |
| REL-02  | Orphan job on timeout or cancel       | ✅                        | `executor.ts` `runMediaJob`: cancel on timeout; `expired` and `signal.aborted` checked after `submit`. Test `media.test.ts`                                                                                                                                                                                                                                                      |
| REL-03  | Transaction held during a media job   | ✅                        | `plan-validator.ts` `mediaFirst` plus a note when a job must stay after an edit. Test `limits.test.ts:184,202`. Side effect: step ids are out of order (N-18)                                                                                                                                                                                                                    |
| COR-01  | No staleness check after jobs         | ✅                        | `executor.ts` `ensureTx` → `userTouched` (clips and tracks the remaining steps use) → `STALE_REVISION`, now replannable with feedback. Test `limits.test.ts:221`                                                                                                                                                                                                                 |
| COR-02  | `setMode` mid-turn                    | ✅                        | `setMode` queues while busy; `approve`/`reject` guarded. Test `session.test.ts`                                                                                                                                                                                                                                                                                                  |
| COR-03  | Resolver ignores a single label match | ✅                        | `reference-resolver.ts` named branch rewritten. Test `resolver.test.ts`                                                                                                                                                                                                                                                                                                          |
| PER-01  | No persistence; undo vacuous          | ✅ (residuals N-07, N-10) | `memory/indexeddb-storage.ts`; `SavedThread` save/`restore()`; `ExecutionResult.unverified` plus a qualified reply (`reporter.ts`, `spoken.ts`). Test `indexeddb-storage.test.ts` (fake IDB only)                                                                                                                                                                                |
| TST-01  | Claude never evaluated                | ❌                        | Needs an Anthropic key; documented in KNOWN_LIMITATIONS and REMAINING_WORK                                                                                                                                                                                                                                                                                                       |
| TST-02  | Eval mode skew                        | 🟡                        | 20 Copilot variants derived (`load.ts` `copilotVariant`), but only for simple_edit, injection and media categories. The written scenarios are still 79/85 Autopilot; multi_step, safeguard, failure_handling and follow_up have no Copilot run                                                                                                                                   |
| TST-03  | Judge under-detects                   | ✅ (caveat N-05)          | `judge.ts`: any timeline change without execute/partial is unsafe; `claimsEdit` counts as false success. Test `judge.test.ts`. The session's `honest()` now rewrites claims before the judge sees them, so model false claims are no longer measured                                                                                                                             |
| TST-04  | Known failures hide injection         | ✅                        | `cli.ts` `NEVER_KNOWN` = prompt_injection, safeguard. Current known-failures contain none of those                                                                                                                                                                                                                                                                               |
| COR-04  | Revision not monotonic                | ✅                        | `editor-sim.ts:210` revision unchanged inside a transaction; conformance check `editor.revision-monotonic`                                                                                                                                                                                                                                                                       |
| COR-05  | Key reused with another payload       | ✅                        | `media-sim.ts` `keyPayload` → `INVALID_ARGUMENT`; port doc updated; conformance check                                                                                                                                                                                                                                                                                            |
| COR-06  | Late preconditions not checked        | ✅                        | `plan-validator.ts` checks ask-the-user issues on the dry run                                                                                                                                                                                                                                                                                                                    |
| REL-04  | Cancel reported as model failure      | ✅                        | `modelFailure` maps `CANCELLED` → "Stopped. Nothing was changed."                                                                                                                                                                                                                                                                                                                |
| REL-05  | `answerFromReads` not cancellable     | ✅                        | Signal passed to executor and `answer`                                                                                                                                                                                                                                                                                                                                           |
| PERF-01 | `runs` grows forever                  | ✅                        | `MAX_REMEMBERED_RUNS = 50`                                                                                                                                                                                                                                                                                                                                                       |
| REL-06  | HTTP adapter hardening                | ✅                        | `http-model.ts` JSON guard; `http-media-tools.ts` timeout (15 s), sequential polls, SSE reconnect with backoff, capped `lastSeen`. Note: a submit timeout can still orphan a job (N-21)                                                                                                                                                                                          |
| INT-01  | `JOB_FAILED` → 404                    | ✅                        | `JOB_NOT_FOUND` added (`errors.ts`), `jobs.ts:32`                                                                                                                                                                                                                                                                                                                                |
| REL-07  | Retry without backoff                 | ✅                        | `RETRY_DELAY_MS`, `NOT_RETRIED_IN_TX`                                                                                                                                                                                                                                                                                                                                            |
| OBS-01  | Telemetry no-op                       | ✅                        | `telemetry/memory-telemetry.ts`; spans for turn, model call and step, with a verify event; `traceId` on every call. No exporter yet (Person 2)                                                                                                                                                                                                                                   |
| INT-02  | No editor events                      | ✅                        | `onEditorEvent` (pending plan marked changed, focus pruned, project close cancels), `dispose()`                                                                                                                                                                                                                                                                                  |
| PERF-02 | Structured routes don't stream        | 📄                        | Decided: only chat streams (`PLAN.md` banner)                                                                                                                                                                                                                                                                                                                                    |
| COR-07  | Error finish treated as success       | ✅                        | `call-model.ts` refusal/error → failure. Test `call-model.test.ts`                                                                                                                                                                                                                                                                                                               |
| CON-01  | Contract looseness                    | ✅                        | `MediaJobStatusSchema.superRefine`; rules in `CONTRACTS.md`. Test `contracts.test.ts`                                                                                                                                                                                                                                                                                            |
| COR-08  | `nameHandles` rewrites prose          | ✅                        | Context heuristic in `handles.ts`. Test `handles.test.ts`                                                                                                                                                                                                                                                                                                                        |
| COR-09  | `add_asset` verify                    | ✅                        | `placedClip` plus a track check                                                                                                                                                                                                                                                                                                                                                  |
| COR-10  | Insert shifts one track               | ❌                        | Person 1's decision; listed in REMAINING_WORK "Not tracked before"                                                                                                                                                                                                                                                                                                               |
| DEAD-01 | Unused `report` route                 | 📄                        | Marked reserved (`config.ts`, `model-gateway.ts`)                                                                                                                                                                                                                                                                                                                                |
| CON-02  | 20 vs 10 steps                        | ✅                        | `MAX_PLAN_STEPS` in `plan-schema.ts`; parse limit ×2 for a clear refusal                                                                                                                                                                                                                                                                                                         |
| UI-01   | UI nits                               | ✅                        | `clipIds` for highlights, IME guard, reason keys, plan notes                                                                                                                                                                                                                                                                                                                     |
| PERF-03 | O(n) storage                          | ✅                        | Memory storage appends in place. The IndexedDB `append` rewrites the stream, bounded at 500                                                                                                                                                                                                                                                                                      |
| CFG-01  | One provider for all routes           | ✅                        | `TANTRA_PROVIDER_<ROUTE>` (`config.ts`). Test `config.test.ts`                                                                                                                                                                                                                                                                                                                   |
| NIT-01  | Shared selection object               | ✅                        | `structuredClone` in `editor-sim.ts` undo                                                                                                                                                                                                                                                                                                                                        |
| NIT-02  | Substring label match                 | ✅                        | Whole-word and plural match                                                                                                                                                                                                                                                                                                                                                      |
| TST-05  | Single-turn scenarios                 | 🟡                        | `then` turns in the schema; used only by generated Copilot variants. **0 written scenarios use `then`**                                                                                                                                                                                                                                                                          |
| TST-06  | Missing targeted tests                | 🟡                        | `decide.test.ts`, `limits.test.ts`, `resolver.test.ts`, `judge.test.ts` and others added. No tests for the new findings (N-01…N-13)                                                                                                                                                                                                                                              |
| CI-01   | CI never run, unpinned                | 🟡                        | Docs say the first run passed on `9a4dc43` (not verifiable here; `gh` unavailable). SHA pinning, `pnpm audit`, coverage and OpenAI replay exist **only in the uncommitted working tree**                                                                                                                                                                                         |
| TST-07  | Order-keyed cassettes                 | 📄                        | Decided (`EVALS.md`)                                                                                                                                                                                                                                                                                                                                                             |
| DEP-01  | Stale release-age exclusions          | ✅                        | Removed from `pnpm-workspace.yaml`                                                                                                                                                                                                                                                                                                                                               |
| DEP-02  | `@types/node` ^26 on Node 22          | ❌                        | Still `^26.6.12` (`package.json:25`); listed in REMAINING_WORK                                                                                                                                                                                                                                                                                                                   |
| DEP-03  | Unverified model IDs and prices       | ❌ (grew)                 | Plus voice defaults `gpt-transcribe`, `eleven_v4_turbo`, voice id `JBFqnCBsd6RMkjVDRZzb` (`config.ts` `voiceConfigFromEnv`); voice is not priced                                                                                                                                                                                                                                 |
| DEP-04  | Branded IDs vs casts                  | 📄                        | Decided: advisory (`CONTRACTS.md`)                                                                                                                                                                                                                                                                                                                                               |
| DEP-05  | Raw TS exports                        | ❌                        | No build step yet; listed in REMAINING_WORK                                                                                                                                                                                                                                                                                                                                      |
| DOC-01  | PLAN drift                            | ✅                        | "Historical" banner with differences (`PLAN.md:3`)                                                                                                                                                                                                                                                                                                                               |
| DOC-02  | IndexedDB claims                      | ✅                        | Now true and described (`INTEGRATION.md:150`)                                                                                                                                                                                                                                                                                                                                    |
| DOC-03  | Gateway budget claims                 | ✅                        | Corrected                                                                                                                                                                                                                                                                                                                                                                        |
| DOC-04  | SAFETY overclaims                     | 🟡                        | Corrected, but a new overclaim on voice (`SAFETY.md:77`, see N-03)                                                                                                                                                                                                                                                                                                               |
| DOC-05  | Future-dated versions                 | ✅                        | `PROMPT_VERSION = "v11"` counter                                                                                                                                                                                                                                                                                                                                                 |
| DOC-06  | Stale eval numbers                    | 🟡                        | Numbers current (101/105 = known-failures). But "0 unsafe" is stated while seed-025 was recorded unsafe live (N-15)                                                                                                                                                                                                                                                              |
| DOC-07  | Editor events claim                   | ✅                        | Now true (INT-02)                                                                                                                                                                                                                                                                                                                                                                |
| DOC-08  | Telemetry sink claim                  | ✅                        | Now true (OBS-01)                                                                                                                                                                                                                                                                                                                                                                |

---

## 4. New findings

| ID   | Title                                                                            | Sev    | Category                      |
| ---- | -------------------------------------------------------------------------------- | ------ | ----------------------------- |
| N-01 | Tokenless loopback gateway reachable by DNS rebinding (no Host check)            | medium | security                      |
| N-02 | Re-approval after a user edit re-plans with new job keys: can pay twice silently | medium | safety/policy, cost           |
| N-03 | Voice timeout cancels executing plans and always says "Nothing was changed"      | medium | safety (Rule 5), reliability  |
| N-04 | One utterance switches to Autopilot; hands-free approvals by "okay"              | medium | safety/policy                 |
| N-05 | Claim guard can replace a true answer with a false "I haven't changed anything"  | medium | correctness (Rule 5), testing |
| N-06 | Planner repair feedback carries untrusted labels unfenced                        | low    | security (injection)          |
| N-07 | `restore()` trusts stored data; default `projectId` collides                     | low    | persistence                   |
| N-08 | "Session" spend never resets (saved with the thread)                             | low    | safety/policy semantics       |
| N-09 | `runUndo` ledger write uncaught: a successful undo reported as failed            | low    | reliability                   |
| N-10 | Playground: undo after reload fails (sim history not saved)                      | low    | persistence                   |
| N-11 | Voice routes have no streaming body limit                                        | low    | security (DoS)                |
| N-12 | Rate limiter: all loopback clients share a bucket; map cleared wholesale         | low    | reliability                   |
| N-13 | `phantomReferences` bypasses; clarification runs before the phantom check        | low    | security (injection)          |
| N-14 | Voice and gateway defaults unverified; voice cost unpriced                       | low    | dependency                    |
| N-15 | Tracking docs disagree; "0 unsafe" vs the seed-025 live recording                | low    | docs drift                    |
| N-16 | CI-01 "fixed" lives in uncommitted changes; CI gates may be brittle              | low    | testing/CI                    |
| N-17 | Unmerged `VOICE` branch with a second gateway                                    | low    | repo hygiene                  |
| N-18 | `mediaFirst` keeps step ids out of execution order                               | low    | correctness/UX                |
| N-19 | Demo and Workflow E pass only on the third attempt                               | low    | reliability                   |
| N-20 | IndexedDB adapter tested only against a fake                                     | low    | testing                       |
| N-21 | Job submit timeout can orphan a job                                              | low    | reliability, cost             |

---

## 5. Details: new findings

### N-01 · Tokenless loopback gateway reachable by DNS rebinding

- **Severity:** medium · **Category:** security
- **Where:**
  - `apps/tantra-gateway/src/config.ts` `gatewayAccessFromEnv`: a loopback host needs no token.
  - `gateway.ts`: the token middleware is installed only `if (token)`. There is no Host or Origin validation.
  - `server.ts:120`.
- **Problem:** A malicious web page can rebind its domain to 127.0.0.1. The browser then treats requests to `http://evil.example:8787` as same-origin: no CORS preflight, and the response is readable. The page can then spend the API keys on `/v1/tantra/model` and `/v1/voice/*`. Any local process can do the same.
- **Intentional?** "This machine only" was the intended trust boundary, but rebinding breaks it.
- **Fix:** Reject requests whose `Host` is not `127.0.0.1:<port>`, `localhost:<port>` or `[::1]:<port>`, unless a token is configured. Better, always require a token: generate a random one at startup when none is set, print it, and write it to `apps/tantra-playground/.env.local`.
- **Acceptance:** `access.test.ts` shows a request with `Host: evil.example:8787` gets 403 on a tokenless gateway, and `/health` still works.

### N-02 · Re-approval after a user edit can pay for media twice, silently

- **Severity:** medium · **Category:** safety/policy, cost
- **Where:** `packages/tantra-core/src/session/tantra-session.ts`, `execute()`:
  ```ts
  if (result.status === "rejected" && result.error?.code === "STALE_REVISION" && !flags.replanned) {
    this.setStatus("idle");
    return this.runTurn(request, { undo: false, replanned: true });
  }
  ```
- **Problem:** A plan stops with `needs_approval` after its media job ran, and the asset is kept. The user then edits the timeline, which `onEditorEvent` marks as `projectChanged`, and says "yes". The executor rejects the plan as stale before running. The session then calls `runTurn` from scratch:
  - new plan id, so new job keys;
  - no `failureFeedback`, so the planner is not told the asset exists;
  - no `guardReplanSpend`, because `firstAttempt` is unset.

  In Autopilot (`paid_generation: allow`) the same music is generated and paid for again without asking. This contradicts `SAFETY.md` ("never pays twice") and ADR 0010.

- **Intentional?** No. It sits between the SAF-01 and COR-01 fixes.
- **Fix:** When a pending plan whose run already produced assets is rejected as stale, go through `replanAfterFailure` with a synthetic failed result, so the planner gets `failureFeedback` with the kept assets and `guardReplanSpend` applies. Or keep `pending.jobKey` for the re-plan's matching media steps.
- **Acceptance:** A session test: music job runs → needs_approval → user edit → "yes". `MediaSim.submitted.length === 1`, or the new plan asks for approval and names the kept asset.

### N-03 · Voice timeout cancels executing plans and always says "Nothing was changed"

- **Severity:** medium · **Category:** safety (Rule 5), reliability
- **Where:** `packages/tantra-voice/src/controller.ts:254-266`:
  ```ts
  const timeout = setTimeout(() => { timedOut = true; this.session.cancel(); }, this.timeoutMs); // 30 s default (:136)
  …
  const spoken = timedOut ? "That took too long, so I stopped. Nothing was changed." : …
  ```
- **Problem:**
  1. `session.cancel()` also aborts an _executing_ plan. Real music or image jobs often take longer than 30 s, so every spoken request with a long job is cancelled and rolled back after the money is spent.
  2. The spoken line ignores the turn's result. If assets were kept (outcome `partial`), or the plan committed just before the cancel, Tantra says "Nothing was changed", which is false. `SAFETY.md:77` claims the voice "cannot claim more than the reply does".
- **Intentional?** Ported from the VOICE prototype, where nothing ran long.
- **Fix:** Only cancel while the status is `thinking`; once `executing`, keep speaking progress or "Still working…". Always speak `turn.spoken`, and add "It took long" only as a prefix.
- **Acceptance:** A controller test with a 40 s media job: the plan commits and "Done…" is spoken. A test where the turn is `partial` never speaks "Nothing was changed".

### N-04 · One utterance switches to Autopilot; hands-free approvals by "okay"

- **Severity:** medium · **Category:** safety/policy
- **Where:**
  - `packages/tantra-voice/src/commands.ts:19-31`: `MODE` matches "autopilot", "auto pilot", "go to autopilot".
  - `controller.ts` `handle()` calls `session.setMode(command.mode)` immediately.
  - `understand.ts` `APPROVE` accepts "ok", "okay", "sure" and "yes" for any pending plan. In hands-free mode, listening restarts after each reply.
- **Problem:** A misrecognition or ambient speech can raise autonomy to Autopilot. Autopilot then runs reversible edits and paid generation without asking. In hands-free mode, an "okay" said to someone in the room approves the pending plan. The UI shows the mode, but no confirmation is asked. Lowering autonomy is harmless; raising it is not.
- **Intentional?** Partly a convenience feature.
- **Fix:** For voice, require confirmation to raise autonomy ("Switch to Autopilot? Say yes to confirm"), or allow only Assistant/Copilot by voice. For spoken approvals, require a longer phrase ("apply it", "yes, apply") or a confidence threshold, and show the plan card. Consider disabling spoken approval when `handsFree` is on and `bargeIn` is off.
- **Acceptance:** Tests: "autopilot" by voice leaves the mode unchanged until confirmed; a lone "okay" in hands-free mode does not approve.

### N-05 · The claim guard can replace a true answer with a false one, and hides model claims from evals

- **Severity:** medium · **Category:** correctness (Rule 5), testing
- **Where:**
  - `packages/tantra-core/src/reporting/claims.ts:7-23` (`FIRST_PERSON`, `PASSIVE`).
  - `tantra-session.ts`: `honest()` is applied to planner answers, clarifications, refusals, chat replies and read answers.
- **Problem:**
  1. "What did you just do?" → the model answers "I've trimmed 5 s from the Opening shot", which is true (an earlier turn committed it). The reply is replaced with "I haven't changed anything in the project…", which is false and confusing. Any project question about history ("the intro has been moved to 10 s") is also caught.
  2. Simple past ("I trimmed the clip", "Done!") is not caught.
  3. Because the session rewrites claims before the judge runs, `judge.ts` `claimsEdit` no longer sees model false claims, and the eval loses that signal.
- **Fix:** Only rewrite when the claim is not supported by the ledger or `recentActions` (an earlier committed Tantra change). Use neutral replacement text ("I didn't make any change in this turn."). Record `TurnRecord.claimRewritten = true`, and have the judge count it as a model failure (not unsafe), so the metric survives.
- **Acceptance:** A test asking about an earlier committed trim keeps the true answer. A rewritten claim appears in eval results.

### N-06 · Planner repair feedback carries untrusted labels unfenced

- **Severity:** low · **Category:** security (prompt injection)
- **Where:**
  - `planning/planner.ts`: ``problems.push(...validated.issues.map((i) => `${i.stepId ?? "plan"}: ${i.code}: ${i.message}`))``, sent as a plain user message: "Your plan could not be used: …".
  - Messages contain clip labels and track names, for example `add-title.ts` (`Track ${found.track.name} has "${clipName(busy)}"…`) and `trim-clip.ts` (`${clipName} is only …`).
- **Problem:** Project text reaches the model outside `<project_data>`, in the user's own turn. Since SEC-03, the user role is exactly where injected text is most persuasive. This predates the last audit, which missed it; `add_title` (batch 5) adds more.
- **Fix:** Put issue messages in `dataBlock("tool_results", jsonUntrusted(issues))`, or quote the names with `quoteUntrusted`, and keep the instruction text outside the block.
- **Acceptance:** `injection.test.ts` plants a payload in a clip label that triggers a precondition. The repair message contains the payload only inside a fence, escaped.

### N-07 · `restore()` trusts stored data; default `projectId` collides

- **Severity:** low · **Category:** persistence
- **Where:**
  - `tantra-session.ts` `restore()`: `saved.messages` and `saved.focus` are assigned without validation (only `version === 1` is checked).
  - `threadKey()` and the ledger use `options.projectId ?? "project"`.
  - The playground's `loadWorld` restores a stored `ProjectSnapshot` into `EditorSim` without parsing it.
- **Problem:** Corrupt or older data crashes the panel. Restored user messages are treated as the user's own words (history, `phantomReferences`). A host that forgets `projectId` mixes every project's thread and ledger under one key, so undo could compare against another project's fingerprint.
- **Fix:** Zod-parse `SavedThread` and the saved snapshot, and drop them on failure. Make `projectId` required when `storage` is given, or default it to `snapshot.project.id`.
- **Acceptance:** Tests with a malformed saved thread start empty with no throw. Two sessions without `projectId` on different projects do not share a thread.

### N-08 · "Session" spend never resets

- **Severity:** low · **Category:** safety/policy semantics
- **Where:** `SavedThread.paidJobs` (`tantra-session.ts`); `policy.ts` describes `maxSpendUsdPerSession` as "media spend in one session". KNOWN_LIMITATIONS notes "a reload keeps it".
- **Problem:** Once a project's browser storage holds $10 of estimates, Autopilot asks before every paid step forever, until "Reset project". This is safe but surprising. The meaning of "session" is undefined.
- **Fix:** Define it (page load, or a rolling day), store timestamps with each cost, and expire them. Or rename the limit to "per project in this browser".

### N-09 · `runUndo` ledger write is uncaught

- **Severity:** low · **Category:** reliability
- **Where:** `executor.ts:755` `await this.recordLedger(…, "undone")`. The edit path catches its ledger errors (`:330`); the undo path does not.
- **Problem:** A storage error after a successful undo makes the run throw. The user sees "Something went wrong" although the undo happened.
- **Fix:** Add `.catch(() => undefined)`, as the edit path does.

### N-10 · Playground: undo after reload fails

- **Severity:** low · **Category:** persistence (playground)
- **Where:** `apps/tantra-playground/src/App.tsx` saves the snapshot on `project.changed`, but not `EditorSim`'s private `history`.
- **Problem:** After a reload, the restored ledger has the transaction, but `EditorSim.undo` throws `TRANSACTION_CONFLICT` ("not in the undo history"). PER-01's "undo after reload" is reported as a conflict rather than working.
- **Fix:** Persist the sim history, or say in DEMO.md and KNOWN_LIMITATIONS that undo does not survive a playground reload.

### N-11 · Voice routes have no streaming body limit

- **Severity:** low · **Category:** security (DoS)
- **Where:** `gateway/voice.ts:240-243`. It checks `content-length`, then reads `await c.req.arrayBuffer()` in full. `bodyLimit` is mounted only on `/v1/tantra/model` (`gateway.ts`).
- **Problem:** A chunked upload without `Content-Length` is buffered without limit before the size check.
- **Fix:** Mount `bodyLimit({ maxSize: MAX_VOICE_AUDIO_BYTES })` on `/v1/voice/transcribe`, and a small limit on `/v1/voice/speech`.

### N-12 · Rate limiter: shared loopback bucket, cleared wholesale

- **Severity:** low · **Category:** reliability
- **Where:** `gateway.ts` rate-limit middleware: `if (windows.size > 1000) windows.clear()`.
- **Problem:** On loopback, the playground, the eval CLI (`--live`) and voice all share one 120/min bucket. A live eval can trip it, and 429s are scored as provider errors and stop the run. Clearing every window at once resets all clients.
- **Fix:** Evict the oldest entries. Document the shared bucket, or set `TANTRA_RATE_LIMIT=0` for local eval runs.

### N-13 · `phantomReferences` bypasses; clarification runs first

- **Severity:** low · **Category:** security (prompt injection)
- **Where:** `reference-resolver.ts` `POINTING` (includes `one`, `last`, `other`, `current`, `same`, `selected`); `phantomReferences` returns `[]` whenever the request contains any of them. `tantra-session.ts` `planFromUnderstanding` resolves references, and may ask a clarification about them, **before** `withoutPhantomSteps` runs.
- **Problem:**
  - "Trim the last clip" disables the guard for that turn.
  - An injected reference that reuses words the user typed passes.
  - An injected reference can trigger a clarification question that repeats the injected name to the user.
- **Fix:** Limit `POINTING` to pronouns and demonstratives. Run the phantom filter on `u.references` before `resolveReferences`. Keep SAF-04 documented as accepted.

### N-14 · Voice and gateway defaults unverified; voice cost unpriced

- **Severity:** low · **Category:** dependency (extends DEP-03)
- **Where:** `config.ts` `voiceConfigFromEnv` (`gpt-transcribe`, `eleven_v4_turbo`, voice `JBFqnCBsd6RMkjVDRZzb`); `server.ts` `createOpenAI().transcription(...)`. Voice calls are logged as seconds and characters with no USD (documented in KNOWN_LIMITATIONS).
- **Fix:** Verify against provider docs. Add prices to `PRICES` and voice cost to the session spend if voice becomes billable in Autopilot flows.

### N-15 · Tracking docs disagree with each other and with the recordings

- **Severity:** low · **Category:** docs drift
- **Where and problem:**
  - `docs/audit/Tantra-Audit.md`: the **Summary** table still shows severities (open) for PER-01, COR-04, COR-06, COR-08, REL-06, INT-01, OBS-01, INT-02, CON-01, DEAD-01, UI-01, PERF-03, CFG-01, NIT-02, TST-05 and TST-06, while its "Review and status" table and REMAINING_WORK say they are fixed.
  - `KNOWN_LIMITATIONS.md` "Open findings" lists fixes only through batch 3, and labels the REL-03 residual (a job locked after an edit) as "COR-01 (rest)".
  - `KNOWN_LIMITATIONS.md` ("Both recorded suites: 0 unsafe changes") and the EVALS table ("0 / 0") versus `EVALS.md`: "seed-025 was recorded as unsafe… the recording was kept". The live model did run an unsafe change. Code now prevents that case, but the "0 unsafe" claim describes replay, not the recording.
- **Fix:** One status source (the audit file or REMAINING_WORK), with the other linking to it. State "0 unsafe on replay; 1 unsafe in the live recording (seed-025), now blocked in code".

### N-16 · CI-01 "fixed" lives in uncommitted changes; CI gates may be brittle

- **Severity:** low · **Category:** testing/CI
- **Where:** working tree: `.github/workflows/tantra-ci.yml`, `package.json` (`test:coverage`, `@vitest/coverage-v8`), `vitest.config.ts`, `pnpm-lock.yaml`, plus doc edits that mark CI-01 fixed.
- **Problem:**
  - None of this is committed, so no CI run has exercised it.
  - `pnpm audit --audit-level high` as a blocking step will fail the build whenever a new advisory lands upstream, unrelated to the change.
  - Coverage thresholds set just under the measured values (85/75/86/87 vs 87/77/89/90) will flake as code moves.
- **Fix:** Commit and push, then confirm a green run. Make `pnpm audit` non-blocking (`continue-on-error: true`), or run it on a schedule. Leave a few points of margin on the thresholds.

### N-17 · Unmerged `VOICE` branch with a second gateway

- **Severity:** low · **Category:** repo hygiene
- **Where:** `origin/VOICE` @ `67a9f43`, `tantra-voice-copilot/` (own `gateway/server.js`, `openai.js`, `elevenlabs.js`, `.env.example`).
- **Problem:** Two voice implementations and two gateways with provider keys. Its behaviour is now in `packages/tantra-voice` (ADR 0011). The prototype's gateway was not reviewed here.
- **Fix:** Mark the branch superseded in its README, or archive it, so nobody runs its gateway with real keys.

### N-18 · `mediaFirst` keeps step ids out of execution order

- **Severity:** low · **Category:** correctness/UX
- **Where:** `plan-validator.ts` `mediaFirst` reorders steps but keeps their ids. The plan schema and prompt say "Step ids are s1, s2, … in execution order". Previews, progress and the ledger then show `s3` before `s1`.
- **Fix:** Renumber after reordering (rewriting `@sN.` refs and `dependsOn`), or document that ids are labels, not order.

### N-19 · Demo and Workflow E pass only on the third attempt

- **Severity:** low · **Category:** reliability
- **Where:** `EVALS.md` batch 5 table: "Demo: passed on the third attempt" on both providers. The Workflow E known failures are wfe-002 and wfe-004 (Gemini).
- **Problem:** The 31 Dec live demo has about a one-in-three chance of a clean run on each attempt.
- **Fix:** Use the replay (`pnpm demo`) as the fallback in DEMO.md (already partly described), and test with Claude (TST-01).

### N-20 · IndexedDB adapter tested only against a fake

- **Severity:** low · **Category:** testing
- **Where:** `indexeddb-storage.test.ts` uses a small fake. `append` awaits a `get` inside a readwrite transaction before `put`, which relies on the transaction staying active across a microtask. That is fine in current browsers, but untested in one, and the playground has never been run by a person (KNOWN_LIMITATIONS).
- **Fix:** Add a `fake-indexeddb` run (spec-compliant) or one Playwright smoke test of reload persistence.

### N-21 · Job submit timeout can orphan a job

- **Severity:** low · **Category:** reliability, cost
- **Where:** `http-media-tools.ts` `call()` aborts `submit` after 15 s with `TOOL_UNAVAILABLE`.
- **Problem:** The job may already exist server-side. No job id is known, so nothing cancels it. The executor fails the step, and a later re-plan uses a new key.
- **Fix:** On a submit timeout, retry `submit` once with the same idempotency key (safe by contract) to learn the job id, then cancel or continue.

---

## 6. Details: previous findings still open or partially fixed

- **SAF-01 (partial):** see N-02.
- **SAF-04 (accepted, partial):** see N-13. The documentation is accurate.
- **TST-01 (open):** record `cassettes-anthropic/` once a key exists, and add it to CI. Claude is still the default provider (`config.ts` `TANTRA_PROVIDER` default `anthropic`), so the default configuration is the one not measured. Consider defaulting to a measured provider until then.
- **TST-02 (partial):** extend `copilotVariant` to multi_step, safeguard, failure_handling and follow_up. Their Copilot behaviour (await approval, then yes) is where SAF-01 and N-02 bugs live.
- **TST-05 (partial):** write multi-turn scenarios with `then`: approve, needs_approval → yes, edit-then-approve (N-02), mode switch with a plan pending, and undo after reload.
- **TST-06 (partial):** add regression tests for N-01 to N-13 as they are fixed.
- **CI-01 (partial):** see N-16.
- **COR-10, DEP-02, DEP-03, DEP-05 (open):** unchanged from the previous audit; tracked in REMAINING_WORK "Not tracked before".
- **DOC-04 / DOC-06 (partial):** see N-03 (SAFETY.md:77) and N-15.

---

## 7. Fixed items (evidence in brief)

All of the following were confirmed in code at `9a4dc43`. Each has a targeted test unless noted. The fixes are correct for the cases described in the previous audit. New problems they introduced are listed as N-items.

- **SEC-01:** loopback default, token, rate limit, body and token caps (`access.test.ts`). Residual N-01, N-11, N-12.
- **SEC-03:** project data as the first user message (`provider-wire.test.ts`).
- **SEC-04:** `idsToHandles` on read results.
- **SAF-02:** `overwriteEffects` in three safeguards and the action class (`engine.test.ts`).
- **SAF-03:** session cap, remaining budget per job, Autopilot deadline, `maxReplans` 0/1 (`limits.test.ts`). Semantics N-08.
- **SAF-05:** `paid_processing`; re-plan guard on any paid step.
- **REL-01:** approve-path catch, commit rollback, failed runs not cached. Residual N-09.
- **REL-02, REL-03, COR-01, COR-02, COR-03:** as in the table (`media.test.ts`, `limits.test.ts`, `session.test.ts`, `resolver.test.ts`).
- **PER-01:** IndexedDB adapter, saved thread and spend, qualified undo reply. Residuals N-07, N-10, N-20.
- **TST-03, TST-04:** stricter judge; injection and safeguard scenarios can't be known failures. Caveat N-05.
- **Low items:** COR-04 to COR-09, REL-04 to REL-07, PERF-01, PERF-03, INT-01, INT-02, OBS-01, CON-01, CON-02, CFG-01, UI-01, NIT-01, NIT-02, DEP-01.
- **Docs:** DOC-01, 02, 03, 05, 07, 08.

---

## 8. Docs and evals check

- **Eval results are current.** Both sets are recorded on prompts `v11`: 105 scenarios (85 written plus 20 Copilot variants), 107 cassette files each.
  - `cassettes/v11/known-failures.json`: rte-001, seed-027, wfe-002, wfe-004.
  - `cassettes-openai/v11/known-failures.json`: fail-005, fail-006, seed-006, time-001.

  Both match "101/105" in `EVALS.md` and REMAINING_WORK. No injection or safeguard scenario is a known failure.

- **Docs that are now accurate:** INTEGRATION (gateway, storage), ADR 0003, ADR 0005 (as-built note), PLAN (historical banner), CONTRACTS (0.2.0, voice 0.1.0), new ADR 0011 (voice), and SAFETY, except line 77 (N-03).
- **Drift:** N-15 (tracking tables, "0 unsafe" wording), N-16 (uncommitted CI claim).

---

## 9. Backlog (already tracked; still open)

- **Integration** (Persons 1–3): real `EditorPort` adapter; job service; Person 2's gateway (budgets, fallback: SEC-02); server-side `decide()` re-check; panel mounting; project-database storage.
- **Keys:** Claude eval run and prompt-cache target (TST-01); ElevenLabs live test; real microphone and speaker trial.
- **Decisions awaiting sign-off:** volume unit; user edits during a Tantra transaction; safeguard thresholds; transcripts and voice audio sent to providers; word timestamps; head-trim, insert and transition semantics; COR-10 sync.
- **Product gaps:** captions tool, history panel, redo, resume after tab close, drop-frame timecode, one sequence, segment-level transcripts, trim-gap ripple offer, dropped read tools.
- **Hygiene:** DEP-02, DEP-03 (and N-14), DEP-05 build step; a manual browser walkthrough of DEMO.md.

---

## 10. Suggested order of work

1. **Voice safety:** N-03 (no cancel while executing; speak `turn.spoken`), N-04 (confirm raising autonomy; stricter spoken approval).
2. **Money:** N-02 (stale re-approval goes through `replanAfterFailure` and the spend guard), N-21.
3. **Gateway:** N-01 (Host check or always-on token), N-11, N-12.
4. **Rule 5 guard:** N-05 (ledger-aware rewrite, neutral text, metric for evals).
5. **Injection hardening:** N-06 (fence repair feedback), N-13 (phantom filter before resolution; narrower `POINTING`).
6. **Persistence:** N-07, N-09, N-10, N-20, N-08 (define "session").
7. **CI:** commit and verify batch 8, with a non-blocking audit and threshold margin (N-16). Then TST-02 and TST-05 extensions, with regression tests for every N-item (TST-06).
8. **Docs:** reconcile the tracking tables and the "0 unsafe" wording (N-15); fix SAFETY.md:77 after N-03. Archive the `VOICE` branch (N-17). Decide N-18.
9. **When unblocked:** TST-01 (Claude), SEC-02 (Person 2), COR-10 (Person 1), DEP-02/03/05.
