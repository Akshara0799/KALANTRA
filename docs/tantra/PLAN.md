# Tantra (Person 4): end-to-end architecture and build plan

> **Historical: the plan of 12 Dec, kept as written** (audit DOC-01). What exists is in the code, the ADRs (`adr/`), `REMAINING_WORK.md` and `KNOWN_LIMITATIONS.md`. Where the build differs from this plan:
>
> - No Zustand store, tsup builds, `vitest.workspace.ts`, `ARCHITECTURE.md` or `PROMPTS.md`; packages export TypeScript source.
> - The core is organised differently: many files named in section 4 (`fsm.ts`, `router.ts`, `pre-router.ts`, `tool-selector.ts`, `safeguards.ts`, `budget.ts`, `dag.ts`, `retry.ts`, `verifier.ts` and others) do not exist; their work is in `session/`, `understanding/`, `planning/`, `validation/`, `policy/permission-engine.ts`, `execution/` and `verification/invariants.ts`.
> - The session has four statuses (idle, thinking, executing, awaiting approval), not the eight-state machine of section 2.
> - Reports are built in code from the execution (ADR 0009); there is no LLM "report" step (the `report` route is kept as reserved in the contract, audit DEAD-01).
> - UI: no `ClarifyCard`, `HistoryDrawer`, Tailwind preset or @mentions in the Composer; voice controls were added (ADR 0011). The playground has no trace inspector (see telemetry below).
> - Alpha tools: `media.list_assets` and `transcript.search` were dropped (the context pack carries assets and transcripts); scenarios are JSON files, not JSONL, and scoring is one `judge.ts`.
> - Only chat answers stream; understanding and planning return whole structured objects (audit PERF-02), which keeps validation simple; the panel shows that Tantra is thinking until each arrives.

- Telemetry: spans for the turn, each model call, the plan run and each step (with its verification) go to any `TelemetryPort`; `createMemoryTelemetry()` keeps them, and the playground logs them (`tantraTrace()` in the console), with no inspector panel.
- Providers: Claude, Gemini and OpenAI are all first-class (ADR 0005), not Claude with fallbacks; there is no `pnpm dev` (run `pnpm gateway` and `pnpm playground` separately).

## Context

Kalantra is an AI-native video editor (React + Vite + Tailwind web app, later wrapped as a desktop app). **Person 4 owns Tantra's intelligence**: understanding natural language, knowing the project, planning, choosing tools, executing through Kalantra's real APIs, verifying results, keeping the project safe, and evaluating all of this (Work Division §5). Person 1 owns editing behaviour, Person 2 owns infrastructure/APIs/provider integration, Person 3 owns generative and audio models.

The web app is not in this repo yet. Tantra therefore has to be built **so that it does not depend on the app**: a framework-free core that talks to the editor, the media tools and the LLM only through _ports_ (interfaces). Simulated adapters let us build, demo and test everything now; the real adapters are written at integration time.

Constraints taken from the source docs:

- Target 31 Dec 2026 is an **integrated alpha slice**, not the whole scope (PDF §11). The MVP spec keeps all 172 Tantra records in scope but phases them, and lists three Tantra P0 gates: **ENG-026** typed command/tool registry, **ENG-027** permissions and approval engine, **ENG-028** verification, rollback and audit.
- Spec-wide correctness gates: **rational frame timebase** (ENG-009), **atomic edit transactions with undo** (ENG-011), **stable IDs** (ENG-004). The draft `tantra/` schemas use float seconds, which breaks the timebase gate, so that gets fixed.
- Every backlog feature carries a "Tantra command intent", so the tool registry has to scale to hundreds of tools. The prompt cannot simply list every tool.
- Rule 5: Tantra may never claim it made an edit unless the real operation ran and was verified. Rule 6: destructive actions need safeguards.

Decisions confirmed with you: **TypeScript core**; **provider-agnostic, with Claude as the default**; **Person 4 builds the Tantra chat UI**; **migrate the useful parts of `tantra/`, then remove it**.

---

## 1. Architecture decisions (ADR summary)

| #   | Layer                                          | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Why                                                                                                                                                                                                                                                                                                                                                                       |
| --- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Language                                       | TypeScript 5.x (strict) for everything Tantra                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | One type system shared with the React editor. Tool schemas are written once in Zod and give runtime validation, TS types and JSON Schema. Runs in the browser, in Node (evals) and in a future Tauri/Electron shell.                                                                                                                                                      |
| 2   | Shape                                          | **Hexagonal core** (`tantra-core`): ports for Editor, MediaTools, Model, Storage, Telemetry, Clock                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Lets us build without the app, swap in the real adapters later, and run evals headless. Meets "editor works without Tantra" (§1A).                                                                                                                                                                                                                                        |
| 3   | Where the loop runs                            | **In the client (inside the app)**. LLM calls go through a **server gateway**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | The editor state, command bus and undo stack all live in the client, so verification can read state directly with no round trips, and the same code works in a desktop shell. API keys stay on the server. The core does not depend on its environment, so it could move server-side later by changing only an adapter.                                                   |
| 4   | Agent framework                                | **Our own deterministic pipeline with LLM nodes**. No LangGraph, Mastra or Agents SDK                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | We must own the approval gates, transactions, verification and rollback (ENG-027/028). These frameworks hide exactly that control flow. The pipeline is small and fully testable.                                                                                                                                                                                         |
| 5   | LLM access                                     | **Vercel AI SDK** (`ai` core + `@ai-sdk/anthropic` provider) inside the gateway, behind our thin `ModelPort` contract (client ↔ gateway). Other providers (`@ai-sdk/openai`, `@ai-sdk/google`) are added as fallback by configuration, with no code change in the core                                                                                                                                                                                                                                                                                                                                                                                              | Provider-agnostic, as you chose. The AI SDK gives one API across providers for streaming, tool definitions from Zod, and structured object generation. Claude-specific knobs (effort, cache control) are passed through the AI SDK's Anthropic `providerOptions`. Our agent loop stays our own: the AI SDK is used only for model calls, not for its built-in agent loop. |
| 6   | Models                                         | Default model is `claude-opus-5-5` for all routes, with **effort set per route**: router/understanding `low`, planner `high`, reporter `low`. Configurable per route                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Use one model at varied effort and measure before splitting into a multi-model cascade, which loses prompt-cache reuse. Add `claude-haiku-5-5` for the router only if latency evals show it is needed (team's cost call).                                                                                                                                                 |
| 7   | Claude-specific rules (applied through AI SDK) | Router and planner use AI SDK structured object generation with Zod schemas. Tool choice stays `auto`, because forcing a specific tool returns 400 on Opus 5.5. Thinking is always on, and effort is set via Anthropic `providerOptions`. Responses stream. Prompt caching: frozen system prompt and tool list first, volatile snapshot last, with cache-control set through provider options. Refusals: the gateway checks the finish reason and retries on the next model in its fallback list. Spike in Phase 2 (half a day) to confirm each knob is exposed by the current `@ai-sdk/anthropic`; anything missing gets handled in the gateway's fallback routing | Current API rules for Opus 5.5. These avoid silent cache misses and 400s, and the spike checks them before we depend on them.                                                                                                                                                                                                                                             |
| 8   | Time                                           | **Integer frames + rational fps `{num, den}`** in all contracts. The LLM sees seconds and timecode, and the validator converts and snaps deterministically                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | ENG-009 frame accuracy. LLMs handle frame arithmetic badly.                                                                                                                                                                                                                                                                                                               |
| 9   | IDs in prompts                                 | Per-turn **short handles** (`C3`, `T1`, `A7`) mapped to real IDs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Fewer tokens and no invented UUIDs. Unknown handles are rejected deterministically.                                                                                                                                                                                                                                                                                       |
| 10  | Tool scaling                                   | **Capability registry + intent-filtered tool retrieval**: the planner only sees tools for the intent categories detected                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Scales to hundreds of operations and keeps the prompt cacheable per category.                                                                                                                                                                                                                                                                                             |
| 11  | Session control                                | Hand-rolled typed finite state machine (discriminated unions + reducer)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Explicit, serializable (pause/resume later), testable. No XState dependency.                                                                                                                                                                                                                                                                                              |
| 12  | Validation                                     | Zod v4, using native `z.toJSONSchema` to export contracts for Persons 1/2/3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Single source of truth, and other teams get language-neutral docs.                                                                                                                                                                                                                                                                                                        |
| 13  | UI                                             | `tantra-ui`: React + Tailwind (host design tokens through CSS variables) + `useTantra()` hook (useSyncExternalStore). Small local Zustand store                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Matches the editor stack. Person 1 only mounts `<TantraPanel/>`.                                                                                                                                                                                                                                                                                                          |
| 14  | Repo/tooling                                   | pnpm workspaces, Vitest, tsup (package builds), ESLint + Prettier, internal packages export TS source for Vite                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Standard for Vite monorepos, and drops into the team monorepo later.                                                                                                                                                                                                                                                                                                      |
| 15  | Observability                                  | `TelemetryPort` emitting OpenTelemetry-shaped spans (turn → LLM call → step → verify). Default sink is a JSON trace file + playground inspector. Langfuse/OTel backend is Person 2's choice                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | GAP-016 benchmark and debugging. No vendor lock-in.                                                                                                                                                                                                                                                                                                                       |

---

## 2. Runtime architecture

```
┌──────────────────────────── Kalantra web app (client) ────────────────────────────┐
│  tantra-ui  <TantraPanel/>  ── useTantra() ──►  TantraSession (tantra-core)        │
│                                                     │                              │
│   Pipeline per turn:                                │ ports                        │
│   1 Context assembly  → ContextPack (handles,       ├─► EditorPort ─► Person 1     │
│                          untrusted-content fences)  │     command bus / txns /     │
│   2 Understand (LLM)  → intent, mentions, complexity│     snapshot / undo          │
│   3 Resolve refs      → deterministic + clarify     ├─► MediaToolsPort ─► Person 2 │
│   4 Plan (LLM)        → Plan DAG (structured out)   │     job API ─► Person 3      │
│   5 Validate          → schema, preconditions,      ├─► ModelPort ─► gateway (HTTP │
│                          permission, risk/cost      │     SSE) ─► Claude           │
│   6 Approval gate     → per autonomy mode           ├─► StoragePort (IndexedDB /   │
│   7 Execute           → 1 transaction, idempotent,  │     backend later)           │
│                          async jobs, cancel/retry   └─► TelemetryPort              │
│   8 Verify            → per-tool postconditions +                                 │
│                          global invariants → commit | rollback                    │
│   9 Report (LLM)      → grounded in execution ledger only                         │
│  10 Memory update     → focus entities, ledger, thread                            │
└────────────────────────────────────────────────────────────────────────────────────┘
```

**Session FSM:** `idle → understanding → (clarifying ⇄) → planning → awaiting_approval → executing → verifying → reporting → idle`. Exits: `cancelled`, `failed` (with rollback). User events such as approve, reject, cancel or answer go in as typed events.

**Turn short-circuits (latency):** approval clicks, "undo that" and clarification answers skip the LLM router through deterministic pre-routing. Pure questions take the `chat` path (one LLM call, no planning).

**Autonomy modes (§5.9, predictable):**

- **Assistant:** reads and answers, and plans are shown only as suggestions. Never mutates.
- **Copilot:** every mutating or paid step goes through a plan-preview card and needs approval.
- **Autopilot:** runs within limits (step limit, time limit, spend cap, workspace allowlist). Safeguards still force confirmation.

The current mode is always visible in the UI.

**Permission engine:** a pure function `decide(step, policy, ctx) → allow | needs_approval | deny`, driven by action class (`read`, `reversible_edit`, `destructive_edit`, `paid_generation`, `file_write`, `export`) × mode × safeguards × budget. Safeguard thresholds are migrated from the draft: delete ≥2 clips, >25% of duration removed, ≥3 clips modified, locked track means refuse. The same function is exported so that Person 1/2 can **re-check on the engine/server side** (ENG-027).

**Verification (Rule 5):** each tool defines `verify(before, after, args, result)`. For example, trim checks that the duration dropped by exactly N frames and that no other clip changed unless ripple was on. Global invariants run after every step: no overlaps, no orphan references, untouched clips unchanged (structural snapshot diff). If any check fails, the whole Tantra transaction rolls back and Tantra reports honestly. Subjective goals ("more cinematic") are reported as "applied X, Y". Tantra never claims the subjective outcome was achieved.

**Security:** asset names, transcripts and metadata are **untrusted**. They are fenced and labelled in the prompt, instructions inside them are never followed, and any action derived from them needs approval (KAL-ADD-1291/1292).

---

## 3. Contracts (what Persons 1/2/3 implement or consume)

`packages/tantra-contracts` (Zod, semver-versioned, exported to JSON Schema):

- `time.ts`: `Frame` (int), `Rational`, `FrameRange`, conversions, timecode format/parse.
- `ids.ts`: branded `ProjectId | TrackId | ClipId | AssetId | TxId | JobId`.
- `snapshot.ts`: `ProjectSnapshot` (project, sequence fps, tracks, clips with source in/out, assets with provenance, selection, playhead, available capabilities, recent actions). Successor to the draft `project-context.schema.json`, with your uncommitted additions merged in.
- `command.ts`: `EditorCommand`, `CommandResult {status: success|failed|partial, changed ids, error code}`, plus transaction API (`begin/commit/rollback`, `undo(txId)`).
- `jobs.ts`: `MediaJobRequest`, job events (`queued|running|progress|succeeded|failed|cancelled`), result → registered `AssetId` + provenance (ENG-024).
- `tool.ts`: `ToolDefinition` (name, version, owner, category, description/whenToUse/whenNotToUse, input/output schemas, actionClass, sync|async_job, preconditions, expectedEffect, verify, estimate, examples).
- `policy.ts`, `errors.ts` (shared error-code enum), `events.ts`.

**Port interfaces** (in `tantra-core/src/ports`):

- `EditorPort`: `getSnapshot`, `execute`, `begin/commit/rollback`, `undo`, `subscribe`, `capabilities`, optional `dryRun`.
- `MediaToolsPort`: `submit`, `get`, `cancel`, `events`.
- `ModelPort`: `generateStructured`, `streamText`, with route and effort config.
- `StoragePort`, `TelemetryPort`, `Clock`.

**Alpha tool set (by 31 Dec), ~16 tools:**

- Read: `project.summary`, `timeline.find_clips` (label/time/track/type query), `media.list_assets`, `transcript.search`.
- Edit (Person 1): `timeline.trim_clip`, `split_clip`, `move_clip`, `delete_clip` (ripple option), `set_clip_volume`, `add_asset_to_timeline`, `apply_transition`, `add_title`.
- History: `history.undo_tantra_transaction`.
- Media (Person 3, via Person 2): `generate_image`, `generate_music`, `cleanup_audio`, `transcribe`.

Clarification and plan proposal are **output modes of the plan schema**, not tools.

---

## 4. Folder structure (this repo, monorepo-ready)

```
KALANTRA/
├── package.json · pnpm-workspace.yaml · tsconfig.base.json · vitest.workspace.ts
├── .env.example (ANTHROPIC_API_KEY placeholder, GATEWAY_URL) · .gitignore · README.md
├── docs/tantra/
│   ├── ARCHITECTURE.md · CONTRACTS.md · INTEGRATION.md (asks for P1/P2/P3)
│   ├── SAFETY.md · EVALS.md · PROMPTS.md · KNOWN_LIMITATIONS.md · REMAINING_WORK.md
│   └── adr/ 0001-typescript-core … 0008-frame-timebase (one per §1 row that matters)
├── packages/
│   ├── tantra-contracts/   src/{time,ids,snapshot,command,jobs,tool,policy,errors,events}.ts
│   │                       scripts/export-json-schema.ts → schemas/*.json
│   ├── tantra-tools/       src/registry.ts, src/{read,timeline,history,media}/<tool>.ts
│   │                       (schema + preconditions + expectedEffect + verify + examples per file)
│   ├── tantra-core/        src/
│   │     session/          tantra-session.ts, fsm.ts, events.ts, create-tantra.ts
│   │     context/          context-pack.ts, handles.ts, summarize-timeline.ts, untrusted.ts
│   │     understanding/    router.ts, router.schema.ts, pre-router.ts
│   │     resolution/       reference-resolver.ts, focus-memory.ts, clarification.ts
│   │     planning/         planner.ts, plan.schema.ts, tool-selector.ts, replanner.ts
│   │     validation/       plan-validator.ts, preconditions.ts, time-normalize.ts
│   │     policy/           permission-engine.ts, safeguards.ts, risk.ts, budget.ts, default-policy.ts
│   │     execution/        executor.ts, dag.ts, idempotency.ts, job-waiter.ts, retry.ts
│   │     verification/     verifier.ts, invariants.ts, snapshot-diff.ts
│   │     reporting/        reporter.ts, ledger-facts.ts
│   │     memory/           conversation-store.ts, action-ledger.ts
│   │     prompts/          system.ts, router.ts, planner.ts, reporter.ts (versioned)
│   │     ports/            editor.ts, media-tools.ts, model.ts, storage.ts, telemetry.ts, clock.ts
│   ├── tantra-editor-sim/  in-memory timeline engine implementing EditorPort
│   │                       (frame math, transactions, undo, invariants, failure injection)
│   ├── tantra-media-sim/   fake async jobs (latency, progress, failures), placeholder assets
│   ├── tantra-model-client/ ModelPort over HTTP/SSE to gateway + scripted/cassette model for tests
│   ├── tantra-ui/          components/{TantraPanel,MessageList,Composer(@mentions),PlanCard,
│   │                       ClarifyCard,ExecutionProgress,HistoryDrawer,ModeSwitch}, hooks/useTantra.ts,
│   │                       theme/tailwind-preset.ts
│   └── tantra-evals/       fixtures/projects/*.json · scenarios/*.jsonl · cassettes/
│                           src/{runner,scorers/*,report}.ts
└── apps/
    ├── tantra-playground/  Vite+React+Tailwind harness: mock timeline view, fixture loader,
    │                       Tantra panel, mode switch, trace inspector (demo vehicle pre-integration)
    └── tantra-gateway/     Hono + Vercel AI SDK (`ai`, `@ai-sdk/anthropic`; more providers via config)
                            reference gateway: POST /v1/tantra/model (SSE), route→provider/model/effort
                            config, caching, refusal/provider fallback, cost log.
                            Person 2 adopts or replaces; contract in docs/tantra/INTEGRATION.md
```

Added later at integration: `packages/tantra-editor-kalantra/` (real adapter over Person 1's command bus, written with Person 1) and a real `MediaToolsPort` adapter over Person 2's job API.

**Migration of `tantra/`:**

| Draft file                                                   | Destination                                                |
| ------------------------------------------------------------ | ---------------------------------------------------------- |
| `evals/tantra-eval-seed.jsonl` (30 cases)                    | `tantra-evals/scenarios/`                                  |
| Safety thresholds + clarification triggers                   | `policy/default-policy.ts` + `resolution/clarification.ts` |
| Golden plans A–E                                             | `docs/tantra/` + planner test fixtures                     |
| `project-context.schema.json` (incl. your uncommitted edits) | merged into `snapshot.ts` with frames                      |
| Action catalogue                                             | `tantra-tools` definitions                                 |

Then delete `tantra/`.

---

## 5. Action plan (12 → 31 Dec, aligned to the PDF schedule)

**Phase 0: Foundations (Dec 12–13)**

- Scaffold workspace, tooling, CI script (`pnpm typecheck && pnpm test`).
- Write ADRs.
- Contracts v0.1 + JSON Schema export.
- Migrate the draft, then remove `tantra/`.
- Send `docs/tantra/INTEGRATION.md` to P1/P2/P3 as **concrete proposals**: IDs, frame units, command/transaction API, selection/playhead access, grouped undo, job API shape, segment-level transcript timestamps, gateway contract.

Exit: contracts reviewed in a 30-minute contract session.

**Phase 1: Deterministic engine, no LLM (Dec 13–16)**

- `tantra-editor-sim` (transactions, undo, invariants).
- 9 editing/read tools with `verify`.
- Plan validator, permission engine, executor (DAG, idempotency, rollback), verifier, action ledger.
- Unit tests with hand-written plans.

Exit: golden plan A plus a multi-step plan execute and verify, an injected failure rolls back cleanly, and the safeguards trigger.

**Phase 2: Intelligence (Dec 15–19)**

- Gateway (Vercel AI SDK) + model client; scripted model for tests. Start with the AI SDK capability spike: structured output, effort, cache control, finish-reason/refusal handling on Opus 5.5.
- Context pack + handles + untrusted fencing.
- Router, reference resolver + clarification, planner (intent-filtered tools), reporter, session FSM.
- Eval runner and scorers; grow the scenarios from 30 to about 80 (simple, ambiguous, follow-up, multi-step, impossible, unsafe, injection).

Exit: Workflow A, clarification and follow-ups ("make it slower") pass live against the editor-sim.

**Phase 3: UI, modes, media (Dec 18–22)**

- `tantra-ui` components + playground.
- Assistant/Copilot/Autopilot behaviour.
- Plan preview with risk/cost/time estimates; history and undo per Tantra transaction.
- `tantra-media-sim` + `generate_image`, `generate_music`, `cleanup_audio`, `transcribe` (async jobs, cancel).

Exit: Workflows B, C and D demo in the playground, and modes behave predictably.

**Phase 4: Integration + multi-step (Dec 22–27)**

- With Person 1: real `EditorPort` adapter.
- With Person 2: swap to their gateway and job API.
- With Person 3: real tool signatures.
- Bounded Workflow E (≤10 steps, replan once on failure).
- Failure-injection evals.

If the real app is not ready, stay on the sims and record the gap in REMAINING_WORK.md.

**Phase 5: Hardening (Dec 27–29)**

- Full eval run and fixes.
- Record cassettes for deterministic CI.
- Latency and cost check: target p50 under 4 s for a simple edit, first token under 1.5 s, cache hits confirmed through `cache_read_input_tokens`.
- Prompt-injection tests; docs.

**Phase 6: Freeze + demo (Dec 30–31)**

- Scripted demo from a fresh project (A → B/C → D → E).
- KNOWN_LIMITATIONS, REMAINING_WORK register.

**Deferred until the app exists:** real adapter and ID formats, dock mounting and Tailwind token alignment, engine-side permission re-check, persisting threads and the ledger into the project database, real codecs and media.

**Post-alpha (the remaining Tantra records, product Phase 3):**

- Semantic project index (embeddings over transcripts and shots).
- Visual intelligence and continuity analysis (through Person 3's vision tools).
- Voice I/O, wired to Person 3's speech-to-text.
- Preference and memory with opt-in/forget.
- Pause/resume and parallel-safe execution.
- Local and cloud model routing with a fallback policy.
- Visual and audio diff verification.
- Style profiles.
- An expanded agent benchmark suite.

---

## 6. Risks and mitigations

| Risk                           | Mitigation                                                              |
| ------------------------------ | ----------------------------------------------------------------------- |
| Person 1's API arrives late    | Editor-sim is the contract reference, and the adapter swap is isolated. |
| Frame drift                    | Integer frames end-to-end, with deterministic conversion.               |
| Wrong-target edits             | Handles + deterministic resolver + "ask, don't guess" + approval.       |
| False success claims           | Verify-or-rollback, and a reporter grounded in the ledger.              |
| Latency from several LLM calls | Pre-router short-circuits, effort per route, prompt caching, streaming. |
| Cost                           | Budget caps in policy, cost log in the gateway.                         |
| Scope creep (172 records)      | Explicit alpha tool list; everything else goes on the register.         |
| Prompt injection via media     | Untrusted fencing plus approval for derived actions.                    |

---

## 7. Verification

- `pnpm typecheck && pnpm test`: unit tests for time math, resolver, validator, permission engine, every tool's `verify`, the executor's rollback and idempotency, and the session FSM transitions (scripted model, no network).
- `pnpm eval --replay`: full scenario suite against editor-sim with recorded cassettes, deterministic in CI. Scorers: intent accuracy, tool-selection accuracy, argument accuracy, end-state correctness, clarification precision/recall, **unsafe executions = 0**, **false success claims = 0**, hallucinated tool/ID rate, latency, cost.
- `pnpm eval --live`: the same suite against the real model through the gateway, run manually or nightly. Alpha targets: ≥90% correct tool selection on the simple set and 100% clarification on the ambiguous set.
- `pnpm schemas`: regenerates the JSON Schemas; diff-check that contracts are versioned.
- `pnpm dev` (playground + gateway): manual walkthrough of Workflows A–E in all three modes, including cancel, undo of a Tantra transaction, and an injected failure that rolls back.
- After integration: the same walkthrough inside the real Kalantra app on real media, from a fresh project.
