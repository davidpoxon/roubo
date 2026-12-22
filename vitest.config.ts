import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    restoreMocks: true,
    // Bounded retry for the suite-wide Vitest-at-scale mock-isolation flake
    // tracked in #305. Under a full run the forks pool occasionally lets one
    // file's module mock bleed into another that mocks the same module
    // differently, so a (random) route test reads a foreign value and asserts
    // the wrong HTTP status. We removed the leak sources we could pin down
    // (version-check.test.ts global-fetch stub, fake-timer teardown gaps), but
    // a residual flake remains inside Vitest's own per-file isolation that no
    // available config or pool option (forks/threads) eliminates. This bounded
    // retry re-runs only the failed test (re-establishing its mocks) to keep CI
    // green while #305 stays open for a root-cause fix upstream. It is a
    // stabilizer, not a fix: it also masks other genuinely intermittent tests.
    retry: 1,
    include: [
      "server/**/*.test.ts",
      "client/src/**/*.test.{ts,tsx}",
      "bin/**/*.test.ts",
      "scripts/**/*.test.ts",
      "shared/**/*.test.ts",
      "electron/**/*.test.ts",
      "plugin-sdk/src/**/*.test.ts",
    ],
    environmentMatchGlobs: [["client/src/**", "jsdom"]],
    setupFiles: ["./server/test/setup-home.ts", "./client/src/test/setup.ts"],
    coverage: {
      provider: "v8",
      include: [
        "client/src/**/*.{ts,tsx}",
        "server/**/*.{ts,tsx}",
        "shared/**/*.ts",
        "electron/src/**/*.ts",
        "plugin-sdk/src/**/*.ts",
      ],
      exclude: [
        "**/*.test.{ts,tsx}",
        "**/test/**",
        "server/dist/**",
        "**/node_modules/**",
        "electron/src/main.ts",
        "e2e/**",
        // The /test router is mounted in every build, and each of its handlers
        // answers 404 unless ROUBO_E2E is "1". That gate is production
        // behaviour and server/routes/test.test.ts tests it for each route.
        // What a handler does in an e2e run is test support, so no test has it
        // as its subject, and the module stays out of the coverage figures.
        // The same holds for the check that the reset handler makes of the
        // state directory before it wipes it.
        "server/routes/test.ts",
        "server/lib/e2e-state-dir.ts",
        // The same holds for the screen fixture bench: with ROUBO_E2E=1 the
        // server registers the project `demo` and these modules answer for it.
        // Their tests show that nothing registers and each route passes the
        // request on without it.
        "server/routes/screen-fixtures.ts",
        "server/services/delivery-v3/screen-fixtures.ts",
      ],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 80,
        statements: 80,
      },
    },
  },
});
