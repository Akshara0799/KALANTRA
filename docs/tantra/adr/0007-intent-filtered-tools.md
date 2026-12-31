# ADR 0007: Intent-filtered tool retrieval

- Status: Accepted (2026-12-12)

## Context

Every feature in the MVP backlog carries a "Tantra command intent", so the tool registry will grow to hundreds of operations. Listing them all in every prompt costs tokens, hurts tool-selection accuracy and breaks prompt caching.

## Decision

The understand step classifies intents (`tantra-core/src/understanding/intents.ts`). The planner only sees tools in the categories mapped to those intents, plus read tools. Tools are ordered deterministically so each category combination produces a byte-identical, cacheable tool block.

## Consequences

- Prompt size stays roughly constant as tools are added.
- A wrong intent classification hides the right tool. Mitigation: `multi_step_workflow` and low-confidence classifications include all categories; evals track misses.
