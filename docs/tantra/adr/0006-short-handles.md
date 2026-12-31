# ADR 0006: Short handles instead of real IDs in prompts

- Status: Accepted (2026-12-12)

## Context

Real IDs are long opaque strings. Models occasionally invent or mistype them, which would make Tantra edit the wrong clip or fail.

## Decision

Each turn, the context builder assigns short handles: clips `C1..`, tracks `T1..`, media assets `M1..` (renamed from `A1..` in Phase 6: editors call audio tracks A1, A2), transactions `X1..`. The prompt and the LLM-facing tool inputs use only handles. The plan validator maps handles back to real IDs and rejects any handle that was not issued this turn.

## Consequences

- Fewer tokens; invented IDs are caught deterministically.
- Handles are not stable across turns, so conversation focus stores real IDs and re-issues handles.
