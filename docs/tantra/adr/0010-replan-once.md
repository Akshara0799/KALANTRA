# ADR 0010: Re-plan once after a failed run, and only for failures a new plan can avoid

- Status: Accepted (2026-12-16)
- Refines: PLAN.md Phase 4 ("bounded Workflow E, replan once on failure")

## Context

Multi-step plans (Workflow E) fail more often than single edits: a later step meets a project that earlier steps changed, a placement overlaps, a time lands outside a clip. The executor already rolls the whole plan back. The question is what Tantra does next.

Re-planning in a loop hides failures, costs model calls and can repeat paid jobs. Never re-planning makes every small mismatch a dead end.

## Decision

- A rolled-back plan is re-planned **at most once per turn**, with the failure, the steps that had worked, and the media already generated given to the planner as feedback (`tantra-core/src/execution/replan.ts`).
- Only failures a different plan can avoid qualify: `CLIP_NOT_FOUND`, `TRACK_NOT_FOUND`, `ASSET_NOT_FOUND`, `INVALID_TIME_RANGE`, `INVALID_ARGUMENT`, `PRECONDITION_FAILED`, `OVERLAP_CONFLICT`, `VERIFICATION_MISMATCH`. Locked tracks, cancels, approvals, permissions, job and provider failures and internal errors are reported, not re-planned.
- The new plan goes through validation, permissions and approval again. If it has a paid step (generation, clean-up, transcription), it needs approval even in Autopilot (safeguard `replan_paid_generation`).
- The reply always starts with what failed first and that it was undone.
- `maxReplans: 0` in the policy turns it off; the schema allows only 0 or 1. Plans are also capped at 10 steps (`MAX_PLAN_STEPS`), whatever the mode.

## Consequences

- A failing multi-step request costs at most one extra planner call.
- The user never pays twice without being asked, and Tantra never works around a choice the user made (a locked track).
- The eval format gained `replan` expectations and two-attempt golden plans, so this behaviour is tested without a model.
- A request that genuinely needs more than 10 steps must be split by the user; the limit can be raised once live evals show multi-step plans are reliable.
