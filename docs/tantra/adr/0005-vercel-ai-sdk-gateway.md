# ADR 0005: Vercel AI SDK in the gateway; Claude, Gemini and OpenAI as first-class providers

- Status: Accepted (2026-12-12)

## Context

The team wants to stay provider-agnostic with Claude as the default. Provider fallback is a listed requirement (KAL-ADD-1288).

## Decision

The gateway uses the Vercel AI SDK (`ai` + `@ai-sdk/anthropic`; other providers by config). The client sends a route name (`understand`, `plan`, `report`, `chat`), never a model. Default model for all routes: `claude-opus-5-5`, with effort per route (understand `low`, plan `high`, report `low`). The AI SDK is used for model calls only, not for its agent loop (ADR 0004).

Claude specifics applied through the AI SDK:

- structured output with Zod schemas for understand and plan;
- tool choice stays `auto` (forcing a tool returns 400 on Opus 5.5);
- thinking cannot be disabled on Opus 5.5, so effort is the control, passed through Anthropic `providerOptions`;
- prompt caching: frozen instructions and tool list first, volatile snapshot last;
- refusals: the gateway checks the finish reason and retries on the next model in its fallback list. (As built: Claude requests carry Anthropic's server-side `fallbacks: "default"`; a refusal is reported as `MODEL_REFUSAL` and not retried elsewhere. Since 24 Dec the gateway also moves to the route's fallback models on outages, never on refusals; audit SEC-02.)

A half-day spike at the start of Phase 2 confirms each of these is exposed by the current `@ai-sdk/anthropic`. Anything missing is handled in the gateway.

## Consequences

- Switching or adding providers needs no client change.
- One model at different effort keeps one prompt cache; a cheaper router model (`claude-haiku-5-5`) is added only if latency evals show the need (team's cost decision).

## Capability check results (2026-12-14)

Checked statically against the installed packages and their bundled docs (`ai` 7.1.5, `@ai-sdk/anthropic` 4.0.120). No API key was available yet, so nothing was called live; gateway tests use `MockLanguageModelV4` from `ai/test`.

| Need               | Result                                                                                                                                                                                                                             |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Structured output  | `generateText` / `streamText` with `output: Output.object({ schema })`; `jsonSchema()` wraps the JSON Schema the client sends. On `claude-opus-5-5` the default `structuredOutputMode: "auto"` uses native `output_config.format`. |
| Effort per route   | `providerOptions.anthropic.effort` (`low` … `max`). Opus 5.5 API default is `medium`, so the gateway always sets it.                                                                                                               |
| Thinking           | Always adaptive on Opus 5.5; cannot be disabled. Thinking counts toward `maxOutputTokens`, so limits leave room for it.                                                                                                            |
| Prompt caching     | `providerOptions.anthropic.cacheControl: { type: "ephemeral" }` on the first system message; cache tokens in `usage.inputTokenDetails.cacheReadTokens` / `cacheWriteTokens`.                                                       |
| Refusals           | Finish reason `content-filter`; `providerOptions.anthropic.fallbacks: "default"` retries server-side on a recommended fallback model.                                                                                              |
| Errors             | `APICallError`, `RetryError`, `NoOutputGeneratedError` exported from `ai`.                                                                                                                                                         |
| Forced tool choice | Downgraded to `auto` on Opus 5.5, as expected.                                                                                                                                                                                     |

**Finding that changed the design:** native structured outputs return `{}` for open objects (maps with arbitrary keys), and Opus 5.5 rejects the forced JSON-tool fallback. A plan step's tool input is exactly such a map. The planner's output schema is therefore fully closed, and each step's tool input is a JSON **string** (`inputJson`) that Tantra parses and validates with the tool's own Zod schema. The same rule applies to every schema sent to the gateway: no open objects.

**Second finding (found by the gateway tests):** AI SDK 7 rejects system messages inside `messages` ("Use the instructions option instead"), although the Anthropic provider docs still show that pattern. The gateway passes `instructions` as an array of two system messages: the stable instructions with the cache breakpoint, then the volatile project context.

## Gemini support (2026-12-15)

The gateway also serves routes with Google Gemini (`@ai-sdk/google` 4.0.139), chosen by `TANTRA_PROVIDER=google` (key `GOOGLE_GENERATIVE_AI_API_KEY`; default model `gemini-3.5-flash`; per-route `TANTRA_MODEL_<ROUTE>`).

- Effort now uses the AI SDK's provider-neutral `reasoning` setting instead of `providerOptions.anthropic.effort`. The SDK maps it to Claude's `output_config.effort` or Gemini's `thinkingConfig.thinkingLevel` (a token budget on Gemini 2.5), rounding to the nearest level each model supports.
- Claude-only options (cache breakpoint, `fallbacks: "default"`) are sent to Claude only. Gemini caches repeated prefixes automatically; the prompt order already suits that.
- Model output schemas are generated in the most portable form (`tantra-core/src/prompts/output-schema.ts`): closed objects, no `$schema`, single enums instead of unions.
- `apps/tantra-gateway/src/provider-wire.test.ts` checks the exact HTTP requests both real adapters produce for Tantra's schemas, and parses canned responses in each API's format. It does not prove Gemini's live acceptance of the schemas or its plan quality; the first live eval run does.
- Gemini prices were added on 15 Dec (`config.ts`).

## OpenAI support and provider profiles (2026-12-17)

The provider is not chosen yet, so all three are supported to the same standard, not as fallbacks of each other. `TANTRA_PROVIDER=openai` (key `OPENAI_API_KEY`, `@ai-sdk/openai` 4.0.136) joins `anthropic` and `google`.

- **One profile per provider** (`PROVIDER_PROFILES` in `config.ts`): default model, key variable and effort per route. Defaults are the most cost-effective models: `claude-opus-5-5` (planner effort "high", unmeasured), `gemini-3.5-flash-lite` (was `gemini-3.5-flash`, which took 10 to 80 s a call and allows 20 free requests a day) and `gpt-6-luna`. Planner effort is "medium" on Gemini and OpenAI: on the Gemini suite it passed as many scenarios as "high" in about half the time.
- **Why gpt-6-luna**: OpenAI's cost-efficiency model at $0.10 in, $0.01 cached, $0.50 out per million tokens (about a third of Gemini 3.5 Flash Lite), with structured outputs, effort `none` to `max` and a 1M context. If planning quality is not enough, raise only the planner: `TANTRA_MODEL_PLAN=gpt-6.1-terra` ($1 / $5) or `gpt-6.2-sol` ($2 / $10). Prices checked on developers.openai.com on 17 Dec.
- **Provider options** live in one function, `providerOptionsFor` in `gateway.ts`:
  - Claude: server-side refusal fallbacks.
  - OpenAI: the Responses API; `store: false` (Tantra sends the whole conversation, so nothing needs to be kept server-side); strict JSON schemas (Tantra's schemas are closed and fully required, checked); a cache key per route; low verbosity for chat and report replies.
  - Gemini: thoughts not returned.
- **Prompt caching, per provider**: Claude takes an explicit breakpoint on the system prompt. OpenAI uses explicit mode with a breakpoint on the system prompt only: in its default implicit mode every request would also be written to the cache (billed at 1.25x input) up to the latest message, including the project context, which is never reused. Gemini caches repeated prefixes itself, with no write charge.
- **Flex tier**: `TANTRA_SERVICE_TIER=flex` asks OpenAI and Gemini for their cheaper, slower tier (OpenAI: half price), meant for eval runs. Cost reports apply OpenAI's 50%; Gemini's flex discount is not confirmed, so its reports stay at the standard price. Anthropic has no flex tier.
- **Refusals**: a refusal during structured output fails parsing (the reply is not JSON). The gateway now reports it as `MODEL_REFUSAL`, not invalid output, so the client does not pay to retry it. Found by the OpenAI wire test; it applies to every provider.
- `provider-wire.test.ts` checks the exact OpenAI requests (Responses API, effort, schema, cache breakpoint, flex) and parses canned Responses-API replies, including streaming and a refusal. Live acceptance and plan quality are checked by the first live eval run.
