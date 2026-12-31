import { describe, expect, it } from "vitest";
import { costUsd, providerRetriesFromEnv, serviceTierFromEnv, routesFromEnv } from "./config";

describe("costUsd", () => {
  it("prices Gemini Flash Lite with cached input at the cache-read rate", () => {
    const usage = {
      inputTokens: 1_000_000,
      outputTokens: 100_000,
      cacheReadTokens: 200_000,
      cacheWriteTokens: 0,
    };
    // 800k uncached x $0.30 + 200k cached x $0.03 + 100k out x $2.50, per million.
    expect(costUsd("gemini-3.5-flash-lite", usage)).toBeCloseTo(0.24 + 0.006 + 0.25, 9);
  });

  it("prices gpt-6-luna, with cache writes, and applies a tier factor", () => {
    const usage = {
      inputTokens: 1_000_000,
      outputTokens: 100_000,
      cacheReadTokens: 500_000,
      cacheWriteTokens: 100_000,
    };
    // 400k x $0.10 + 500k x $0.01 + 100k x $0.125 + 100k out x $0.50, per million.
    const standard = 0.04 + 0.005 + 0.0125 + 0.05;
    expect(costUsd("gpt-6-luna", usage)).toBeCloseTo(standard, 9);
    expect(costUsd("gpt-6-luna", usage, 0.5)).toBeCloseTo(standard / 2, 9);
  });

  it("reports no cost for a model without a price", () => {
    const usage = { inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 };
    expect(costUsd("unknown-model", usage)).toBeUndefined();
  });
});

describe("providerRetriesFromEnv", () => {
  it("defaults to 2 and accepts 0 to 5", () => {
    expect(providerRetriesFromEnv({})).toBe(2);
    expect(providerRetriesFromEnv({ TANTRA_PROVIDER_RETRIES: "0" })).toBe(0);
    expect(() => providerRetriesFromEnv({ TANTRA_PROVIDER_RETRIES: "lots" })).toThrow(/0 to 5/);
  });
});

describe("serviceTierFromEnv", () => {
  it("defaults to standard, accepts flex, rejects others", () => {
    expect(serviceTierFromEnv({})).toBe("standard");
    expect(serviceTierFromEnv({ TANTRA_SERVICE_TIER: "Flex" })).toBe("flex");
    expect(() => serviceTierFromEnv({ TANTRA_SERVICE_TIER: "priority" })).toThrow(/standard, flex/);
  });
});

describe("routesFromEnv: a provider per route (audit CFG-01)", () => {
  it("puts one route on another provider with that provider's model and effort", () => {
    const routes = routesFromEnv({
      TANTRA_PROVIDER: "google",
      TANTRA_MODEL: "gemini-3.1-flash-lite",
      TANTRA_PROVIDER_PLAN: "anthropic",
    });
    expect(routes.understand).toMatchObject({ provider: "google", model: "gemini-3.1-flash-lite" });
    expect(routes.plan).toMatchObject({ provider: "anthropic", model: "claude-opus-5-5", effort: "high" });
  });

  it("takes a per-route model on that route, and rejects an unknown provider", () => {
    const routes = routesFromEnv({
      TANTRA_PROVIDER: "openai",
      TANTRA_PROVIDER_UNDERSTAND: "anthropic",
      TANTRA_MODEL_UNDERSTAND: "claude-haiku-5-5",
    });
    expect(routes.understand).toMatchObject({ provider: "anthropic", model: "claude-haiku-5-5" });
    expect(routes.chat.provider).toBe("openai");
    expect(() => routesFromEnv({ TANTRA_PROVIDER_CHAT: "mistral" })).toThrow(
      /TANTRA_PROVIDER_CHAT must be one of/,
    );
  });

  it("is unchanged without per-route providers", () => {
    const routes = routesFromEnv({ TANTRA_PROVIDER: "google" });
    expect(new Set(Object.values(routes).map((r) => r.provider))).toEqual(new Set(["google"]));
  });
});
