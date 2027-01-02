import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// The name of a test file says its level, and sets its project and so its
// environment (docs/testing.md): `.test.ts`, `.test.tsx`, `.int.test.ts` or
// `.journey.test.ts(x)`. A `.tsx` file runs in jsdom, and a `.ts` file in Node.
const ROOTS = "{server,client/src,scripts,shared,electron,plugin-sdk/src}";

const INTEGRATION = `${ROOTS}/**/*.{int,journey}.test.ts`;

// The libraries that take the most time to load in the `dom` project, each with
// the libraries that must be the same copy as its own (docs/development.md).
// Two stay out: `vitest-axe` finds axe-core from the place of its own file, and
// three tests mock `@dnd-kit/core`, a CommonJS library, by its named exports. The
// code under test reads a bundled CommonJS library from its default export.
const BUNDLED = [
  "react-aria-components",
  "lucide-react",
  "zod",
  "@tanstack/react-query",
  "@testing-library/dom",
  "@testing-library/jest-dom/vitest",
  "@testing-library/react",
  "@testing-library/user-event",
  "@codemirror/commands",
  "@codemirror/lang-markdown",
  "@codemirror/lang-yaml",
  "@codemirror/language",
  "@codemirror/lint",
  "@codemirror/state",
  "@codemirror/view",
  "@lezer/highlight",
];

export default defineConfig({
  plugins: [react()],
  // The default list leaves out `.cts`, which is the preload script of the desktop
  // app (`electron/src/preload.cts`).
  oxc: { include: /\.([cm]?ts|[jt]sx)$/ },
  test: {
    globals: true,
    restoreMocks: true,
    // These run in each project, before the setup file that `dom` adds.
    setupFiles: [
      "./server/test/setup-home.ts",
      "./client/src/test/console-guard.ts",
      "./client/src/test/network-guard.ts",
    ],
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          environment: "node",
          include: [`${ROOTS}/**/*.test.ts`],
          exclude: [...configDefaults.exclude, INTEGRATION],
        },
      },
      {
        extends: true,
        test: {
          name: "dom",
          environment: "jsdom",
          include: ["client/src/**/*.test.tsx"],
          setupFiles: ["./client/src/test/setup.ts"],
          // Load these libraries from one bundle, made once for a run, and not
          // file by file in each test file (docs/development.md).
          deps: { optimizer: { client: { enabled: true, include: BUNDLED } } },
        },
      },
      {
        extends: true,
        test: {
          name: "int",
          environment: "node",
          // Longer than one wait of `server/test/waits.ts`, whose message says what
          // the code did do. `npm run test:limit` is what keeps these tests fast.
          testTimeout: 30_000,
          // On macOS a hook that opens a file watch waits while the watch process closes those
          // of earlier tests, for seconds when the file event service is busy (#2388).
          hookTimeout: 60_000,
          include: [INTEGRATION],
        },
      },
    ],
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
        "e2e/**",
        // The /test router is mounted in every build, and each of its handlers
        // answers 404 unless ROUBO_E2E is "1". That gate is production
        // behaviour and server/routes/test.int.test.ts tests it for each route.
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
