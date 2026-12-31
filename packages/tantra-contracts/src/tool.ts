/**
 * Tool definitions (ENG-026: typed command and tool registry).
 *
 * A tool is what the planner can choose. Its INPUT schema is LLM-facing:
 * seconds and short handles (C1, T2, M3), because models reason about those
 * reliably. The tool then compiles its input into frame-based editor commands
 * or a media job request, deterministically.
 *
 * Every mutating tool must provide `verify`: Tantra never reports success from
 * the command status alone (Rule 5).
 *
 * `ToolDefinition` contains functions, so it is a TypeScript interface.
 * `ToolManifestSchema` is its serialisable part, exported as JSON Schema for
 * capability discovery and for other teams' documentation.
 */
import { z } from "zod";
import type { EditorCommand, ChangeSet } from "./command";
import type { MediaJobRequest, MediaJobStatus } from "./jobs";
import type { ActionClass } from "./policy";
import { ActionClassSchema } from "./policy";
import type { ProjectSnapshot } from "./snapshot";

export const ToolOwnerSchema = z.enum(["editor", "media", "tantra"]);
export type ToolOwner = z.infer<typeof ToolOwnerSchema>;

export const ToolCategorySchema = z.enum([
  "project.read",
  "timeline.read",
  "timeline.edit",
  "audio.edit",
  "history",
  "media.generate",
  "media.process",
  "speech",
  "editor.command",
  "ui.navigate",
  "studio",
]);
export type ToolCategory = z.infer<typeof ToolCategorySchema>;

export const ToolManifestSchema = z.object({
  name: z.string().regex(/^[a-z]+(\.[a-z_]+)+$/, "namespace.verb_noun, e.g. timeline.trim_clip"),
  version: z.string(),
  owner: ToolOwnerSchema,
  category: ToolCategorySchema,
  summary: z.string().describe("One line, shown to the planner."),
  whenToUse: z.string(),
  whenNotToUse: z
    .string()
    .optional()
    .describe("Routing guardrails, e.g. 'not for audio cleanup: use media.cleanup_audio'."),
  actionClass: ActionClassSchema,
  execution: z.enum(["read", "editor", "media_job", "undo", "studio"]),
  inputJsonSchema: z.record(z.string(), z.unknown()),
  examples: z.array(z.object({ request: z.string(), input: z.record(z.string(), z.unknown()) })),
});
export type ToolManifest = z.infer<typeof ToolManifestSchema>;

/** A problem found before execution. Blocking issues stop the step. */
export interface Issue {
  code: string;
  message: string;
  blocking: boolean;
  /** When the issue is resolvable by asking the user (e.g. ambiguous target). */
  askUser?: { question: string; candidates?: string[] };
}

/** One check performed by `verify`. */
export interface VerificationCheck {
  name: string;
  passed: boolean;
  expected: string;
  observed: string;
}

export interface VerificationResult {
  passed: boolean;
  checks: VerificationCheck[];
}

/** Context handed to tool functions. Handles are already resolved to real IDs. */
export interface ToolContext {
  snapshot: ProjectSnapshot;
  /**
   * Reads from the editor beyond the snapshot (a read-only engine command), where the editor
   * offers it (EditorPort.query). Read tools only.
   */
  query?: (command: string, params: Record<string, unknown>) => Promise<unknown>;
}

/**
 * A request to Kalantra Studio (backend-ts), made for a studio tool. `{project}` is the linked project.
 * `method: "APP"` is an action the Kalantra app runs with its own Studio connection, because it
 * moves files (saving a revision, sending a clip): `path` names the app command
 * (`studio.saveRevision`…) and `body` its parameters; the answer is the action's result.
 */
export interface StudioCall {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE" | "APP";
  path: string;
  body?: unknown;
}

export interface VerifyInput<I> {
  input: I;
  before: ProjectSnapshot;
  after: ProjectSnapshot;
  changes: ChangeSet;
  /** Present for media-job tools. */
  job?: MediaJobStatus;
  /** Kalantra Studio's answer, for studio tools. */
  response?: unknown;
}

export type ToolBinding<I> =
  /** Reads the project; `run` may return a promise (reads through `ctx.query`). */
  | { kind: "read"; run: (input: I, ctx: ToolContext) => unknown }
  /**
   * A request to Kalantra Studio (review links, invites, revisions, the media library, the AI
   * policy), made through the signed-in session; never inside an editor transaction. Read-class
   * studio tools return the answer to the model like read tools.
   */
  | { kind: "studio"; call: (input: I, ctx: ToolContext) => StudioCall }
  | { kind: "editor"; compile: (input: I, ctx: ToolContext) => EditorCommand[] }
  | {
      kind: "media_job";
      compile: (input: I, ctx: ToolContext) => Omit<MediaJobRequest, "projectId" | "idempotencyKey">;
    }
  /** Reverts a committed transaction through EditorPort.undo; never runs inside a transaction. */
  | { kind: "undo"; transaction: (input: I) => string };

/**
 * Kinds of project objects an input field can point at. The plan validator maps
 * the value (a short handle such as "C3", or a step output such as "@s1.right")
 * to a real ID before the tool sees it.
 */
export type RefKind = "clip" | "clips" | "track" | "asset" | "transaction";

/** Values a step exposes to later steps, e.g. split -> { left, right }. */
export type StepOutputs = Record<string, string | string[]>;

export interface ToolDefinition<I = unknown> {
  name: string;
  version: string;
  owner: ToolOwner;
  category: ToolCategory;
  summary: string;
  whenToUse: string;
  whenNotToUse?: string;
  actionClass: ActionClass;
  /** LLM-facing input: seconds, and refs as strings. */
  input: z.ZodType<I>;
  /** Which input fields are references, and to what. */
  refs: Partial<Record<keyof I & string, RefKind>>;
  binding: ToolBinding<I>;
  /** Names of outputs later steps may reference as "@<stepId>.<name>". */
  outputNames?: readonly string[];
  /**
   * Input fields whose value must appear in the user's own words (this request or their recent
   * messages), such as the address an invite goes to. A value that does not came from project
   * data or other people's text (a reviewer's comment), so the step is left out (T-16).
   */
  userWords?: readonly string[];
  /**
   * Studio tools: the request that takes this action back (revoke the link it made, remove the
   * member it invited), from its answer; undefined when it cannot be taken back. Used by undo
   * and when a later step fails (T-13).
   */
  studioUndo?: (args: VerifyInput<I>) => StudioCall | undefined;
  outputs?: (args: VerifyInput<I>) => StepOutputs;
  /** Checks against the current project, run before approval and again just before execution. */
  preconditions?: (input: I, ctx: ToolContext) => Issue[];
  /** Plain-language effect for the plan preview, e.g. "Intro: 20.0 s -> 15.0 s". */
  describeEffect: (input: I, ctx: ToolContext) => string;
  /** Required for every tool that is not read-only. */
  verify?: (args: VerifyInput<I>) => VerificationResult;
  estimate?: (input: I, ctx: ToolContext) => { costUsd?: number; durationMs?: number };
  examples: Array<{ request: string; input: Record<string, unknown> }>;
}

/** Tools of every input shape, as stored in a registry. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyTool = ToolDefinition<any>;

export interface ToolRegistry {
  get(name: string): AnyTool | undefined;
  list(): readonly AnyTool[];
}

/** Identity helper that infers I from the input schema. */
export function defineTool<I>(tool: ToolDefinition<I>): ToolDefinition<I> {
  return tool;
}

/** Serialisable description of a tool, for prompts, docs and capability discovery. */
export function toManifest(tool: AnyTool): ToolManifest {
  return {
    name: tool.name,
    version: tool.version,
    owner: tool.owner,
    category: tool.category,
    summary: tool.summary,
    whenToUse: tool.whenToUse,
    ...(tool.whenNotToUse ? { whenNotToUse: tool.whenNotToUse } : {}),
    actionClass: tool.actionClass,
    execution: tool.binding.kind,
    inputJsonSchema: z.toJSONSchema(tool.input, { io: "input", unrepresentable: "any" }) as Record<
      string,
      unknown
    >,
    examples: tool.examples,
  };
}
