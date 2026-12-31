/**
 * ModelPort over HTTP + Server-Sent Events to the model gateway
 * (contracts/model-gateway.ts). Works in the browser and in Node 22 (global fetch).
 */
import { ModelStreamEventSchema, type ModelRequest, type ModelStreamEvent } from "@kalantra/tantra-contracts";
import type { ModelPort } from "@kalantra/tantra-core";

export interface HttpModelClientOptions {
  baseUrl: string;
  fetch?: typeof fetch;
  /** Extra headers, e.g. the user's session; a function is called for every request. */
  headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);
}

type ErrorEvent = Extract<ModelStreamEvent, { type: "error" }>;

const error = (code: ErrorEvent["code"], message: string, retryable: boolean): ErrorEvent => ({
  type: "error",
  code,
  message,
  retryable,
});

/** Splits an SSE byte stream into `data:` payloads. */
async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replaceAll("\r\n", "\n");
      let boundary: number;
      while ((boundary = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const data = block
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /, ""))
          .join("\n");
        if (data) yield data;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export class HttpModelClient implements ModelPort {
  private readonly url: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: HttpModelClientOptions) {
    this.url = `${options.baseUrl.replace(/\/$/, "")}/v1/tantra/model`;
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  async *stream(request: ModelRequest, options?: { signal?: AbortSignal }): AsyncIterable<ModelStreamEvent> {
    let response: Response;
    try {
      const extra =
        typeof this.options.headers === "function" ? await this.options.headers() : this.options.headers;
      response = await this.fetchImpl(this.url, {
        method: "POST",
        headers: { "content-type": "application/json", ...extra },
        body: JSON.stringify(request),
        ...(options?.signal ? { signal: options.signal } : {}),
      });
    } catch {
      yield error("MODEL_ERROR", "Could not reach the Tantra gateway.", true);
      return;
    }
    if (!response.ok || !response.body) {
      yield response.status === 429
        ? error("RATE_LIMITED", "The gateway is rate limiting requests.", true)
        : error("MODEL_ERROR", `Gateway returned HTTP ${response.status}.`, response.status >= 500);
      return;
    }
    let terminal = false;
    for await (const data of sseData(response.body)) {
      // A frame that is not JSON is a contract error, not a retryable failure (audit REL-06).
      let json: unknown;
      try {
        json = JSON.parse(data);
      } catch {
        json = undefined;
      }
      const parsed = ModelStreamEventSchema.safeParse(json);
      if (!parsed.success) {
        yield error(
          "MODEL_OUTPUT_INVALID",
          "The gateway sent an event that does not match the contract.",
          false,
        );
        return;
      }
      yield parsed.data;
      if (parsed.data.type === "done" || parsed.data.type === "error") {
        terminal = true;
        return;
      }
    }
    if (!terminal) yield error("MODEL_ERROR", "The gateway closed the stream early.", true);
  }
}
