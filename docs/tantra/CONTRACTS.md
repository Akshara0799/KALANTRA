# Tantra contracts index

Source of truth: `packages/tantra-contracts/src` (Zod). JSON Schema copies: `packages/tantra-contracts/schemas/` (regenerate with `pnpm schemas`; commit the result so contract changes show up in review). Current version: **0.5.0** (30 Dec; changes below).

| File               | What it defines                                                                                                                | Produced by         | Consumed by                  |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------ | ------------------- | ---------------------------- |
| `time.ts`          | Frames, rational rates, `RationalTime`, conversions, timecode                                                                  | everyone            | everyone                     |
| `ids.ts`           | Branded ID types, `createId`                                                                                                   | owning system       | everyone                     |
| `errors.ts`        | `ErrorCode`, `TantraError`                                                                                                     | everyone            | Tantra                       |
| `snapshot.ts`      | `ProjectSnapshot` (project, sequence, tracks, clips, assets, selection, playhead, capabilities, recent actions)                | Person 1            | Tantra                       |
| `command.ts`       | `EditorCommand` (8 alpha commands), `CommandResult`, transactions                                                              | Tantra              | Person 1                     |
| `jobs.ts`          | `MediaJobRequest` (4 alpha kinds), `MediaJobStatus`                                                                            | Tantra / Person 2+3 | Person 2+3 / Tantra          |
| `events.ts`        | Editor and job events                                                                                                          | Person 1, Person 2  | Tantra                       |
| `policy.ts`        | Autonomy modes, action classes, safeguards, `DEFAULT_POLICY`                                                                   | Person 4 + 2        | Tantra, engine-side re-check |
| `tool.ts`          | `ToolDefinition` (refs, step outputs, read/editor/media_job/undo bindings), `ToolRegistry`, `ToolManifest`, verification types | Tantra              | Tantra, docs                 |
| `model-gateway.ts` | Gateway request and SSE stream events                                                                                          | Tantra / gateway    | gateway / Tantra             |

Port interfaces (how Tantra calls each system) are in `packages/tantra-core/src/ports`.

## Versioning

- `0.x`: may change; changes are announced to the affected owners and noted below.
- Each file that crosses a team boundary exports its own `*_SCHEMA_VERSION`.
- Breaking change = bump the minor while in `0.x`, regenerate schemas, update `INTEGRATION.md`.

## Additive change, 31 Dec (same version)

`tool.ts`: `Tool.studioUndo`: for studio tools, the `StudioCall` that takes the action back, from its answer (T-13). `ExecutionResult.studioKept` (an unfinished plan's Studio actions that could not be taken back) and `notUndoable` (a finished plan's Studio actions undo cannot take back), shown in the reply.

`tool.ts`: `Tool.userWords`: input fields whose value must appear in the user's own words (request or recent messages); otherwise the step is left out as coming from project data or other people (T-16). Used by `studio.invite_member` (`email`).

`tool.ts`: `StudioCall.method` may be `"APP"`: an action the Kalantra app runs with its own Kalantra Studio connection because it moves files (`path` is the app command, such as `studio.saveRevision`; `body` its parameters). The panel runs it through the editor connection and follows it with `studio.actionStatus`. Who must act: nobody (only Tantra's studio tools and the panel use it).

## Changes in 0.5.0 (30 Dec)

Tantra can reach the whole editor and Kalantra Studio (docs/PRODUCTION_V1.md T-01 to T-04, T-10).

| File               | Change                                                                                                                                                                                                                                                                              | Who must act                                                                              |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `policy.ts` 0.3.0  | Three action classes: `navigate` (what the editor shows, not the project; allowed in every mode), `share` (review links, invites, roles) and `account` (AI policy, alerts). `share` and `account` are refused in Assistant mode and asked for in Copilot and Autopilot              | Anyone with a stored policy: add the three classes (the defaults are in `DEFAULT_POLICY`) |
| `command.ts` 0.2.0 | `engine.run {command, params}`: run one engine command through the editor adapter. The Kalantra adapter refuses history, undo/redo, app, project open/close, preferences, shortcuts, automation and the Studio link (`ENGINE_RUN_DENIED`); the simulator refuses every `engine.run` | Person 1: none (the adapter only sends command-bus calls that already exist)              |
| `tool.ts`          | `execution: "studio"`; categories `editor.command`, `ui.navigate`, `studio`; a `studio` binding (`StudioCall`: method, path, body) run through the session's `StudioPort`; `ToolContext.query` for read-only engine commands; `VerifyInput.response`                                | Tool authors only                                                                         |

## Changes in 0.4.0 (25 Dec)

| File                | Change                                                                                                                                                                                                          | Who must act                                                                                                                                                            |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `jobs.ts` 0.4.0     | `video.generate` `durationSeconds` is now 3 to 15 whole seconds (was 5 to 8): what Gemini Omni makes. `speech.transcribe` `wordTimestamps` is now honoured                                                      | Person 2: price video by length (`ENGINE_COST_USD`). Person 3: done in the engine (the Veo fallback refuses lengths outside 5 to 8; word times from Whisper and Scribe) |
| `snapshot.ts` 0.3.0 | `TranscriptSegment` has an optional `words` array (`TranscriptWord`: `startMs`, `endMs`, `text`, optional `confidence`), filled when word times were asked for. Additive: readers that ignore it are unaffected | Person 1: none (Tantra keeps transcripts in its adapter). Person 2: store the field as it comes (transcripts travel inside assets)                                      |

The package version `CONTRACTS_VERSION`, used in the JSON Schema ids, is 0.5.0 (0.4.0 before 30 Dec).

## Changes in model-gateway.ts 0.3.0 (24 Dec)

| File                     | Change                                                                                                                                                 | Who must act                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| `model-gateway.ts` 0.3.0 | New error code `PERMISSION_DENIED`: the backend's governance refused the call (local-only AI, no cloud consent). `BUDGET_EXCEEDED` is used for budgets | Person 2: return these from the governance hook (INTEGRATION 3.0) |

## Changes in jobs.ts 0.3.0 (24 Dec)

| File            | Change                                                                                                                                                                                                                               | Who must act                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `jobs.ts` 0.3.0 | New job kind `video.generate` (prompt, `16:9` or `9:16`, 5–8 whole seconds, optional reference asset), added for Person 3's media engine. The simulator supports it. Tantra has no video tool yet, so the planner never asks for one | Person 2: your job service should accept the new kind. Person 3: none (the engine already sends it) |

Version constants (24 Dec): `SNAPSHOT_SCHEMA_VERSION` was not bumped with the 0.2.0 change below and is now 0.2.0; `errors.ts` now exports `ERRORS_SCHEMA_VERSION` (0.2.0); the package version `CONTRACTS_VERSION`, used in the JSON Schema ids, is 0.3.0. `command.ts` and `voice.ts` are unchanged at 0.1.0.

## Changes in 0.2.0 (18 Dec)

| File                     | Change                                                                                                                                    | Who must act                                                                                       |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `policy.ts` 0.2.0        | New action class `paid_processing` (audio clean-up, transcription: paid jobs on existing media); `maxReplans` is 0 or 1; limits described | Persons 1 and 2: a server-side `decide()` must know the new class (copilot asks, autopilot allows) |
| `model-gateway.ts` 0.2.0 | `MODEL_REQUEST_LIMITS`: system, context, message count and size, `maxOutputTokens` bounds; requests over them are invalid                 | Person 2: your gateway should apply the same limits                                                |
| `voice.ts` 0.1.0         | New: voice status, transcription, speech request and voice list (ADR 0011)                                                                | Person 2, if your gateway serves voice                                                             |
| `snapshot.ts` 0.2.0      | Optional `provenance.tempoBpm` on generated music; Tantra shows it in the project data so "the slower music" can be told apart            | Persons 2 and 3: fill it in when the music model reports or was asked for a tempo                  |
| `errors.ts` 0.2.0        | New code `JOB_NOT_FOUND` for an unknown job id (HTTP 404); `JOB_FAILED` means the job failed (HTTP 500) (audit INT-01)                    | Person 2: return `JOB_NOT_FOUND` for an unknown job                                                |
| `jobs.ts` 0.2.0          | A `succeeded` status must have `result`, a `failed` one `error` (audit CON-01)                                                            | Person 2: statuses that break this are rejected by Tantra's client                                 |
| `model-gateway.ts` 0.2.0 | Route `report` marked reserved: Tantra builds replies in code (ADR 0009) and does not call it (audit DEAD-01)                             | None: a gateway still accepts it                                                                   |

Branded ids (`ids.ts`) are advisory (audit DEP-04): tools cast checked handles to them, so the brand documents intent and catches mix-ups in typed code, but the real check is that a handle resolves to an object of the right kind.

Rules the schemas cannot express (audit CON-01): the snapshot's `revision` never goes down and stays put inside an open transaction (conformance check `editor.revision-monotonic`); `sequence.durationFrames` is the end of the last clip (checked by Tantra's invariants after every step); the source frames under N timeline frames of a clip are `Math.round(N * speed)` (used when a split or trim moves the source in-point), and Person 1's engine must round the same way; `ActionRecord.createdAssetIds` is empty in the simulator, because generated assets are registered outside edit transactions.

Also: the project context (`ModelRequest.context`) is untrusted data and must never be sent to a provider as a system message (audit SEC-03); the reference gateway sends it as the first user message.

## Changes from the draft `tantra/` schemas

| Draft                                                            | v0.1                                                                                     |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Float seconds everywhere                                         | Integer frames + rational rate (ADR 0008)                                                |
| `project-context.schema.json`                                    | `ProjectSnapshot`; adds `revision`, asset provenance/status, in/out marks                |
| `autonomy_mode`, `conversation_state` inside the editor snapshot | Moved to Tantra (the editor doesn't own them)                                            |
| `available_tools`                                                | `capabilities.tools`                                                                     |
| `recent_actions[].undo_group_id`                                 | `recentActions[].txId`; a whole plan is one transaction                                  |
| Action catalogue with `tool_name` enum                           | Split into `EditorCommand` (frames, Person 1) and tool definitions (LLM-facing, Phase 1) |
| `ask_clarification`, `propose_plan` as tools                     | Output modes of the plan schema, not tools                                               |
| `action-result.schema.json`                                      | `CommandResult` + `MediaJobStatus` + tool `VerificationResult`                           |
| Safeguard conditions as strings                                  | Typed safeguards in `policy.ts`, evaluable in any system                                 |
| `intent-routing.json`                                            | `tantra-core/src/understanding/intents.ts`                                               |
| Clarification triggers                                           | `tantra-core/src/resolution/clarification-rules.ts`                                      |
| 30 eval cases (JSONL)                                            | `tantra-evals/scenarios/seed.json`, validated by tests                                   |
| Golden plans A–E                                                 | `docs/tantra/WORKFLOWS.md`                                                               |
