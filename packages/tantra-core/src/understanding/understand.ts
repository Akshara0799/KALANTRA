/**
 * Understanding step (Work Division 5.1, 5.3): one structured LLM call that
 * classifies the request and extracts every reference to project objects.
 * Choosing between candidates is NOT the model's job here; the deterministic
 * resolver does that, and asks the user when it cannot (ask, don't guess).
 */
import { z } from "zod";
import type { ModelMessage, TantraError } from "@kalantra/tantra-contracts";
import { callModel } from "../ports/call-model";
import type { ModelPort } from "../ports/model";
import { modelOutputSchema } from "../prompts/output-schema";
import { PROMPT_VERSION, UNDERSTAND_SYSTEM } from "../prompts/prompts";
import { IntentSchema } from "./intents";

export const ReferenceSchema = z.strictObject({
  text: z.string().describe("The user's exact words for this reference."),
  kind: z.enum(["clip", "track", "asset", "transaction"]),
  form: z.enum(["deictic", "pronoun", "named", "positional", "all"]),
  plural: z.boolean(),
  candidates: z.array(z.string()).describe("Every handle that could plausibly match."),
});
export type Reference = z.infer<typeof ReferenceSchema>;

export const UnderstandingSchema = z.strictObject({
  kind: z.enum(["edit", "question", "chat", "undo", "unsupported"]),
  intents: z.array(IntentSchema),
  references: z.array(ReferenceSchema),
  summary: z.string(),
});
export type Understanding = z.infer<typeof UnderstandingSchema>;

export const UNDERSTANDING_JSON_SCHEMA = modelOutputSchema(UnderstandingSchema);

export async function understand(
  model: ModelPort,
  input: {
    context: string;
    history: ModelMessage[];
    request: string;
    traceId?: string;
    signal?: AbortSignal;
  },
): Promise<{ ok: true; value: Understanding } | { ok: false; error: TantraError }> {
  const result = await callModel(
    model,
    {
      route: "understand",
      promptVersion: PROMPT_VERSION,
      system: UNDERSTAND_SYSTEM,
      context: input.context,
      messages: [...input.history, { role: "user", content: input.request }],
      outputSchema: { name: "understanding", jsonSchema: UNDERSTANDING_JSON_SCHEMA },
      ...(input.traceId ? { traceId: input.traceId } : {}),
    },
    input.signal ? { signal: input.signal } : {},
  );
  if (!result.ok) return result;
  const parsed = UnderstandingSchema.safeParse(result.object);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "MODEL_OUTPUT_INVALID",
        message: `Understanding did not match its schema: ${parsed.error.message}`,
        retryable: true,
      },
    };
  }
  return { ok: true, value: parsed.data };
}

// Matched against normalized text: lower case, without commas and end punctuation,
// so a transcription such as "Yes, please." matches like typed "yes please".
// Shared by typed and spoken input (ADR 0011; vocabulary merged from the VOICE branch).
const APPROVE =
  /^((can|could|would|will) you )?(please )?(yes|yep|yeah|y|ok|okay|sure|go( ahead)?|do it|approve[d]?|apply( it| that)?|confirm(ed)?|proceed|run it)( please| apply( it)?| go ahead)?$/;
const REJECT =
  /^(no|nope|n|cancel( it| that)?|stop|don'?t( apply( it)?)?|do not( apply( it)?)?|reject|never ?mind|abort|no thanks)$/;
const UNDO =
  /^((can|could|would|will) you )?(please )?(undo|revert|roll ?back)( (that|it|this|the last (change|edit)|what you (just )?did|your (last )?(change|edit)s?))?( for me)?( please)?$/;

const REDO =
  /^((can|could|would|will) you )?(please )?(redo|re-do|re-?apply)( (that|it|this|the last (change|edit)|what you (just )?undid))?( for me)?( please)?$/;

const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/[,.!?;:]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Deterministic shortcuts that skip the model: approving or rejecting a pending
 * plan, and a plain "undo that" or "redo that". Anything longer goes through understanding.
 */
export function preRoute(
  text: string,
  pendingApproval: boolean,
): "approve" | "reject" | "undo" | "redo" | undefined {
  const t = normalize(text);
  if (pendingApproval && APPROVE.test(t)) return "approve";
  if (pendingApproval && REJECT.test(t)) return "reject";
  if (UNDO.test(t)) return "undo";
  if (REDO.test(t)) return "redo";
  return undefined;
}
