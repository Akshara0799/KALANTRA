# ADR 0003: Tantra's loop runs in the client; models go through a gateway

- Status: Accepted (2026-12-12)

## Context

The project state, command bus and undo stack live in the client. Verification reads state after every step. API keys must never reach the client.

## Decision

The Tantra session runs inside the app (main thread first, a Web Worker if profiling shows a need). Every LLM call goes to a server-side model gateway over HTTP + Server-Sent Events (`contracts/model-gateway.ts`). The gateway holds keys, chooses provider and model per route, and logs cost. (Budgets: the backend's governance hook on the gateway, 24 Dec; audit SEC-02.)

## Consequences

- No round trip to a server for each edit or verification.
- Same code in the browser and in a desktop shell.
- Long autopilot plans stop if the tab closes. Acceptable for the alpha; persisted plan state (Phase 3+) allows resume.
- Because the core is environment-agnostic, moving the loop server-side later is an adapter change.
