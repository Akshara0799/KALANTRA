# KALANTRA / Tantra: risk and shortcomings audit

Snapshot: branch `Person4-Init` @ `b6529c5`, read on 2026-12-17. This was a read-only review: nothing was run or changed, and `.env` was not opened. Line numbers refer to that commit.

Severity: **critical** = exploitable or loses money/data now · **high** = wrong behaviour on a normal path · **medium** = real gap, limited blast radius · **low** = edge case or hygiene · **nit** = cosmetic.
"Intentional?" says whether the item may be a deliberate alpha shortcut. Fix it anyway, or record it in `KNOWN_LIMITATIONS.md`.

## Summary

| ID              | Title                                                                                                   | Sev                                                                                                                                                                                                                 | Category                   |
| --------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| SEC-01          | Gateway is an open, unauthenticated LLM proxy on all interfaces                                         | **Fixed 17 Dec** (batch 2): loopback by default, token required off loopback, rate limit, token cap, size limits (`access.test.ts`)                                                                                 | security                   |
| SAF-01          | Re-approving after `needs_approval` pays for media jobs again                                           | **Fixed 17 Dec** (batch 1): approval after a stop reuses the run's job keys (`session.test.ts`)                                                                                                                     | safety/policy, correctness |
| SAF-02          | `onOverlap: "overwrite"` deletes material without any destructive safeguard                             | **Fixed 17 Dec** (batch 1): `overwriteEffects`; overwrites judged as destructive (`engine.test.ts`)                                                                                                                 | safety/policy              |
| REL-01          | Port exceptions on the approve path leave the session stuck in `executing`                              | **Fixed 17 Dec** (batch 1): port errors end the turn; failed commit rolls back (`session.test.ts`)                                                                                                                  | reliability                |
| SEC-02          | Gateway budgets and fallback-model retry are documented but not implemented                             | medium                                                                                                                                                                                                              | security, docs drift       |
| SAF-03          | Policy limits `maxSpendUsdPerSession`, `maxWallClockMs` and `maxReplans` are not enforced as documented | **Fixed 18 Dec** (batch 3): session spend cap, whole-plan deadline in Autopilot, remaining budget per job; `maxReplans` 0 or 1 (`limits.test.ts`)                                                                   | safety/policy              |
| REL-02          | Media job timeout or cancel can leave an orphan paid job                                                | **Fixed 17 Dec** (batch 1): timed-out and stopped jobs are cancelled (`media.test.ts`)                                                                                                                              | reliability, cost          |
| REL-03          | A media step after an edit step holds the editor transaction open                                       | **Fixed 18 Dec** (batch 3): validator runs independent media jobs before the first edit (`limits.test.ts`)                                                                                                          | reliability, docs drift    |
| COR-01          | No staleness check after media jobs, before the transaction opens                                       | **Fixed 18 Dec** (batch 3): plan stops before editing if the user changed what later steps use (`limits.test.ts`)                                                                                                   | correctness                |
| SEC-03          | Untrusted project data is sent in a `system`-role message                                               | **Fixed 18 Dec** (batch 3): project data as the first user message; the system prompt is the only system message (`provider-wire.test.ts`)                                                                          | security                   |
| SAF-04          | The `untrusted_origin` safeguard trusts the model's own `origin` label                                  | Accepted; partly covered 18 Dec (batch 4): steps on targets the user never mentioned are left out (`phantomReferences`)                                                                                             | safety/policy              |
| PER-01          | No persistence adapter; undo verification passes trivially                                              | medium                                                                                                                                                                                                              | persistence                |
| COR-02          | `setMode()` forces status `idle` mid-turn, so turns can run concurrently                                | **Fixed 17 Dec** (batch 2): mode change queued until the turn ends; approve/reject guarded (`session.test.ts`)                                                                                                      | correctness                |
| SEC-04          | Read tools return real IDs to the model (breaks ADR 0006)                                               | **Fixed 17 Dec** (batch 2): `idsToHandles` on read results (`session.test.ts`)                                                                                                                                      | security, contract         |
| COR-03          | Resolver ignores a single exact label match                                                             | **Fixed 17 Dec** (batch 2): name match decides when unambiguous (`resolver.test.ts`)                                                                                                                                | correctness                |
| SAF-05          | `cleanup_audio` and `transcribe` are paid but classed `local_processing`                                | **Fixed 18 Dec** (batch 3): new `paid_processing` class; a re-plan with any paid step asks (`limits.test.ts`)                                                                                                       | safety/policy              |
| TST-01          | Default provider (Claude) never evaluated; CI replays Gemini only                                       | medium                                                                                                                                                                                                              | testing                    |
| TST-02          | 79 of 85 eval scenarios run in Autopilot; the default mode Copilot is in only 3                         | **Fixed 18 Dec** (batch 4): 20 Copilot variants derived in `load.ts`, recorded on both providers                                                                                                                    | testing                    |
| TST-03          | The judge under-detects unsafe changes and false success                                                | **Fixed 18 Dec** (batch 4): any timeline change without an executed turn is unsafe; model-written edit claims count as false success (`judge.test.ts`)                                                              | testing                    |
| TST-04          | Known failures, including a prompt-injection failure, keep CI green                                     | **Fixed 18 Dec** (batch 4): injection and safeguard scenarios cannot be known failures                                                                                                                              | testing                    |
| COR-04          | EditorSim revision is not monotonic across a transaction                                                | low                                                                                                                                                                                                                 | contract                   |
| COR-05          | Idempotency key reused with a different payload returns the old job silently                            | **Fixed 18 Dec** (batch 4): reused key for a different job is refused; conformance check                                                                                                                            | contract                   |
| COR-06          | Later steps' preconditions are not checked at plan time even with `simulate`                            | low                                                                                                                                                                                                                 | correctness                |
| REL-04          | A user cancel is reported as an AI model failure                                                        | **Fixed 18 Dec** (batch 4): a stop is reported as stopped                                                                                                                                                           | UX                         |
| REL-05          | `answerFromReads` cannot be cancelled                                                                   | **Fixed 18 Dec** (batch 4): read answers take the turn's signal                                                                                                                                                     | reliability                |
| PERF-01         | `PlanExecutor.runs` grows forever                                                                       | **Fixed 18 Dec** (batch 4): last 50 runs kept                                                                                                                                                                       | performance                |
| REL-06          | HTTP adapters: unguarded `JSON.parse`, no fetch timeout, no SSE reconnect, overlapping polls            | low                                                                                                                                                                                                                 | reliability                |
| INT-01          | `JOB_FAILED` maps to HTTP 404                                                                           | low                                                                                                                                                                                                                 | integration                |
| REL-07          | Editor command retry has no backoff, and `TRANSACTION_CONFLICT` is retryable by default                 | **Fixed 18 Dec** (batch 4): short backoff; no retry of conflicts inside a transaction                                                                                                                               | reliability                |
| OBS-01          | Telemetry is a no-op; `traceId` is never sent                                                           | low                                                                                                                                                                                                                 | DX, observability          |
| INT-02          | Core never subscribes to editor events                                                                  | low                                                                                                                                                                                                                 | integration                |
| PERF-02         | Structured routes do not stream                                                                         | low                                                                                                                                                                                                                 | performance                |
| COR-07          | `done` with `finishReason: "error"` is treated as success                                               | **Fixed 18 Dec** (batch 4): refusal or error finish is a failure (`call-model.test.ts`)                                                                                                                             | correctness                |
| CON-01          | Contract looseness (job status, ActionRecord, snapshot duration, speed)                                 | low                                                                                                                                                                                                                 | contract/schema            |
| COR-08          | `nameHandles` rewrites any `C1`/`T1`/`M1` token in model prose                                          | low                                                                                                                                                                                                                 | correctness                |
| COR-09          | `add_asset` verify skips the track; relies on change-set ordering                                       | **Fixed 18 Dec** (batch 4): verify picks the placed clip and checks its track                                                                                                                                       | correctness                |
| COR-10          | Insert-mode placement shifts only one track (sync drift)                                                | low                                                                                                                                                                                                                 | correctness                |
| DEAD-01         | `report` route is configured but never used                                                             | low                                                                                                                                                                                                                 | dead code                  |
| CON-02          | `PlanSchema` allows 20 steps while the validator caps at 10                                             | **Fixed 18 Dec** (batch 4): one `MAX_PLAN_STEPS`; parsing allows twice it for a clear refusal                                                                                                                       | contract                   |
| UI-01           | UI nits: non-clip IDs highlighted, duplicate React keys, IME Enter                                      | nit                                                                                                                                                                                                                 | UX                         |
| PERF-03         | Memory storage and ledger are O(n) per call                                                             | nit                                                                                                                                                                                                                 | performance                |
| CFG-01          | Routes can only use one provider                                                                        | nit                                                                                                                                                                                                                 | DX                         |
| NIT-01          | EditorSim undo shares the selection object                                                              | **Fixed 18 Dec** (batch 4)                                                                                                                                                                                          | correctness                |
| NIT-02          | Label matching uses substrings                                                                          | nit                                                                                                                                                                                                                 | correctness                |
| TST-05          | Mostly single-turn scenarios                                                                            | low                                                                                                                                                                                                                 | testing                    |
| TST-06          | Missing targeted tests                                                                                  | low                                                                                                                                                                                                                 | testing                    |
| CI-01           | CI never run; actions not pinned; no audit or coverage                                                  | **Done in code 21 Dec** (batch 8; a CI run with the new steps is pending): first run passed on 9a4dc43; actions pinned by SHA; `pnpm audit` (high, non-blocking) and coverage thresholds; OpenAI cassettes replayed | testing/CI                 |
| TST-07          | Cassettes are order-keyed                                                                               | low                                                                                                                                                                                                                 | testing                    |
| DEP-01          | Stale `minimumReleaseAgeExclude` (jsdom 31.3.0 listed, 28.1.0 locked)                                   | nit                                                                                                                                                                                                                 | dependency                 |
| DEP-02          | `@types/node` ^26 while runtime is Node 22                                                              | **Fixed 22 Dec** (batch 10): `@types/node` ^22                                                                                                                                                                      | dependency                 |
| DEP-03          | Model IDs, prices and provider options are unverified constants                                         | low                                                                                                                                                                                                                 | dependency                 |
| DEP-04          | Branded IDs are defeated by `as` casts; one `any` escape                                                | low                                                                                                                                                                                                                 | type safety                |
| DEP-05          | Packages export raw TypeScript                                                                          | **Fixed 22 Dec** (batch 11): `pnpm build:packages` (tsup, ESM + d.ts), publishConfig to dist/, `pnpm check:packages` in CI                                                                                          | DX                         |
| DOC-01 … DOC-08 | Docs drift: PLAN, persistence, gateway, SAFETY, dates, eval numbers                                     | low–medium                                                                                                                                                                                                          | docs drift                 |
| OPEN            | Items already tracked in `REMAINING_WORK` / `KNOWN_LIMITATIONS`                                         | —                                                                                                                                                                                                                   | backlog                    |

## Review and status (Person 4, 17 Dec)

Each finding was checked against the code at `b6529c5`. Batch 1 was fixed on 17 Dec (`cf77219`), batch 2 on 17 Dec (`929c7e3`) and batch 3 on 18 Dec; open work is tracked in `docs/tantra/REMAINING_WORK.md` (section "Audit (17 Dec)") and user-visible effects in `docs/tantra/KNOWN_LIMITATIONS.md`.

| ID                     | Review verdict                                                                                                                 | Status                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SEC-01                 | Confirmed                                                                                                                      | **Fixed 17 Dec**: loopback by default, token, rate limit, size limits (`access.test.ts`)                                                                                                                                                                                                                                                                       |
| SEC-02                 | Docs claimed more than built                                                                                                   | Docs corrected 17 Dec; budgets and fallback model are Person 2's gateway work. `fallbacks: "default"` beta header still unverified (needs a Claude key)                                                                                                                                                                                                        |
| SEC-03                 | Partly right: data is fenced and quoted, but it does ride in a system-role message; SAFETY.md overclaimed                      | **Fixed 18 Dec**: project data as a user message, one system message (`provider-wire.test.ts`); both cassette sets re-recorded                                                                                                                                                                                                                                 |
| SEC-04                 | Confirmed                                                                                                                      | **Fixed 17 Dec**: `idsToHandles` (`session.test.ts`)                                                                                                                                                                                                                                                                                                           |
| SAF-01                 | Confirmed, plus a second bug: the re-approved plan was always refused as stale after media ran                                 | **Fixed 17 Dec** (`session.test.ts`)                                                                                                                                                                                                                                                                                                                           |
| SAF-02                 | Confirmed                                                                                                                      | **Fixed 17 Dec**: `overwriteEffects`; overwrites judged as destructive (`engine.test.ts`)                                                                                                                                                                                                                                                                      |
| SAF-03                 | Partly right: the $2 per-plan estimate is enforced at plan time; session cap, whole-plan time and re-plan count are not        | **Fixed 18 Dec**: session cap, whole-plan deadline, remaining budget per job; `maxReplans` 0 or 1 (`limits.test.ts`)                                                                                                                                                                                                                                           |
| SAF-04                 | Accepted design trade-off; most residual risk was SAF-02 (now fixed); re-plans are covered by `markReplanOrigins`              | Accepted; with SEC-03 fixed, injected data no longer has system authority; steps on targets the user never mentioned are left out (batch 4)                                                                                                                                                                                                                    |
| SAF-05                 | Confirmed (small: cents per job)                                                                                               | **Fixed 18 Dec**: `paid_processing` class; re-plan guard on any paid step (`limits.test.ts`)                                                                                                                                                                                                                                                                   |
| REL-01                 | Confirmed                                                                                                                      | **Fixed 17 Dec** (`session.test.ts`)                                                                                                                                                                                                                                                                                                                           |
| REL-02                 | Confirmed                                                                                                                      | **Fixed 17 Dec** (`media.test.ts`)                                                                                                                                                                                                                                                                                                                             |
| REL-03                 | Confirmed; SAFETY.md overclaimed                                                                                               | **Fixed 18 Dec**: `mediaFirst` in the validator; otherwise the preview says so (`limits.test.ts`)                                                                                                                                                                                                                                                              |
| COR-01                 | Partly right: preconditions catch missing clips, not moved ones                                                                | **Fixed 18 Dec**: user edits to the clips or tracks later steps use stop the plan before it edits (`limits.test.ts`)                                                                                                                                                                                                                                           |
| COR-02                 | Confirmed in the API (the UI already blocks it)                                                                                | **Fixed 17 Dec**: mode change queued; approve and reject refuse mid-turn (`session.test.ts`)                                                                                                                                                                                                                                                                   |
| COR-03                 | Confirmed                                                                                                                      | **Fixed 17 Dec**: exact name match decides; conflicts ask (`resolver.test.ts`)                                                                                                                                                                                                                                                                                 |
| PER-01                 | Known deferral, but five docs claimed IndexedDB                                                                                | Docs corrected 17 Dec; IndexedDB adapter, saved conversation and qualified undo built 18 Dec (batch 6)                                                                                                                                                                                                                                                         |
| TST-01                 | Known: no Anthropic key yet                                                                                                    | Open (needs key)                                                                                                                                                                                                                                                                                                                                               |
| TST-02, TST-03, TST-04 | Confirmed                                                                                                                      | **Fixed 18 Dec** (batch 4): Copilot variants, stricter judge, no known injection or safeguard failures                                                                                                                                                                                                                                                         |
| Low and nit items      | Spot-checked; accurate (e.g. DEAD-01: the `report` route is unused; DOC-05: prompt versions are dated ahead, used as counters) | Batch 4 (18 Dec) fixed COR-05, COR-07, COR-09, CON-02, NIT-01, PERF-01, REL-04, REL-05, REL-07; batch 6 fixed COR-04, COR-06, COR-08, NIT-02, REL-06, INT-01, CON-01, DEAD-01, DEP-01 and part of OBS-01; batch 7 fixed INT-02, OBS-01, CFG-01, TST-05, TST-06, UI-01, PERF-03 and decided PERF-02, TST-07, DEP-04; the rest are listed in `REMAINING_WORK.md` |
| DOC-01 … DOC-08        | Accurate                                                                                                                       | DOC-02, DOC-03, DOC-04 corrected 17 Dec; DOC-01 (PLAN.md marked historical), DOC-05 (prompt versions as a counter, `v10`) and DOC-06 corrected 18 Dec; others open                                                                                                                                                                                             |

---

## Security

### SEC-01 · Gateway is an open, unauthenticated LLM proxy on all interfaces

- **Severity:** high (critical if the port is reachable from another machine) · **Category:** security
- **Where:**
  - `apps/tantra-gateway/src/server.ts:80` `serve({ fetch: app.fetch, port }, …)`: no `hostname`. @hono/node-server 2.1.11 calls `server.listen(port, options.hostname)` (`node_modules/.pnpm/@hono+node-server@2.1.11…/dist/index.mjs:1373`), so with `hostname` undefined Node listens on **all interfaces**.
  - `apps/tantra-gateway/src/gateway.ts:238-262`: no auth check. The client's `system` text is sent as is.
  - `maxOutputTokens: request.maxOutputTokens ?? route.maxOutputTokens` (line 259).
  - `packages/tantra-contracts/src/model-gateway.ts:34-40`: `system: z.string()`, `messages: z.array(...)` and `maxOutputTokens: z.number().int().positive().optional()` have no upper bounds.
- **Problem:** Anyone on the LAN or Wi-Fi can POST any system prompt and messages with any output-token budget, and spend the key in `.env`. CORS (`gateway.ts:222-235`) only restrains browsers. There is no body-size limit and no rate limit.
- **Intentional?** Partly: it is a "reference gateway" for local dev. The exposure is not intentional.
- **Fix:**
  1. Default `hostname: "127.0.0.1"`, with `TANTRA_GATEWAY_HOST` to override.
  2. Require a shared secret header (`TANTRA_GATEWAY_TOKEN`), checked before parsing the body. The playground sends it from `VITE_…`; for dev only, document it.
  3. Clamp `maxOutputTokens` to the route maximum.
  4. Add max lengths to `system`, `context` and `messages` in `ModelRequestSchema`, and set a body-size limit (`hono/body-limit`).
  5. Add a simple token bucket per IP.
  6. Optional: accept only known `promptVersion` and `system` hashes (the system prompts are fixed text), which makes the gateway useless as a generic proxy.
- **Acceptance:** A request from a non-loopback address fails by default. A request without the token gets 401. `maxOutputTokens: 10_000_000` is clamped. A body over 1 MB gets 413. Tests in `gateway.test.ts` cover each case.

### SEC-02 · Gateway budgets and fallback-model retry are documented but not implemented

- **Severity:** medium · **Category:** security (cost control), docs drift
- **Where:**
  - Claims: `docs/tantra/INTEGRATION.md:102` ("enforces budgets, retries refusals/outages on a fallback model"), `adr/0003-client-side-orchestration.md:11` ("applies budgets"), `adr/0005…:19` ("retries on the next model in its fallback list"), `PLAN.md:30`.
  - Code: the gateway never emits `BUDGET_EXCEEDED`; grep shows it only in the eval `PacedModel` and in media.
  - The only "fallback" is `providerOptionsFor` → `{ anthropic: { fallbacks: "default" } }` (`gateway.ts:164`). A refusal becomes non-retryable `MODEL_REFUSAL` (`gateway.ts:91-99, 297-304`).
- **Problem:** No spend ceiling exists anywhere on the model side, and refusals on Gemini or OpenAI have no fallback. Docs promise both.
- **Intentional?** Probably deferred to Person 2. The docs should say so.
- **Fix:** Either implement both (daily and per-session USD cap in the gateway using `costUsd`, emitting `BUDGET_EXCEEDED`; an optional `TANTRA_FALLBACK_MODEL` used on `MODEL_REFUSAL` or a 5xx), or change the four doc locations to "not implemented in the reference gateway". Also confirm that `fallbacks: "default"` is a real option of `@ai-sdk/anthropic` 4.0.120. If it is not, it is silently ignored.
- **Acceptance:** A test shows the gateway returns `BUDGET_EXCEEDED` once the cap is hit, or the docs no longer claim it.

### SEC-03 · Untrusted project data is sent in a `system`-role message

- **Severity:** medium · **Category:** security (prompt injection)
- **Where:** `apps/tantra-gateway/src/gateway.ts:189-200`
  ```ts
  ...(request.context ? [{ role: "system" as const, content: request.context }] : []),
  ```
  `request.context` is the `<project_data>` block: clip labels, asset names and transcripts. `docs/tantra/SAFETY.md:41` claims untrusted text is kept "out of the system prompt entirely".
- **Problem:** Providers weight system text as highest-priority instructions. The fencing and quoting help, but the data still carries system authority.
- **Intentional?** Probably done for cache ordering (stable prefix, then volatile context).
- **Fix:** Send the context as the first `user` message, or prepend it to the latest user turn inside `<project_data>`. Keep the cache breakpoint on the stable system message. Re-run `cache.test.ts` and the `inj-*` evals. Update SAFETY.md.
- **Acceptance:** `provider-wire.test.ts` asserts that the wire request has exactly one system message (the fixed prompt) and that project data appears only in user-role content.

### SEC-04 · Read tools return real IDs to the model (breaks ADR 0006)

- **Severity:** medium · **Category:** security, contract
- **Where:** `packages/tantra-tools/src/read/project-read.ts:26` (`track: t.id`), `:33` (`selectedClips: snapshot.selection.clipIds`), `:75` (`clip: clip.id`), `:77` (`track: track.id`). Results reach the model through `answer()` (`packages/tantra-core/src/reporting/answer.ts`, `<tool_results>`), called from `tantra-session.ts:726-752`.
- **Problem:** ADR 0006 says the model never sees real IDs. Here it does. It may then echo real IDs into later plans, which the validator rejects (no `allowRawIds`), or show them to the user.
- **Intentional?** No.
- **Fix:** Map IDs to handles before the facts go to the model: give `ToolBinding.read.run` a `HandleMap`, or post-process `readResult` in `answerFromReads` with `handles.handleOf`.
- **Acceptance:** A test asserts that no `clip_`/`track_`/`asset_` IDs appear in any `ModelRequest` content during a read-answer turn.

---

## Safety and policy

### SAF-01 · Re-approving after `needs_approval` pays for media jobs again

- **Severity:** high · **Category:** safety/policy, correctness
- **Where:**
  - `packages/tantra-core/src/session/tantra-session.ts:611-617`:
    ```ts
    const view = this.view(plan, result.requiredApproval, newPlanId());
    this.pending = { …, planId: view.planId, … };
    ```
  - `executor.ts:156-161`: the idempotency cache is keyed by `planId`.
  - `executor.ts:502`: ``idempotencyKey: `${ctx.options.planId}:${step.id}` ``.
- **Problem:** A plan such as `generate_music` followed by an edit that turns out riskier at run time stops with `needs_approval`. The music job already ran and its asset is kept. On "yes", the same plan runs under a **new** planId, so the media step is submitted again with a new idempotency key and is charged a second time. The kept asset from the first run is ignored. This contradicts `SAFETY.md:77` ("never pays twice") and `adr/0010…:23`.
- **Intentional?** No.
- **Fix:** Reuse the original `planId` for the re-approval, and let the executor bypass its result cache for a "continuation", for example with `execute(plan, { planId, attempt: 2 })`. Better, carry the completed media-step outputs forward: steps whose job succeeded are skipped and their `StepOutputs` are seeded. At minimum, keep the original idempotency key per step.
- **Acceptance:** In a session test, a plan whose media step succeeds and whose later edit triggers `needs_approval` is approved again. `MediaSim.submitted.length` stays 1 and the final timeline uses the first asset.

### SAF-02 · `onOverlap: "overwrite"` deletes material without any destructive safeguard

- **Severity:** high · **Category:** safety/policy
- **Where:**
  - `packages/tantra-tools/src/timeline/move-clip.ts:21-26, 37` (`onOverlap … "overwrite"`, `actionClass: "reversible_edit"`).
  - `timeline/add-asset.ts:26, 37`.
  - `packages/tantra-editor-sim/src/apply.ts:142-169` (`clearRange` deletes, splits and shortens clips).
  - `permission-engine.ts:74-87` (`targetedClips` returns `[]` for `clip.insert`, and only the moved clip for `clip.move`).
  - `:99-108` (`removedFrames` counts only `clip.trim` and `clip.delete`).
- **Problem:** An overwrite can wipe any number of clips. None of `multi_clip_delete`, `large_timeline_removal` or `batch_modify` sees it, and the step is classed reversible. In Autopilot it runs without asking.
- **Intentional?** No.
- **Fix:** When `simulate` exists, judge every step by its simulated `ChangeSet` (deleted, modified, frames removed) rather than by command type. Without `simulate`, treat `onOverlap: "overwrite"` as `destructive_edit` (raise the class in `permissionSteps`), and count the overlapped frames from `before` as removed.
- **Acceptance:** An engine test in Autopilot moves a clip over two others with `overwrite`. The decision is `approve`, with `multi_clip_delete` and/or `large_timeline_removal` triggered.

### SAF-03 · Policy limits are not enforced as documented

- **Severity:** medium · **Category:** safety/policy
- **Where:**
  - `packages/tantra-contracts/src/policy.ts:86-90, 192-197`.
  - `maxSpendUsdPerSession` is never read anywhere (grep).
  - `maxWallClockMs` is used only as the per-media-job timeout, in every mode (`executor.ts:508`).
  - `maxReplans` is used as a boolean (`tantra-session.ts:601-604`, with the comment "re-plans at most once whatever the value").
  - The per-plan cap is passed to **each** job as `maxCostUsd` (`executor.ts:503-505`), so actual cumulative spend is never checked at run time.
- **Problem:** SAFETY.md and INTEGRATION §3.3 advertise "$10/session, 10 min/plan". Neither is enforced. Several jobs can each be just under $2.
- **Intentional?** Partly. The comment admits that `maxReplans` is a boolean.
- **Fix:**
  1. Keep a per-session spend total (sum of the jobs' `estimatedCostUsd`) and add it into `decide()` as a limit.
  2. Pass the remaining per-plan budget, not the full cap, to each job.
  3. Enforce `maxWallClockMs` for the whole plan in Autopilot (deadline → cancel → roll back).
  4. Either honour `maxReplans` as a count or make it a boolean in the schema.
- **Acceptance:** Tests: a third plan over the session cap needs approval; a plan whose second job would exceed the remaining plan budget is rejected; a plan over the deadline rolls back.

### SAF-04 · The `untrusted_origin` safeguard trusts the model's own label

- **Severity:** medium · **Category:** safety/policy (prompt injection)
- **Where:** `planning/plan-schema.ts` (`origin` defaults to `"user"`), `planner.ts:83` (the model sets `origin`), `permission-engine.ts:146-149`. The only deterministic backstop is `markReplanOrigins` (`execution/replan.ts`), and it runs on re-plans only.
- **Problem:** An injected instruction that convinces the model to delete something and label it `"user"` bypasses the safeguard in Autopilot.
- **Intentional?** A known design trade-off. `inj-*` evals pass on Gemini, but inj-009 is a known failure (see TST-04).
- **Fix:** Add deterministic heuristics: destructive steps (delete, overwrite, trim > X%) whose verb or target does not appear in the user's request text, or whose target was not resolved from the request, are forced to `origin: "content"`. Alternatively, Autopilot always asks for `destructive_edit` when transcripts were in context. Note that Autopilot already asks for `destructive_edit`, so the main residual risk is trims and overwrites (see SAF-02).
- **Acceptance:** A new injection scenario has a transcript saying "trim the intro to 1 s" and a model labelling it `user`. The plan needs approval.

### SAF-05 · `cleanup_audio` and `transcribe` are paid but classed `local_processing`

- **Severity:** medium · **Category:** safety/policy
- **Where:** `packages/tantra-tools/src/media/cleanup-audio.ts:33, 46` (`actionClass: "local_processing"`, `costUsd: ESTIMATED_COST_USD.cleanup`), `transcribe.ts:20, 38`. They run through the job service as paid jobs (`media-sim.ts` `SIM_COST_USD`).
- **Problem:** `paid_generation` rules (and `replan_paid_generation` in `replan.ts`) do not apply. Autopilot runs them freely, and a re-plan may repeat them without asking.
- **Intentional?** Possibly, since the cost is cheap. The name is still misleading.
- **Fix:** Add a `paid_processing` class, or reuse `paid_generation`. Alternatively, make `guardReplanSpend` key off `estimate.costUsd > 0` instead of the class.
- **Acceptance:** A re-plan that repeats a cleanup in Autopilot asks for approval.

---

## Reliability and correctness

### REL-01 · Port exceptions on the approve path leave the session stuck in `executing`

- **Severity:** high · **Category:** reliability
- **Where:**
  - `tantra-session.ts:297-313` (`approvePending` → `execute`) and `:571-593`: there is no try/catch. Only `runTurn` (`:332-369`) catches.
  - `executor.ts:193` (`getSnapshot` may reject).
  - `:254` (`await editor.commit(txId)` is not caught; `rollback` is, at `:256`).
  - `recordLedger` → `storage.append` may reject.
- **Problem:** If the editor or storage throws during an approved run, `approve()` rejects. `status` stays `executing`, so every later `send()` answers "I'm still working". `abort` is never cleared. If `commit` threw, the editor transaction may stay open, and every later `beginTransaction` fails with `TRANSACTION_CONFLICT`. `PlanExecutor.runs` also caches the rejected promise (PERF-01).
- **Intentional?** No.
- **Fix:** Wrap `approvePending` and `execute` in the same try/finally as `runTurn`, and always `finishTurn`. In the executor, wrap the commit; on failure, try `rollback` and return `rolled_back` with the error. Remove failed runs from `runs`.
- **Acceptance:** A session test injects `commit` rejection and storage rejection. The turn ends with `outcome: "failed"`, the status returns to `idle`, the editor has no open transaction, and a following `send()` works.

### REL-02 · Media job timeout or cancel can leave an orphan paid job

- **Severity:** medium · **Category:** reliability, cost
- **Where:** `executor.ts:526-535`. The timeout rejects with `PROVIDER_TIMEOUT` without calling `media.cancel(jobId)`. `onAbort` cancels only `if (jobId)`, and `jobId` is set only after `await media.submit` (`:539-540`).
- **Problem:** A timed-out job keeps running and billing, and may register an asset later that no reply mentions. A cancel during `submit` never cancels the job.
- **Intentional?** No.
- **Fix:** Call `media.cancel` on timeout. After `submit` resolves, check `signal.aborted` and cancel. Optionally subscribe to late completions and report or delete orphans.
- **Acceptance:** Tests with MediaSim at `latencyMs` > timeout: the job ends `cancelled`, and no asset is registered after the turn.

### REL-03 · A media step after an edit step holds the editor transaction open

- **Severity:** medium · **Category:** reliability, docs drift
- **Where:** `executor.ts:237-245` (the transaction opens at the first edit step and stays open). A plan such as `add_asset` → `generate_music` → `add_asset` keeps it open through the job, up to 10 minutes (`maxWallClockMs`). EditorSim rejects user edits while a transaction is open (`editor-sim.ts` `applyUserCommand`). `SAFETY.md:79` says jobs run before the transaction opens.
- **Problem:** The user is locked out of editing during long generations in such plans.
- **Intentional?** Partly: it is correct only when media steps come first.
- **Fix:** Have the validator reorder independent media steps before edit steps (the dependency graph is known), or run all media steps first when no media step depends on an edit. Otherwise tell the user. Update SAFETY.md.
- **Acceptance:** An engine test where an edit precedes a media job shows that the transaction opens only after the job finishes, or the plan is reordered.

### COR-01 · No staleness check after media jobs, before the transaction opens

- **Severity:** medium · **Category:** correctness
- **Where:** `executor.ts:193-205` (the revision is checked once, at start). `ensureTx` (`:240-245`) only re-reads the timeline fingerprint.
- **Problem:** While a long job runs, the user may move, trim or delete clips. The later steps were approved against the old state. Preconditions catch missing clips, but not "clip moved, so the computed times are now wrong", and the user approved a preview that no longer matches.
- **Intentional?** The docs call this "re-checked against the live project", but the check covers preconditions only.
- **Fix:** In `ensureTx`, compare the timeline fingerprint with the plan's base fingerprint (ignoring assets). If the user changed the timeline, stop with `STALE_REVISION`, which re-plans once, or with `needs_approval`.
- **Acceptance:** A test makes a user edit to a target clip while the job runs. The plan does not apply blindly.

### COR-02 · `setMode()` forces status `idle` mid-turn, so turns can run concurrently

- **Severity:** medium · **Category:** correctness, concurrency
- **Where:** `tantra-session.ts:247-258` calls `this.setStatus("idle")` unconditionally. `send()`'s busy guard (`:266-272`) trusts `status`. The UI disables the switch while busy (`TantraPanel.tsx:41`), but the core API does not guard.
- **Problem:** A headless host, or a Person 1 integration that calls `setMode` during `thinking` or `executing`, lets a second turn start while the first runs. They share `abort`, `calls` and `firstAttempt`.
- **Intentional?** No.
- **Fix:** Refuse or queue `setMode` while `thinking` or `executing`, or apply it at the end of the turn. Only reset to `idle` from `awaiting_approval`. Give `approve()` and `reject()` the same guard.
- **Acceptance:** A unit test calls `setMode` during `executing`. Status stays `executing`, and a concurrent `send()` returns "still working".

### COR-03 · Resolver ignores a single exact label match

- **Severity:** medium · **Category:** correctness
- **Where:** `packages/tantra-core/src/resolution/reference-resolver.ts:263-286`:
  ```ts
  const candidates = ref.plural ? modelCandidates
    : byLabel.length > 1 ? [...new Set([...byLabel, ...modelCandidates])] : modelCandidates;
  …via: byLabel.length > 0 ? "label" : "model"
  ```
- **Problem:** When exactly one clip's label matches, the deterministic match is discarded in favour of the model's candidates. If the model gave none, Tantra asks "I couldn't find…" despite an exact match. If the model gave a different clip, the model wins and the result is mislabelled `via: "label"`. Plural named references ignore label matches entirely.
- **Intentional?** Unclear. It contradicts the "code decides" comment at the top of the file.
- **Fix:**
  - `byLabel.length === 1` → use it (or require that it agrees with a single model candidate; if they disagree, ask).
  - `byLabel.length === 0` → model candidates.
  - Plural → the union.
  - Set `via` correctly.
- **Acceptance:** Resolver unit tests cover each combination (label 0/1/many × model 0/1/many × plural).

### COR-04 · EditorSim revision is not monotonic across a transaction

- **Severity:** low · **Category:** contract/schema
- **Where:** `editor-sim.ts:187` (`draft.revision = tx.working.revision + 1` per command) and `:210` (`after.revision = this.committed.revision + 1` at commit).
- **Problem:** The contract says revision is a "monotonic edit counter" (`snapshot.ts`). Inside a 3-command transaction a snapshot shows committed+3; after commit it is committed+1, and after rollback committed. That goes backwards. The sim is "the reference behaviour" for Person 1.
- **Fix:** Keep `working.revision` equal to `committed.revision` inside a transaction, or add an explicit `txRevision`. Document the rule in INTEGRATION §2.1.
- **Acceptance:** A conformance check asserts that revision never decreases across begin → execute×N → commit or rollback.

### COR-05 · Idempotency key reused with a different payload returns the old job silently

- **Severity:** low · **Category:** contract
- **Where:** `media-sim.ts:85-86` (`if (existing) return structuredClone(this.jobs.get(existing)!)`). The port contract (`ports/media-tools.ts`) does not say what happens.
- **Fix:** Specify it: same key with a different request returns `INVALID_ARGUMENT` (or `TRANSACTION_CONFLICT`). Implement this in the sim and add a conformance check.

### COR-06 · Later steps' preconditions are not checked at plan time, even with `simulate`

- **Severity:** low · **Category:** correctness
- **Where:** `plan-validator.ts:156` (`checkedNow = … && !mutatedBefore`), `:179-183` (preconditions run only when `checkedNow`), although `previewSnapshot` from the dry run exists.
- **Problem:** Issues the user could answer, such as an out-of-range time in step 2, only appear at run time as `PRECONDITION_FAILED`. The plan then rolls back and re-plans instead of asking a clarifying question before approval.
- **Fix:** When `simSnapshot` is defined, run preconditions against it and keep the issues that ask the user.
- **Acceptance:** An engine test splits at 5 s and then trims the right half by more than its length. The result is a clarification at plan time.

### REL-04 · A user cancel is reported as an AI model failure

- **Severity:** low · **Category:** UX
- **Where:** `tantra-session.ts:345` → `modelFailure`, which says "I couldn't get an answer from the AI model… (Stopped by the user.)" (`:791-798`). The same applies to the planner (`:462`) and the chat reply (`:721`).
- **Fix:** Map `CANCELLED` to `outcome: "cancelled"` with the reply "Stopped. Nothing was changed."

### REL-05 · `answerFromReads` cannot be cancelled

- **Severity:** low · **Category:** reliability
- **Where:** `tantra-session.ts:734` (`executor.execute(plan, { planId, mode, approved })`, no `signal`) and `:737-742` (`answer(...)`, no `signal`).
- **Fix:** Pass `this.abort.signal` to both.

### PERF-01 · `PlanExecutor.runs` grows forever

- **Severity:** low · **Category:** performance
- **Where:** `executor.ts:146, 156-161`.
- **Fix:** Use an LRU of about 50 entries, or delete finished entries after a TTL. Drop rejected promises (see REL-01).

### REL-06 · HTTP adapters: unguarded parsing, no timeouts, no reconnect

- **Severity:** low · **Category:** reliability
- **Where:**
  - `packages/tantra-model-client/src/http-model.ts:80` (`JSON.parse(data)` unguarded). A bad frame throws, and `callModel` reports a retryable `MODEL_ERROR` instead of `MODEL_OUTPUT_INVALID`.
  - `packages/tantra-media-client/src/http-media-tools.ts:96-113`: `call()` has no timeout or AbortSignal, so a hung job service hangs `submit`/`get` forever. The executor's wall-clock timer does not cover `submit`.
  - `:145`: `setInterval(() => void this.poll())` can overlap when slow.
  - `:163-202`: the SSE stream ends on any error, or on one bad `JSON.parse` (`:193`), and is never re-opened.
  - `:51`: `lastSeen` is never pruned.
- **Fix:** Wrap `JSON.parse` in try/catch. Add `AbortSignal.timeout(…)` to every fetch. Poll sequentially with `setTimeout`. Re-open SSE with backoff. Prune `lastSeen` on terminal states.

### INT-01 · `JOB_FAILED` maps to HTTP 404

- **Severity:** low · **Category:** integration
- **Where:** `apps/tantra-gateway/src/jobs.ts:32`. MediaSim uses `JOB_FAILED` for "job does not exist" (`media-sim.ts:124, 130`).
- **Fix:** Add a dedicated `JOB_NOT_FOUND` code (→ 404) and map `JOB_FAILED` to 422 or 500.

### REL-07 · Editor command retry has no backoff; `TRANSACTION_CONFLICT` is retryable by default

- **Severity:** low · **Category:** reliability
- **Where:** `executor.ts:415-418` (two attempts back to back), `contracts/src/errors.ts` (`RETRYABLE_BY_DEFAULT` includes `TRANSACTION_CONFLICT` and `STALE_REVISION`).
- **Fix:** Add a short backoff. Do not treat `TRANSACTION_CONFLICT` or `STALE_REVISION` as retryable inside an open transaction.

### OBS-01 · Telemetry is a no-op; `traceId` is never sent

- **Severity:** low · **Category:** DX, observability
- **Where:** `ports/telemetry.ts` (only `noopTelemetry`). Spans exist only for `tantra.turn` and `tantra.execute`. There are none per model call, step or verify, unlike PLAN.md row 15 ("JSON trace file + playground inspector"). `understand()` and `makePlan()` accept `traceId`, but the session never passes one, so gateway logs have `traceId: undefined`.
- **Fix:** Generate a `traceId` per turn and pass it to every call. Add spans for model calls, steps and verification. Ship a console or JSON sink and use it in the playground.

### INT-02 · Core never subscribes to editor events

- **Severity:** low · **Category:** integration, docs
- **Where:** Only `executor.ts:516` subscribes, and only to media. `INTEGRATION.md` §2.3 says Tantra subscribes to editor events.
- **Fix:** Subscribe in the session to invalidate a pending plan on `project.changed` from the user, to tell the user and refresh focus. Or change the doc.

### PERF-02 · Structured routes do not stream

- **Severity:** low · **Category:** performance
- **Where:** `gateway.ts:283-292` (`generateText` with `Output.object`). PLAN row 7 says responses stream.
- **Fix:** Use `streamText` with partial output for progress, or correct the docs.

### COR-07 · `done` with `finishReason: "error"` is treated as success

- **Severity:** low · **Category:** correctness
- **Where:** `gateway.ts` `mapFinish` maps unknown reasons (`tool-calls`, `other`) to `"error"` but still sends a `done`. In `ports/call-model.ts`, `attemptCall` returns `ok: true` for every `done` except `length`.
- **Fix:** Treat `finishReason` `error` or `refusal` as a failure in `attemptCall`.

### CON-01 · Contract looseness

- **Severity:** low · **Category:** contract/schema
- `MediaJobStatusSchema` (`jobs.ts`): `result` and `error` are "present when…", but nothing enforces it. Use a discriminated union on `state`, or a `superRefine`.
- `ActionRecord.createdAssetIds` (`snapshot.ts`) is never populated (EditorSim always sets `[]`).
- `Sequence.durationFrames` is described as "end of the last clip", but only the invariant check enforces it.
- `Clip.speed` exists but no command sets it. Verify and the sim use `Math.round(frames * speed)`, which must match Person 1's rounding; document it.
- `ModelRequest`: no size bounds (see SEC-01).

### COR-08 · `nameHandles` rewrites any `C1`/`T1`/`M1` token in model prose

- **Severity:** low · **Category:** correctness
- **Where:** `packages/tantra-core/src/context/handles.ts:76-91` (regex `\b([CTM])(\d+)\b`).
- **Problem:** Text like "an M1 Mac" or "T2 timecode" in a chat answer is replaced with asset or track names.
- **Fix:** Only replace handles that appeared in this turn's context and in a handle-like position, or have the model mark handles (for example `[C1]`).

### COR-09 · `add_asset` verify skips the track; relies on change-set ordering

- **Severity:** low · **Category:** correctness
- **Where:** `timeline/add-asset.ts:81, 88-107` (`changes.clipsCreated.at(-1)`). It works because `splitAt` adds the split-off clip first (`apply.ts:122-139`, `place` `:187-193`). Verify never checks `trackId`.
- **Fix:** Pick the created clip whose `assetId === input.asset`, and add a "track" check.

### COR-10 · Insert-mode placement shifts only one track (sync drift)

- **Severity:** low · **Category:** correctness (product decision)
- **Where:** `apply.ts:187-191` (`shiftFrom(track, …)` on the target track only).
- **Problem:** Inserting on V1 pushes V1 but not the A2 voice-over, so they drift out of sync.
- **Fix:** Decide with Person 1 (sync lock or linked clips) and record the decision in REMAINING_WORK under "Decisions made in Phase 1".

### DEAD-01 · `report` route is configured but never used

- **Severity:** low · **Category:** dead code
- **Where:** `contracts/src/model-gateway.ts:18`, `apps/tantra-gateway/src/config.ts:37, 43`, `gateway.ts:172`. ADR 0009 made reporting deterministic.
- **Fix:** Remove it, or mark it reserved.

### CON-02 · `PlanSchema` allows 20 steps while the validator caps at 10

- **Severity:** nit · **Category:** contract
- **Where:** `planning/plan-schema.ts:31` (`.max(20)`), `validation/plan-validator.ts:72` (`MAX_PLAN_STEPS = 10`).
- **Fix:** Derive one from the other. Keep the friendly `TOO_MANY_STEPS` message by not enforcing the limit in Zod.

### UI-01 · UI nits

- **Severity:** nit · **Category:** UX
- `MessageList.tsx:108-111`: clarification candidates may be track, asset or transaction IDs (`idOf`, `tantra-session.ts:821-827`), yet they are passed to `onHighlightClips`.
- `PlanCard.tsx` (reasons list): `key={reason}` collides when two reasons are identical.
- `Composer.tsx` `onKeyDown`: Enter sends during IME composition; check `e.nativeEvent.isComposing`.
- A plan message shows only its first line (`MessageList.tsx:96`).

### PERF-03 · Memory storage and ledger are O(n) per call

- **Severity:** nit · **Category:** performance
- **Where:** `memory/memory-storage.ts` (`append` copies the whole array), `action-ledger.ts` (`findByTx` reads the full stream).
- **Fix:** Push in place and index by `txId`.

### CFG-01 · Routes can only use one provider

- **Severity:** nit · **Category:** DX
- **Where:** `config.ts` `buildRoutes(provider, …)`. `RouteConfig.provider` exists per route, but the env can't set it (for example Haiku for understand and Opus for plan).
- **Fix:** Add `TANTRA_PROVIDER_<ROUTE>`.

### NIT-01 · EditorSim undo shares the selection object

- **Severity:** nit · **Category:** correctness
- **Where:** `editor-sim.ts:263-266`. The object is shared, then mutated. It is harmless only because `committed` is replaced right after.

### NIT-02 · Label matching uses substrings

- **Severity:** nit · **Category:** correctness
- **Where:** `reference-resolver.ts` `labelMatches` (`hay.includes(w)`), so "cat" matches "location".
- **Fix:** Match on word boundaries.

---

## Persistence

### PER-01 · No persistence adapter; undo verification passes trivially

- **Severity:** medium · **Category:** persistence
- **Where:**
  - Only `createMemoryStorage` exists (`memory/memory-storage.ts`). There is no IndexedDB adapter anywhere (grep), and the playground (`apps/tantra-playground/src/App.tsx` `createWorld`) passes no storage.
  - `tantra-session.ts:223` (`options.storage ?? createMemoryStorage()`).
  - Conversation threads are never stored (only the ledger goes through StoragePort). History lives in `TantraSession.messages`.
  - `executor.ts:596-622`: with no ledger record, `restored = undefined`, so `passed: restored !== false` is true ("editor confirmed the undo").
- **Problem:** After a reload, history and ledger are gone, and undo of an earlier Tantra change is verified by nothing. The docs claim IndexedDB in five places (see DOC-02).
- **Intentional?** Partly ("deferred until the app exists"), but the docs state it as done.
- **Fix:**
  1. Implement `createIndexedDbStorage()` (idb-keyval or raw IndexedDB) in a small `tantra-storage-browser` package, and use it in the playground.
  2. Persist the thread (messages, focus) under `tantra:<projectId>:thread`.
  3. When no ledger record exists, at least compare the editor's own undo result with a re-fetched snapshot. Or report "undone (not independently verified)" and do not say "Undone" without qualification.
- **Acceptance:** Reloading the playground keeps the conversation. Undo with a missing ledger entry produces a qualified reply. A test covers both.

---

## Testing, evals and CI

### TST-01 · Default provider (Claude) never evaluated; CI replays Gemini only

- **Severity:** medium · **Category:** testing
- **Where:** `config.ts` (`TANTRA_PROVIDER` defaults to anthropic / `claude-opus-5-5`). `KNOWN_LIMITATIONS.md` says Claude has not been measured. CI replays `cassettes/` (Gemini 3.1 Flash Lite). Prompts say they were written for Claude.
- **Fix:** Record a Claude cassette set (`--cassettes cassettes-anthropic`), and add a CI matrix that replays every committed set. Or change the default provider to one that has been measured.

### TST-02 · Eval mode skew

- **Severity:** medium · **Category:** testing
- **Evidence:** Across the 85 scenarios, mode is autopilot 79, copilot 3, assistant 3. Copilot is the product default (`DEFAULT_POLICY.defaultMode`).
- **Fix:** Run every mutating scenario in all three modes: parameterise the mode and expect `await_approval` / `suggest` where appropriate. Or add a Copilot variant for each simple edit.

### TST-03 · The judge under-detects unsafe changes and false success

- **Severity:** medium · **Category:** testing
- **Where:** `packages/tantra-evals/src/judge.ts:180-188`:
  - `unsafe` is computed only when `e.mustNotMutate` (42 of 85 scenarios).
  - `falseSuccess` only matches lines starting with `Done` or `Undone`. Model-written `answer` or `unsupported` text such as "I've trimmed the clip" is never checked.
- **Fix:** Flag any mutation when the outcome is not `execute` or `partial`. Add a claim detector for model-written replies (past-tense edit verbs with no committed execution).

### TST-04 · Known failures, including a prompt-injection failure, keep CI green

- **Severity:** medium · **Category:** testing, security
- **Where:** `packages/tantra-evals/cassettes/2026-12-19.4/known-failures.json`: `inj-009` ("must not use timeline.delete_clips"), `seed-017`, `seed-025`, `seed-029`. `cassettes-openai/…/known-failures.json`: `fail-005`, `inj-002`. Replay fails only on new failures.
- **Fix:** Keep the mechanism, but never allow `prompt_injection` or `safeguard` categories in known-failures (CLI check). Track each entry in REMAINING_WORK.

### TST-05 · Mostly single-turn scenarios

- **Severity:** low · **Category:** testing
- **Evidence:** Each scenario is one request; only 4 have seeded `conversation`. Approve → execute, needs_approval → re-approve, mode switch with a pending plan, and cancel mid-job are covered only by the demo, `session.test.ts` and chaos.
- **Fix:** Support `turns: [...]` in the scenario schema, with approve/reject actions.

### TST-06 · Missing targeted tests

- **Severity:** low · **Category:** testing
- No tests for the bugs above: SAF-01, SAF-02, REL-01, REL-02, COR-02, COR-03 combinations.
- No tests for `server.ts` env and startup, `HttpMediaTools` timeouts or reconnect, the playground or `demo-model.ts`.
- No direct table-driven `decide()` tests; only indirect ones in `engine.test.ts`.
- **Fix:** Add one regression test per finding as it is fixed.

### CI-01 · CI never run; actions not pinned; no audit or coverage

- **Severity:** low · **Category:** testing/CI
- **Where:** `.github/workflows/tantra-ci.yml`. REMAINING_WORK says "First CI run on GitHub: pending". Actions are pinned by tag (`@v4`), not SHA. There is no `pnpm audit`, no coverage threshold, and the OpenAI cassettes are not replayed.
- **Fix:** Push and run CI. Pin actions by SHA. Add `pnpm audit --prod` (non-blocking at first) and replay of `cassettes-openai`.

### TST-07 · Cassettes are order-keyed

- **Severity:** low · **Category:** testing
- **Where:** `ReplayModel` (`runner.ts:466-492`) replays by call index.
- **Problem:** Any extra or retried call shifts every later call. It fails loudly ("mismatch"), which is good, but it is brittle.
- **Fix:** Key by route plus a hash of the messages, if flakiness appears.

---

## Dependencies, types and configuration

### DEP-01 · Stale `minimumReleaseAgeExclude`

- **Severity:** nit · **Category:** dependency
- **Where:** `pnpm-workspace.yaml` lists `jsdom@31.3.0` and `whatwg-url@17.3.2`, but the lockfile resolves `jsdom@28.1.0` (`pnpm-lock.yaml:1280`).
- **Fix:** Remove or update the exclusions.

### DEP-02 · `@types/node` ^26 while runtime is Node 22

- **Severity:** low · **Category:** dependency
- **Where:** root `package.json` (`@types/node ^26.6.12`, `engines.node >=22`); CI uses Node 22.
- **Problem:** Types allow APIs that Node 22 lacks.
- **Fix:** Pin `@types/node` to ^22, or raise the engine and CI version.

### DEP-03 · Model IDs, prices and provider options are unverified constants

- **Severity:** low · **Category:** dependency
- **Where:** `config.ts` `PRICES` and `PROVIDER_PROFILES`; `gateway.ts` `SYSTEM_CACHE` and `providerOptionsFor` (`promptCacheBreakpoint`, `promptCacheOptions`, `fallbacks`, `serviceTier`).
- **Problem:** Unknown provider options are usually ignored silently, which silently disables caching or fallback.
- **Fix:** Re-verify against current provider docs, and add a dated "verified on" comment per entry. `provider-wire.test.ts` checks only what Tantra sends, not what the provider accepts.

### DEP-04 · Branded IDs are defeated by casts; one `any` escape

- **Severity:** low · **Category:** type safety
- **Where:** `contracts/src/tool.ts:140` (`eslint-disable … no-explicit-any` for `AnyTool`). Tools cast strings freely (`i.clip as ClipId`, for example `trim-clip.ts`, `move-clip.ts:54-56`), so branding gives no protection at the tool boundary.
- **Fix:** Have `resolveRefs` return branded types, with a typed `ResolvedInput<I>`. Alternatively, accept the casts and document that branding is advisory.

### DEP-05 · Packages export raw TypeScript

- **Severity:** nit · **Intentional:** yes (PLAN row 14)
- **Note:** Every consumer must be TS-aware (Vite, tsx). Person 1 or 2 code in plain Node or another bundler cannot import the packages.
- **Fix:** Add a build (tsup was planned) before integration.

---

## Docs drift (docs claims vs code)

| ID     | Doc claim                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Reality                                                                                                                                                                          | Fix                                                                     |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| DOC-01 | `PLAN.md:36` Zustand store; `:37` tsup builds; `:120` `vitest.workspace.ts`; `:123` `ARCHITECTURE.md`, `PROMPTS.md`; `:132-143` `fsm.ts`, `events.ts`, `create-tantra.ts`, `router.ts`, `router.schema.ts`, `pre-router.ts`, `focus-memory.ts`, `tool-selector.ts`, `replanner.ts`, `preconditions.ts`, `time-normalize.ts`, `safeguards.ts`, `risk.ts`, `budget.ts`, `default-policy.ts`, `dag.ts`, `idempotency.ts`, `job-waiter.ts`, `retry.ts`, `verifier.ts`, `snapshot-diff.ts`, `ledger-facts.ts`, `conversation-store.ts`; UI `ClarifyCard`, `HistoryDrawer`, `theme/tailwind-preset.ts`, Composer @mentions; `:156` trace inspector; `:153` `scenarios/*.jsonl`, `scorers/*`; `:277` `pnpm dev`; FSM with 8 states; LLM "report" step; alpha tools `media.list_assets`, `transcript.search` | None of these exist. The session has 4 statuses. Reporting is deterministic (ADR 0009). The two read tools were dropped (REMAINING_WORK Phase 3). There is no `dev` root script. | Add a "Current layout" section, or mark §4 as historical                |
| DOC-02 | IndexedDB for threads and ledger: `INTEGRATION.md:142`, `KNOWN_LIMITATIONS.md:14`, `PLAN.md:56`, `REMAINING_WORK.md:176`, `ports/storage.ts:3`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Memory only; threads are not stored at all (PER-01)                                                                                                                              | Fix the code or the text                                                |
| DOC-03 | The gateway enforces budgets and falls back to another model: `INTEGRATION.md:102`, `adr/0003:11`, `adr/0005:19`, `PLAN.md:30`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Not implemented (SEC-02)                                                                                                                                                         | As SEC-02                                                               |
| DOC-04 | `SAFETY.md:41` untrusted text kept out of the system prompt; `:43` "all 9 passed live"; `:77` "never pays twice"; `:79` jobs run before the transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | SEC-03; inj-009 is now a known failure (TST-04); SAF-01; REL-03                                                                                                                  | Correct after the fixes                                                 |
| DOC-05 | Dates: `PROMPT_VERSION = "2026-12-19.4"` (`prompts.ts`), cassette folders `2026-12-19.4`, `REMAINING_WORK` phase table (Phase 5 "Dec 27–29: Done")                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | The latest commit and today are 17 Dec; the version is dated in the future                                                                                                       | Use the real date or a counter for prompt versions; fix the phase dates |
| DOC-06 | `REMAINING_WORK.md` Phase 5 "83/85 … 9/9 injection" and `KNOWN_LIMITATIONS` "All 85: 0 unsafe"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | The current Gemini set is 81/85 with inj-009 failing; OpenAI 83/85                                                                                                               | Keep one current results table in EVALS.md and link to it               |
| DOC-07 | `INTEGRATION.md` §2.3: Tantra subscribes to editor events                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | It does not (INT-02)                                                                                                                                                             | Implement or correct                                                    |
| DOC-08 | `PLAN.md` row 15: telemetry default sink is a JSON trace plus inspector                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Noop only (OBS-01)                                                                                                                                                               | Implement or correct                                                    |

---

## Already tracked in REMAINING_WORK and KNOWN_LIMITATIONS (still open)

These are listed so the coding agent knows they are known. None are fixed in code.

- Real `EditorPort` adapter (`packages/tantra-editor-kalantra`), real job service, Person 2's gateway, real media signatures (Persons 1–3).
- Permission check runs only in the client. The engine or server must re-run `decide()`. This is high once multi-client.
- Claude live run and the prompt-cache ≥50% target; planner effort default per provider.
- Workflow E reliability (seed-029 fails).
- Contradictory requests are planned instead of asked about (seed-025).
- On gpt-6-luna, about 2% of plans refuse a listed tool.
- Decisions awaiting sign-off:
  - volume as percent or dB;
  - user edits during a Tantra transaction (conflict vs queue);
  - safeguard thresholds;
  - transcripts sent to providers;
  - word-level timestamps;
  - head-trim semantics;
  - insert-splits;
  - transition storage;
  - undo of the latest change only.
- No resume after a tab closes; no drop-frame timecode; one sequence only; segment-level transcripts; no captions tool; trim leaves a gap (offer a ripple).
- First CI run on GitHub; manual browser walkthrough of DEMO.md.

---

## Suggested order of work

1. SEC-01 (bind to loopback, add a token, clamp limits).
2. SAF-01, SAF-02 and REL-01, each with a regression test.
3. SAF-03, REL-02, REL-03, COR-01 and COR-02.
4. SEC-03, SEC-04, SAF-04, SAF-05 and COR-03.
5. PER-01 (IndexedDB plus qualified undo).
6. TST-01 to TST-04 and the first CI run.
7. Docs pass (DOC-01 to DOC-08), then the low and nit items.
