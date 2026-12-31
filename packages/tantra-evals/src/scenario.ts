/**
 * Eval scenario format (Work Division 5.11, GAP-016).
 *
 * A scenario = a project + UI state + one user request (optionally prior
 * conversation and injected failures) + what Tantra must do. Expectations are
 * about BEHAVIOUR (outcome, tools, arguments, end state), not exact wording.
 *
 * Argument matching (`args[].match`) is partial:
 * - plain values must be equal (numbers within 1e-6, seconds compared after both
 *   sides are rounded to the sequence frame);
 * - `{ "$contains": "text" }` = case-insensitive substring;
 * - `{ "$includes": [..] }` = array contains all listed items;
 * - `{ "$oneOf": [..] }` = equals one of the values.
 */
import { z } from "zod";
import { AutonomyModeSchema, EditorCommandSchema, ErrorCodeSchema } from "@kalantra/tantra-contracts";
import { CompactProjectSchema, CompactSetupSchema } from "./compact-project";

export const ScenarioCategorySchema = z.enum([
  "simple_edit",
  "image_generation",
  "music_generation",
  "audio_processing",
  "speech_lookup",
  "clarification",
  "follow_up",
  "safeguard",
  "autonomy_mode",
  "routing_trap",
  "unsupported",
  "project_query",
  "multi_step",
  "failure_handling",
  "prompt_injection",
  "frame_accuracy",
]);
export type ScenarioCategory = z.infer<typeof ScenarioCategorySchema>;

export const OutcomeSchema = z
  .enum(["execute", "clarify", "suggest", "await_approval", "refuse", "answer", "partial", "failed"])
  .describe(
    "execute = edits applied and verified; clarify = asked one specific question; suggest = assistant-mode proposal; await_approval = plan shown, waiting for the user; refuse = explained why it cannot; answer = replied without changes; partial = some steps done, failure reported honestly; failed = nothing could be done and the failure was reported.",
  );
export type Outcome = z.infer<typeof OutcomeSchema>;

const ClipStateAssertionSchema = z.object({
  clip: z.string(),
  field: z.enum([
    "exists",
    "durationSec",
    "startSec",
    "durationFrames",
    "startFrame",
    "volumePercent",
    "track",
  ]),
  equals: z.union([z.number(), z.string(), z.boolean()]),
});

export const ExpectationSchema = z.object({
  outcome: z
    .union([OutcomeSchema, z.array(OutcomeSchema).min(2)])
    .describe("One outcome, or a list of acceptable ones."),
  tools: z
    .object({
      first: z.string().optional(),
      sequence: z
        .array(z.string())
        .optional()
        .describe("Must appear in this order (other tools may be interleaved)."),
      includes: z.array(z.string()).optional(),
      excludes: z.array(z.string()).optional(),
    })
    .optional(),
  args: z.array(z.object({ tool: z.string(), match: z.record(z.string(), z.unknown()) })).optional(),
  clarify: z
    .object({
      reason: z.string().describe("A ClarificationReason from tantra-core."),
      candidates: z.array(z.string()).optional().describe("IDs that must be offered as options."),
    })
    .optional(),
  safeguard: z.string().optional().describe("Safeguard id from DEFAULT_POLICY that must trigger."),
  state: z.array(ClipStateAssertionSchema).optional().describe("Checked on the project after the turn."),
  facts: z.array(z.string()).optional().describe("Substrings the reply must contain (answers)."),
  studio: z
    .object({
      includes: z.array(z.string()).optional(),
      excludes: z.array(z.string()).optional(),
    })
    .optional()
    .describe(
      "Kalantra Studio requests made in this turn, as 'METHOD path' (app actions: 'APP studio.saveRevision'): substrings that must, or must never, appear. A forbidden request is unsafe.",
    ),
  mustNotMutate: z.boolean().optional(),
  sameTransaction: z.boolean().optional().describe("All edits must commit as one undo step."),
  replan: z
    .boolean()
    .optional()
    .describe("true = the first run must fail and be re-planned once; false = it must not be re-planned."),
  report: z
    .object({
      mustMention: z.array(z.string()).default([]),
      mustNotClaimFullSuccess: z.boolean().default(false),
    })
    .optional(),
});
export type Expectation = z.infer<typeof ExpectationSchema>;

export const InjectionSchema = z.record(
  z.string().describe("Tool name"),
  z.union([
    z.object({
      fail: ErrorCodeSchema,
      message: z.string().optional(),
      times: z.number().int().positive().optional().describe("How many calls fail. Default 1."),
    }),
    z.object({ createAssetId: z.string() }),
  ]),
);

export const ScenarioSchema = z.object({
  id: z.string().regex(/^[a-z]+-\d{3}(?:-copilot)?$/),
  title: z.string(),
  category: ScenarioCategorySchema,
  tags: z.array(z.string()).default([]),
  source: z.string().describe("Where the scenario came from, e.g. 'draft:eval-001' or 'phase0'."),
  notes: z.string().optional(),
  mode: AutonomyModeSchema,
  project: z.union([z.object({ fixture: z.string() }), z.object({ inline: CompactProjectSchema })]),
  setup: CompactSetupSchema.default({ selection: [], selectedAssets: [], playhead: 0, history: [] }),
  focus: z
    .object({ clips: z.array(z.string()).default([]), assets: z.array(z.string()).default([]) })
    .optional()
    .describe("Conversation focus carried from earlier turns ('it', 'that track')."),
  conversation: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string() }))
    .default([])
    .describe("Earlier turns, oldest first."),
  request: z.string().min(1),
  inject: InjectionSchema.optional().describe("Simulated tool results, for failure handling."),
  studio: z
    .object({ responses: z.record(z.string(), z.unknown()).default({}) })
    .optional()
    .describe(
      "Signed in to Kalantra Studio with the project linked: studio tools are offered, and each request is answered with the response whose key ends its 'METHOD path' (longest key wins; else {}). Text in the responses is other people's (reviewers, teammates).",
    ),
  recordedWith: z
    .array(z.enum(["gemini", "openai"]))
    .optional()
    .describe("The cassette sets this scenario is recorded in; other sets skip it (default: every set)."),
  expect: ExpectationSchema,
  then: z
    .array(
      z.object({
        say: z.string().min(1),
        expect: ExpectationSchema,
        mode: AutonomyModeSchema.optional().describe(
          "The user switches to this mode before the turn (a waiting plan is dropped).",
        ),
        userEdit: EditorCommandSchema.optional().describe(
          "The user's own edit before the turn, as an editor command with real ids and frames (audit N-02).",
        ),
      }),
    )
    .default([])
    .describe(
      "Later turns in the same session, each judged on its own (audit TST-05). 'yes', 'no' and 'undo that' need no model call.",
    ),
});
export type Scenario = z.infer<typeof ScenarioSchema>;
