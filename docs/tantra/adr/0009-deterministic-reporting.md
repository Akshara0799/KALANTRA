# ADR 0009: Reports are built from results, not written by the model

- Status: Accepted (2026-12-14)
- Supersedes: the LLM "report" step in PLAN.md section 2

## Context

The plan had a final LLM call that summarised what Tantra did. Rule 5 and Work Division 5.10 require that Tantra never reports success that did not happen. A model-written summary can drift from the facts, adds a model call (latency, cost) to every edit, and is hard to test.

## Decision

Every message about what Tantra did, will do or cannot do is built deterministically (`tantra-core/src/reporting/reporter.ts`) from the execution result and each tool's own `describeEffect` text: results, plan proposals, assistant-mode suggestions, refusals, failures with rollback. The model writes free text only for answers (project questions, general editing questions, answers from read tools), through the `chat` route.

## Consequences

- A report cannot claim an edit that did not happen; the eval judge counts "false success" and expects 0.
- A simple edit takes two model calls (understand, plan) instead of three.
- Wording is plainer than a model's. Tool descriptions are written to read well in these messages.
- The gateway keeps the `report` route for later use (for example summarising long multi-step runs).
