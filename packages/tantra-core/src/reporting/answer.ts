import type { ModelMessage, TantraError } from "@kalantra/tantra-contracts";
import { dataBlock, jsonUntrusted } from "../context/untrusted";
import { callModel } from "../ports/call-model";
import type { ModelPort } from "../ports/model";
import { CHAT_SYSTEM, PROMPT_VERSION } from "../prompts/prompts";

/**
 * Text answers: general editing questions, questions about the project, and
 * answers built from read-tool results. Streams through onText for the UI.
 */
export async function answer(
  model: ModelPort,
  input: {
    context: string;
    history: ModelMessage[];
    request: string;
    /** Results of read tools, given as facts. */
    facts?: unknown;
    onText?: (delta: string) => void;
    traceId?: string;
    signal?: AbortSignal;
  },
): Promise<{ ok: true; text: string } | { ok: false; error: TantraError }> {
  const request =
    input.facts === undefined
      ? input.request
      : `${input.request}\n\nFacts from the project, read just now:\n${dataBlock("tool_results", jsonUntrusted(input.facts))}`;
  const result = await callModel(
    model,
    {
      route: "chat",
      promptVersion: PROMPT_VERSION,
      system: CHAT_SYSTEM,
      context: input.context,
      messages: [...input.history, { role: "user", content: request }],
      ...(input.traceId ? { traceId: input.traceId } : {}),
    },
    {
      ...(input.onText ? { onText: input.onText } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    },
  );
  return result.ok ? { ok: true, text: result.text.trim() } : result;
}
