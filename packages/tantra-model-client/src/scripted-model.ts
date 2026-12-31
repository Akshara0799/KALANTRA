/**
 * ScriptedModel: a deterministic ModelPort for tests and replayed evals.
 * A responder function decides the reply for each request; every request is
 * recorded so tests can assert what Tantra sent (prompt version, context, schema).
 */
import type { ModelRequest, ModelStreamEvent } from "@kalantra/tantra-contracts";
import type { ModelPort } from "@kalantra/tantra-core";

export type ScriptedReply =
  | { object: unknown }
  | { text: string }
  | { error: Extract<ModelStreamEvent, { type: "error" }>["code"]; message?: string; retryable?: boolean };

export type Responder = (request: ModelRequest, index: number) => ScriptedReply | Promise<ScriptedReply>;

export class ScriptedModel implements ModelPort {
  readonly requests: ModelRequest[] = [];

  constructor(private readonly responder: Responder) {}

  /** Replies per route, in order; throws if a route runs out of replies. */
  static fromQueues(queues: Partial<Record<ModelRequest["route"], ScriptedReply[]>>): ScriptedModel {
    const positions = new Map<string, number>();
    return new ScriptedModel((request) => {
      const queue = queues[request.route] ?? [];
      const at = positions.get(request.route) ?? 0;
      positions.set(request.route, at + 1);
      const reply = queue[at];
      if (!reply)
        throw new Error(`ScriptedModel: no reply left for route "${request.route}" (call ${at + 1}).`);
      return reply;
    });
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    this.requests.push(structuredClone(request));
    const reply = await this.responder(request, this.requests.length - 1);
    if ("error" in reply) {
      yield {
        type: "error",
        code: reply.error,
        message: reply.message ?? reply.error,
        retryable: reply.retryable ?? false,
      };
      return;
    }
    if ("object" in reply) yield { type: "object", value: structuredClone(reply.object) };
    else yield { type: "text.delta", text: reply.text };
    yield {
      type: "done",
      provider: "scripted",
      model: "scripted",
      finishReason: "stop",
      usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 },
      latencyMs: 0,
    };
  }
}
