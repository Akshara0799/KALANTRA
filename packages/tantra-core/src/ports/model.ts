import type { ModelRequest, ModelStreamEvent } from "@kalantra/tantra-contracts";

/**
 * ModelPort: LLM access. The client adapter streams from the model gateway
 * (contracts/model-gateway.ts); tests use a scripted adapter that replays
 * recorded responses. Exactly one terminal event (`done` or `error`) ends a stream.
 */
export interface ModelPort {
  stream(request: ModelRequest, options?: { signal?: AbortSignal }): AsyncIterable<ModelStreamEvent>;
}
