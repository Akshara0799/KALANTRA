import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "packages/*/src/**/*.test.{ts,tsx}",
      "apps/*/src/**/*.test.{ts,tsx}",
      // The backend (Person 2), in the pnpm workspace since 24 Dec.
      "backend-ts/src/**/*.test.ts",
    ],
    environment: "node",
    // `pnpm test:coverage` (run in CI). Thresholds sit about 5 points under the
    // measured level (87 / 77 / 89 / 90 on 18 Dec) so a large drop fails but
    // normal code movement does not; raise them as tests are added.
    coverage: {
      provider: "v8",
      include: ["packages/*/src/**/*.{ts,tsx}", "apps/tantra-gateway/src/**/*.ts"],
      exclude: [
        "**/*.test.{ts,tsx}",
        "**/index.ts",
        "packages/tantra-evals/src/**/*-cli.ts",
        "packages/tantra-evals/src/cli.ts",
        "packages/tantra-contracts/scripts/**",
      ],
      thresholds: { statements: 82, branches: 72, functions: 84, lines: 85 },
      reporter: ["text-summary", "json-summary"],
      reportsDirectory: "coverage",
    },
  },
});
