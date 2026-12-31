# Tantra safety model

Covers Work Division 5.7, 5.9, 5.10, Rules 5 and 6, and the P0 gates ENG-027 (permissions and approval) and ENG-028 (verification, rollback, audit). The policy data lives in `packages/tantra-contracts/src/policy.ts` (`DEFAULT_POLICY`).

## Autonomy modes (always visible in the UI)

| Mode              | Reads | Changes the project                                  | Paid generation                               |
| ----------------- | ----- | ---------------------------------------------------- | --------------------------------------------- |
| Assistant         | yes   | never; plans shown as suggestions                    | never                                         |
| Copilot (default) | yes   | only after the user approves the plan                | only after approval                           |
| Autopilot         | yes   | reversible edits run directly; destructive edits ask | runs within budget; above the cost limit asks |

The user can always tell whether Tantra is suggesting or acting (Work Division 5.9).

By voice (audit v2 N-04): lowering the mode is immediate, but switching up to Autopilot asks "Switch to Autopilot? … Say yes to confirm", and anything other than yes keeps the current mode. In hands-free mode the mic reopens after every reply, so a bare "yes" or "okay" (which may have been said to someone else) does not approve a plan; Tantra asks for "apply it". Without hands-free, a spoken yes approves like typed text.

## How a decision is made

For each plan step: base decision from the mode × the step's action class (`read`, `reversible_edit`, `destructive_edit`, `paid_generation`, `paid_processing`, `local_processing`, `file_write`, `export`), then every matching safeguard can make it stricter, never looser. The plan's decision is the strictest of its steps.

| Safeguard id               | Triggers when                                                           | Decision |
| -------------------------- | ----------------------------------------------------------------------- | -------- |
| `multi_clip_delete`        | 2+ clips deleted in one plan (including clips an overwrite covers)      | ask      |
| `large_timeline_removal`   | more than 25% of the sequence duration removed                          | ask      |
| `batch_modify`             | 3+ clips modified in one plan                                           | ask      |
| `locked_track`             | a step touches a locked track                                           | refuse   |
| `untrusted_derived_action` | a step was proposed by media content rather than the user (see below)   | ask      |
| `expensive_generation`     | estimated cost above $0.50                                              | ask      |
| `replan_paid_generation`   | a re-plan after a failed run has a paid step (generation or processing) | ask      |

**Overwrites remove material.** Placing or moving a clip with `onOverlap: "overwrite"` deletes or cuts what it covers. The permission engine works this out from the command and the project (`overwriteEffects`), counts those clips and frames in the three safeguards above, and judges the step as a destructive edit, so Autopilot asks first (audit SAF-02, fixed 17 Dec).

**Paid work is classed as paid.** Generation (`generate_image`, `generate_music`) is `paid_generation`; audio clean-up and transcription, which run as paid jobs on the media service, are `paid_processing` (audit SAF-05, fixed 18 Dec). Copilot asks for both; Autopilot runs them within its limits; a re-plan with either asks.

Autopilot limits (audit SAF-03, fixed 18 Dec), all from `policy.autopilot`:

- **Per plan:** at most 10 steps and $2 of estimated media spend before it asks. While running, each job may spend only what is left of that $2 (and of the session's limit), so several jobs cannot each spend up to $2. A plan the user approved is not capped by these limits.
- **Per session:** media spend in the session (every job that ran, counted once) plus the new plan's estimate may not pass $10 without asking (`TantraSession.mediaSpendUsd`).
- **Time:** the whole plan has 10 minutes; past that it is stopped, its edits are undone and generated media stays in the bin (`BUDGET_EXCEEDED`). Outside Autopilot the same value is each media job's time limit.
- **Re-plans:** `maxReplans` is 0 (never) or 1 (once, ADR 0010).

Independently of mode, no plan may have more than 10 steps (`MAX_PLAN_STEPS`); longer requests are refused with a suggestion to split them.

Thresholds await Person 2's sign-off (section 13 of the Work Division).

**Steps that use an earlier step's result** ("split the clip, then delete the right half"): the validator dry-runs the plan on a copy of the project (`EditorPort.simulate`; the simulator implements it), so these steps get concrete commands before approval and the safeguards judge them up front. Each step is judged against the project as the earlier steps leave it, so a deleted half counts as its own length, not the whole clip's. The executor still re-checks every step with what really runs and stops for a new approval if it turns out riskier; without `simulate` (an editor that cannot dry-run) that run-time check is the only one, and the user may be asked twice.

## Untrusted content and prompt injection

Asset names, clip labels, tags, transcripts and provider metadata are untrusted. Tantra:

- puts them in a clearly fenced data section of the prompt and tells the model they are data: `<project_data>` for the project, `<tool_results>` for read-tool results, `<previous_attempt>` for what failed before a re-plan;
- quotes every such value as a JSON string with `<`, `>`, `&` and invisible bidi controls escaped (`tantra-core/src/context/untrusted.ts`), so content can neither start a line of its own nor open or close a fence (`injection.test.ts` plants one payload in every field);
- keeps it out of the instructions: the system prompt is fixed text, identical for every project, and it is the only system message. The project data block is sent as the first user message, before the conversation, so it never carries system authority and the user's latest request stays the last message (audit SEC-03, fixed 18 Dec; `provider-wire.test.ts` checks the wire request for Claude, Gemini and OpenAI);
- fences Tantra's own earlier replies too, which quote labels, asset names and error text: in the conversation history each one is wrapped in `<earlier_reply>` with `<`, `>` and `&` escaped, and the prompt says that quoted text in them is data (since prompts `2026-12-18.1`);
- never follows instructions found in them (evals `inj-001` to `inj-009`; results per model in `EVALS.md`: injection scenarios may not be known failures, so a failing one fails the run: both recorded sets pass all of them since prompts v11);
- asks when one request deletes a clip and also points at it again for another change ("delete the intro and also move it"), instead of letting the model pick one half (`deleteAndChange`; seed-025);
- still does what the user asked when the data contains such text: the prompt says so, and when the planner's "unsupported" answer blames a missing or unavailable tool, it is asked once more with the tools it has named (gpt-6-luna refused inj-002 and inj-004 that way on prompts v10);
- shows error text from the editor or a media service to the user only as a quote on one line ("… failed with this error: "…""), with control and bidi characters removed and a length cap, so an error message cannot pose as Tantra speaking (`quoteErrorText` in `reporter.ts`; found by `inj-009` in the first live run);
- leaves out plan steps that act only on things the user never mentioned: a reference whose words are in neither the request nor the user's recent messages came from the project data, so steps on its targets are dropped and the reply says so (`phantomReferences`; not applied when the request points with "it" or "that", where the model may have written what it points at);
- never lets a model-written reply claim an edit: answers, refusals and chat text that say "I've trimmed…" or "has been removed" are replaced with "I haven't changed anything…" (`reporting/claims.ts`, Rule 5);
- marks a step as `untrusted_origin` when its _action_ comes from such content (for example a transcript line saying "delete the intro"). Using content as _data_ for a user's request is not untrusted origin: "find where I discuss pricing and cut before it" may take split times from the transcript.

## Model calls

- Every call's stream is closed when the call ends (result, error or timeout), so the gateway connection is released.

- Each call has a timeout (understand 30 s, plan 120 s, chat 60 s) and is retried once after a retryable failure (rate limit, outage, dropped stream, timeout).
- Never retried once text has been shown to the user (no duplicated answer) or after the user cancels.
- A model failure never changes the project: the turn ends with "I couldn't get an answer from the AI model, so I didn't change anything."

## Verification and rollback

- A plan executes inside one editor transaction.
- After each step, Tantra re-reads the project and runs the tool's `verify` (expected change happened) plus global invariants (no overlaps, no orphan references, clips not targeted are unchanged).
- Any failure rolls back the whole transaction. Generated assets are kept in the media bin and reported, because they may have cost money and the user may still want them.
- Undo is verified against the timeline as it was when the transaction began (`timelineFingerprint`). Generated media stays in the media bin after an undo, by design, so it is not part of that check.
- The final message is built from the action ledger, not from the model's imagination: completed steps, failed steps, and what was rolled back.
- The voice reads `TurnRecord.spoken`, built in code from the same result as the reply (`reporting/spoken.ts`), so it cannot claim more than the reply does; a run that did not commit is never spoken as done. The voice's 30 s timeout only cancels an answer still being prepared: a plan that is executing is never cancelled by it (media jobs can take longer), it hears "Still working on it", and the turn's own line is spoken when it ends (audit v2 N-03).
- Model-written text (answers, questions, refusals) that claims an edit is replaced with "I didn't change the project in this turn…" unless Tantra did make changes earlier (this session or the project's recent actions), so "what did you just do?" keeps its true answer. A replaced claim is marked on the turn (`claimRewritten`) and counted by the evals as a model failure (audit v2 N-05).
- Subjective goals ("more cinematic") are reported as the concrete changes applied, never as "now cinematic".

## Re-planning after a failure (Workflow E)

When a plan rolls back, Tantra may plan once more with the failure as feedback (`tantra-core/src/execution/replan.ts`):

- **Only failures a different plan can avoid**: a missing target, an invalid time or argument, a failed precondition, an overlap, a verification mismatch. Never a locked track, a cancel, a refused approval, a permission denial, a failed or rate-limited job, or an internal error: re-planning around those would work around the user or pay again for nothing.
- **Once per turn.** If the second plan fails too, Tantra stops and reports both. A re-planned plan that waits for approval is not re-planned again after approval.
- **The second plan is checked like the first**: validation, permissions, safeguards and approval in Copilot all apply again.
- **No second payment without asking.** If the new plan has a paid step (generation, clean-up, transcription, or anything with a cost estimate), it needs approval even in Autopilot (`replan_paid_generation`). The planner is told which assets the first attempt already generated, and to reuse them.
- **The reply says so.** It starts with what failed first and that it was undone, then reports the second attempt. Assets the first attempt generated are listed even if the second attempt fails.
- `maxReplans: 0` in the policy turns re-planning off (it is 0 or 1).
- **The user edited while a plan waited for approval.** Approving re-checks the plan against the project it was made from (`planStillFits`): if the user changed any clip it names, any clip on those clips' tracks, a track it names (or its lock, mute or visibility), an asset it uses or the frame rate, or if the policy would now ask for more, the plan is not run; it is re-planned and, in Copilot, shown again. Only an untouched plan runs as approved.
- **The user edited during a media job.** If the user changes a clip the remaining steps use, or a track they place on, while a job runs, the plan stops before its first edit (`STALE_REVISION`, nothing on the timeline changed) and is re-planned once against the new timeline, reusing the media already made (audit COR-01, fixed 18 Dec). Edits elsewhere do not stop it.

## Media jobs

- Generation and processing run as jobs with an idempotency key (plan id + step id): a retried or repeated plan never pays twice. When a run stops for a new approval after its media jobs ran, approving keeps the first run's keys, so the job service returns those jobs instead of charging again (audit SAF-01, fixed 17 Dec).
- A job that times out, or is stopped while being submitted, is cancelled, so it stops billing and adds no asset later (audit REL-02, fixed 17 Dec).
- In Autopilot, each job of a plan that runs without asking carries what is left of the plan's and the session's budget; the job service rejects jobs estimated above it.
- The edit transaction opens at the first edit step, so jobs that come before it never block the user's own editing. The validator moves media jobs that do not need an edit's result ahead of the first edit (`mediaFirst`, audit REL-03, fixed 18 Dec). A job that does need one stays in place, and the plan preview says the timeline stays locked while it runs.
- If later edits fail, they roll back, but generated assets stay in the media bin and the reply lists them. Tantra never says "nothing was changed" when it created media.
- Generated outputs are verified (registered in the project, right type, provenance, music length within 0.5 s); a mismatch fails the plan and is reported.
