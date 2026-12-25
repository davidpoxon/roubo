import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import vitest from "@vitest/eslint-plugin";
import playwright from "eslint-plugin-playwright";
import testingLibrary from "eslint-plugin-testing-library";
import prettier from "eslint-config-prettier";
import globals from "globals";
import testCase from "./scripts/lib/test-case-rule.mjs";
import testQuery from "./scripts/lib/test-query-rule.mjs";
import testReach from "./scripts/lib/test-reach-rules.mjs";
import testWait from "./scripts/lib/test-wait-rule.mjs";

// A call that counts as an assertion in a test file (#1845): `expect`,
// `assert`, a method of `assert`, a method of `expect` that asserts (such as
// `expect.poll` and `expect.soft`, and not a matcher such as `expect.any`), a
// helper named `expect...` or `assert...`, and the observer of a journey
// (`observe...`). In the name of a helper, no lower-case letter follows the
// prefix: `expectRow` and `observe001` assert, and `expectedRows` does not.
const ASSERTION =
  ":matches(CallExpression[callee.name=/^(expect|assert|observe)([A-Z0-9]\\w*)?$/], CallExpression[callee.object.name='assert'], CallExpression[callee.object.name='expect'][callee.property.name=/^(soft|poll|element|unreachable|assert|fail)$/])";

// The plugin rules on conditional assertions see only `expect`, and only in
// the body of a test. These selectors also see a helper function, and a call
// of a helper that asserts.
const conditionalAssertion = [
  ...[
    `IfStatement > .consequent ${ASSERTION}`,
    `IfStatement > .alternate ${ASSERTION}`,
    `CatchClause ${ASSERTION}`,
    `SwitchCase ${ASSERTION}`,
    `ConditionalExpression > .consequent ${ASSERTION}`,
    `ConditionalExpression > .alternate ${ASSERTION}`,
    `ConditionalExpression > ${ASSERTION}:not(.test)`,
    `LogicalExpression > .right ${ASSERTION}`,
    `LogicalExpression > ${ASSERTION}.right`,
    `CallExpression[callee.property.name='catch'] > :function ${ASSERTION}`,
  ].map((selector) => ({
    selector,
    message:
      "This assertion is under a condition, so it runs only on some runs. Work out what you expect and assert on every run (docs/development.md, Testing).",
  })),
];

// The plugin rules for a test with no assertion take each call of a method of
// `expect` for one. A matcher such as `expect.any(String)` or
// `expect.not.objectContaining({})` asserts nothing, so it is not a statement
// of its own in a test file.
const matcherAsStatement = [
  {
    selector:
      "ExpressionStatement > CallExpression[callee.object.name='expect']:not([callee.property.name=/^(soft|poll|element|unreachable|assert|fail|assertions|hasAssertions|extend|addSnapshotSerializer|addEqualityTesters|setState|configure)$/])",
    message:
      "This call of a method of `expect` is a statement of its own and asserts nothing. Pass the matcher to an assertion (docs/development.md, Testing).",
  },
  {
    selector:
      "ExpressionStatement > CallExpression[callee.object.object.name='expect'][callee.object.property.name='not']",
    message:
      "This call of a method of `expect` is a statement of its own and asserts nothing. Pass the matcher to an assertion (docs/development.md, Testing).",
  },
];

// A Vitest file tests production code (#1935, docs/testing.md), so it imports
// no script that only CI or a maintainer runs, no build configuration and
// nothing of the browser suite. The two scripts that it may import do not
// decide what a user gets: with them, the contract tests of `shared/` render
// the production schemas and compare them with the published ones.
const SUPPORT_CODE =
  "(^|/)scripts/(?!(generate-schema|contract-compatibility)\\.js$)|(^|/)e2e/|\\.config(\\.[jt]s)?$";
const supportCodeMessage =
  "A test is about production code. Check a script, a configuration or the browser suite with a guard, or not at all (docs/testing.md).";

// `no-restricted-imports` sees the import statements only. These see `import()`
// and the methods of `vi` that take a module, such as `vi.mock`. A selector takes
// no slash in a regular expression, so it takes the code of the slash.
const supportCodeSelector = `[value=/${SUPPORT_CODE.replaceAll("/", "\\x2F")}/]`;
const supportCodeImport = [
  `ImportExpression > Literal${supportCodeSelector}`,
  `CallExpression[callee.object.name='vi'][callee.property.name=/^(do)?([uU]nm|[mM])ock$|^import(Actual|Mock)$/] > Literal${supportCodeSelector}`,
].map((selector) => ({ selector, message: supportCodeMessage }));

// A retry hides the defect that a flaky test shows (docs/testing.md). The options
// of a test, a hook or a group are an object beside its function, and `configure`
// and `setConfig` take the options of a file.
const RETRY_KEY = ":matches([key.name=/^retr(y|ies)$/], [key.value=/^retr(y|ies)$/])";
const testRetry = [
  "CallExpression:has(> :function)",
  "CallExpression[callee.property.name=/^(configure|setConfig)$/]",
].map((call) => ({
  selector: `${call} > ObjectExpression > Property${RETRY_KEY}`,
  message:
    "A retry hides the defect that a flaky test shows. File an issue and correct the cause (docs/testing.md).",
}));

// One shared fake stands in for each of these at the edge of the server (#1976). A
// test that makes its own can differ from the module, and nobody corrects both. The
// key is the end of the module path, as a regular expression with no slash.
const SHARED_FAKES = {
  "credential-store(\\.js)?$": "`keychain` of server/test/live-keychain.ts",
  "git-helpers(\\.js)?$": "server/test/git-identity.ts",
  "marketplace-integrity(\\.js)?$": "server/test/live-catalogs.ts",
  "^(undici|node:dns.promises|dns.promises)$": "server/test/fake-network.ts",
  "^node-pty$": "`spawnMock` of server/test/fake-pty.ts",
  "(^\\.|lib).api(\\.[jt]s)?$": "`server` of client/src/test/fake-server.ts",
};
const ownMock = "CallExpression[callee.object.name='vi'][callee.property.name=/^(do)?[mM]ock$/]";
const sharedFake = Object.entries(SHARED_FAKES).map(([module, fake]) => ({
  selector: `${ownMock} > :matches(Literal:first-child[value=/${module}/], ImportExpression:first-child[source.value=/${module}/])`,
  message: `This module has a shared fake: use ${fake} (docs/testing.md).`,
}));

// A test that replaces a method of the console hides each line that it does not know
// of (#1855). `expectConsole` names the line, and each other line fails the test.
const replacedConsole = [
  "CallExpression[callee.property.name='spyOn'][arguments.0.name='console']",
  "CallExpression[callee.property.name='spyOn'][arguments.0.property.name='console']",
  "CallExpression[callee.property.name='stubGlobal'][arguments.0.value='console']",
  "AssignmentExpression[left.object.name='console']",
  "AssignmentExpression[left.object.property.name='console']",
  "AssignmentExpression[left.property.name='console']",
  "CallExpression[callee.object.name='Object'][arguments.0.name='console']",
].map((selector) => ({
  selector,
  message:
    "Do not replace the console. Name the line with `expectConsole` or `allowConsole` of shared/test/console.ts (docs/development.md, Testing).",
}));

// One rule holds every restricted syntax of a file, and a later block
// replaces the list of an earlier one. So a block that restricts the syntax
// of a folder with Vitest files adds `vitestFileSyntax` for those files.
const testFileSyntax = [...conditionalAssertion, ...matcherAsStatement, ...testRetry];
const measuredFileSyntax = [...testFileSyntax, ...supportCodeImport, ...replacedConsole];
const vitestFileSyntax = [...measuredFileSyntax, ...sharedFake];

// SB-NFR-009 (SB-TC-083): no file of the delivery feature folders sets inner
// HTML.
const innerHtml = [
  {
    selector:
      ":matches(JSXIdentifier[name='dangerouslySetInnerHTML'], Identifier[name='dangerouslySetInnerHTML'], Literal[value='dangerouslySetInnerHTML'])",
    message: "The delivery feature renders session text as React text nodes only (SB-NFR-009).",
  },
  {
    selector:
      ":matches(AssignmentExpression[left.property.name=/^(inner|outer)HTML$/], AssignmentExpression[left.property.value=/^(inner|outer)HTML$/])",
    message: "The delivery feature renders session text as React text nodes only (SB-NFR-009).",
  },
];

export default tseslint.config(
  { ignores: ["**/dist", "**/node_modules", "**/coverage", ".stryker"] },

  // Base TypeScript config for all .ts files
  {
    files: ["**/*.ts", "**/*.tsx"],
    extends: [js.configs.recommended, ...tseslint.configs.strict],
    linterOptions: {
      noInlineConfig: true,
    },
    rules: {
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_" }],
    },
  },

  // Server: Node.js environment
  {
    files: ["server/**/*.ts"],
    languageOptions: {
      globals: globals.node,
    },
    rules: {
      "no-console": "off",
    },
  },

  // Electron main + preload: Node.js environment
  {
    files: ["electron/**/*.ts"],
    languageOptions: {
      globals: globals.node,
    },
  },

  // JS/MJS/CJS scripts: Node.js environment
  {
    files: ["**/*.js", "**/*.mjs", "**/*.cjs"],
    extends: [js.configs.recommended],
    languageOptions: {
      globals: globals.node,
    },
    rules: {
      "no-console": "off",
    },
  },

  // Test files: relax rules for mocks/stubs
  {
    files: ["**/*.test.ts", "**/*.test.tsx", "**/test/**/*.ts"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
    },
  },

  // Vitest files (#1845): a test must be able to fail. Each test has an
  // assertion, no assertion is conditional, and no test is focused.
  {
    files: ["**/*.test.ts", "**/*.test.tsx"],
    plugins: { vitest, "test-case": testCase },
    rules: {
      // A helper that asserts is named `expect...` or `assert...`. The plugin rule
      // also sees a test whose function has a name, and the local one takes only a
      // real assertion (#1906).
      "test-case/asserts": "error",
      "vitest/expect-expect": [
        "error",
        { assertFunctionNames: ["expect", "assert", "expect*", "assert*"] },
      ],
      "vitest/no-conditional-expect": "error",
      "no-restricted-syntax": ["error", ...vitestFileSyntax],
      "vitest/no-focused-tests": "error",
      "vitest/no-identical-title": "error",
      "vitest/no-standalone-expect": [
        "error",
        {
          additionalTestBlockFunctions: [
            "beforeAll",
            "beforeEach",
            "aroundAll",
            "aroundEach",
            "afterEach",
            "afterAll",
          ],
        },
      ],
    },
  },

  // The time to start a terminal is measured on a real process, so this file has a
  // `spawn` that goes on to the real one (AP-TC-047).
  {
    files: ["server/services/terminal-agent-launch-tc-047.perf.int.test.ts"],
    rules: { "no-restricted-syntax": ["error", ...measuredFileSyntax] },
  },

  // A helper of the tests replaces no method of the console either (#1855). There are
  // two exceptions: the guard itself, and `captureOutput`, which passes each call on
  // to the guard.
  {
    files: ["**/test/**/*.{ts,tsx}"],
    ignores: ["**/*.test.{ts,tsx}", "client/src/test/console-guard.ts", "server/test/output.ts"],
    rules: { "no-restricted-syntax": ["error", ...replacedConsole] },
  },

  // A test checks more than a class name, and one that is disabled names an issue, at
  // every level (#1935).
  {
    files: ["**/*.test.ts", "**/*.test.tsx", "e2e/**/*.spec.ts"],
    plugins: { "test-case": testCase },
    rules: { "test-case/not-class-alone": "error", "test-case/not-disabled": "error" },
  },

  // The import statements of a Vitest file. `vitestFileSyntax` has the rest.
  {
    files: ["**/*.test.ts", "**/*.test.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [{ regex: SUPPORT_CODE, message: supportCodeMessage }] },
      ],
    },
  },

  // The folders of the scripts, of the shared test helpers and of the browser
  // suite hold no Vitest file, because its subject would be one of them. A script
  // that npm runs at each install is of another kind: the build of the app
  // installs too, so what that script does to a package is in the app of a user.
  {
    files: [
      "**/scripts/**/*.test.{ts,tsx}",
      "e2e/**/*.test.{ts,tsx}",
      "**/test/**/*.test.{ts,tsx}",
    ],
    ignores: ["scripts/postinstall/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "Program",
          message:
            "The subject of a test is production code, and not a script, a test helper or the browser suite (docs/testing.md).",
        },
      ],
    },
  },

  // What a Vitest file may reach (#1935): each test writes to a temp folder, and a
  // unit or a DOM test starts no process, runs no git, watches no file and opens
  // no socket. The eight `*-live.test.tsx` files start a server. They are older
  // than the names of the levels, and no new file gets that name.
  {
    files: ["**/*.test.{ts,tsx}", "**/test/**/*.{ts,tsx}"],
    ignores: ["e2e/**"],
    plugins: { "test-reach": testReach },
    rules: { "test-reach/writes": "error" },
  },
  {
    files: ["**/*.test.{ts,tsx}"],
    ignores: ["e2e/**", "**/*.{int,journey}.test.{ts,tsx}", "**/*-live.test.tsx"],
    rules: { "test-reach/level": "error" },
  },

  // A test waits on a condition or on a fake clock, and does not sleep (#1935).
  // The same holds for a helper of a test. The exception is the `waits.ts` of a
  // package, which has its shared waits. An assertion that nothing happened has
  // no condition to wait on, and its helper there takes the length of the wait
  // from the timings of the code under test.
  {
    files: ["**/*.test.{ts,tsx}", "**/test/**/*.{ts,tsx}", "e2e/**/*.ts"],
    ignores: ["**/test/waits.ts"],
    plugins: { "test-wait": testWait },
    rules: { "test-wait/no-fixed-sleep": "error" },
  },

  // Client tests act and wait as a user does (#1935). `userEvent` sends each event
  // of a real click or key, and refuses a control that a user cannot reach.
  // `fireEvent` stays for what it has no equal for, such as a wheel.
  {
    files: ["client/src/**/*.test.{ts,tsx}", "client/src/test/**/*.{ts,tsx}"],
    plugins: { "test-query": testQuery, "testing-library": testingLibrary },
    rules: {
      "test-query/no-container-in-helper": "error",
      "test-query/role-before-test-id": "error",
      "testing-library/await-async-events": "error",
      "testing-library/await-async-queries": "error",
      "testing-library/await-async-utils": "error",
      "testing-library/no-await-sync-events": "error",
      "testing-library/no-await-sync-queries": "error",
      "testing-library/no-container": "error",
      "testing-library/no-debugging-utils": "error",
      "testing-library/no-promise-in-fire-event": "error",
      "testing-library/no-wait-for-side-effects": "error",
      "testing-library/no-wait-for-snapshot": "error",
      "testing-library/prefer-user-event": "error",
    },
  },
  // A performance test measures the work of the app for one event. `userEvent`
  // adds its own events and pauses to that time.
  {
    files: ["client/src/**/*.perf.test.tsx"],
    rules: { "testing-library/prefer-user-event": "off" },
  },

  // Playwright specs (#1845): the same three rules.
  {
    files: ["e2e/**/*.spec.ts"],
    plugins: { playwright },
    rules: {
      // A journey reports each observation through `observe...` (the step
      // runner of FR-020), which asserts. No lower-case letter follows the
      // prefix, so a function named `expectedRows` is not an assertion.
      "playwright/expect-expect": [
        "error",
        {
          assertFunctionPatterns: ["^expect(?![a-z])", "^assert(?![a-z])", "^observe(?![a-z])"],
        },
      ],
      "playwright/no-conditional-expect": "error",
      "no-restricted-syntax": ["error", ...testFileSyntax],
      "playwright/no-focused-test": "error",
    },
  },

  // The browser suite (#1935): a spec waits on a condition, and each call that
  // returns a promise is awaited. An action can have a handler of its rejection
  // instead, but an assertion or a wait of Playwright cannot. A missing `await`
  // lets an assertion fail after the test has passed. `void` is not a way out.
  // The rule on promises reads types, so each file needs a `tsconfig.json`.
  // The build configuration of a stub plugin is in none.
  {
    files: ["e2e/**/*.ts"],
    ignores: ["e2e/fixtures/*/tsup.config.ts"],
    plugins: { playwright },
    languageOptions: {
      parserOptions: {
        project: ["./e2e/tsconfig.json", "./e2e/fixtures/*/tsconfig.json"],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "playwright/no-wait-for-timeout": "error",
      "playwright/no-networkidle": "error",
      "playwright/missing-playwright-await": "error",
      "@typescript-eslint/no-floating-promises": ["error", { ignoreVoid: false }],
    },
  },

  // Client: React + browser environment
  {
    files: ["client/src/**/*.tsx", "client/src/**/*.ts"],
    languageOptions: {
      globals: globals.browser,
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
    },
  },

  // SB-NFR-009 (SB-TC-083): session text reaches the Delivery tab only as React
  // text nodes, so no file of the delivery feature folders sets inner HTML.
  {
    files: [
      "client/src/components/delivery/**/*.{ts,tsx}",
      "client/src/components/delivery-v3/**/*.{ts,tsx}",
    ],
    rules: {
      "no-restricted-syntax": ["error", ...innerHtml],
    },
  },
  {
    files: [
      "client/src/components/delivery/**/*.test.{ts,tsx}",
      "client/src/components/delivery-v3/**/*.test.{ts,tsx}",
    ],
    rules: {
      "no-restricted-syntax": ["error", ...innerHtml, ...vitestFileSyntax],
    },
  },

  // SATCA-FR-012 (SATCA-TC-032): the lifecycle resolver is pure. It imports
  // nothing, so it can reach no filesystem, and it reads no clock, no
  // randomness and no ambient process state. Its callers hand it all it reads.
  {
    files: ["shared/lifecycle-resolver.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            ":matches(ImportDeclaration, ImportExpression, ExportAllDeclaration, ExportNamedDeclaration[source])",
          message: "The lifecycle resolver imports nothing (SATCA-TC-032).",
        },
        {
          selector:
            ":matches(MemberExpression[object.name='Date'][property.name='now'], NewExpression[callee.name='Date'][arguments.length=0], CallExpression[callee.name='Date'])",
          message: "The lifecycle resolver reads no clock (SATCA-TC-032).",
        },
        {
          selector: "MemberExpression[object.name='Math'][property.name='random']",
          message: "The lifecycle resolver uses no randomness (SATCA-TC-032).",
        },
      ],
      "no-restricted-globals": [
        "error",
        {
          name: "process",
          message: "The lifecycle resolver reads no ambient process state (SATCA-TC-032).",
        },
        {
          name: "globalThis",
          message: "The lifecycle resolver reads no ambient state (SATCA-TC-032).",
        },
        {
          name: "global",
          message: "The lifecycle resolver reads no ambient state (SATCA-TC-032).",
        },
        { name: "require", message: "The lifecycle resolver imports nothing (SATCA-TC-032)." },
        { name: "crypto", message: "The lifecycle resolver uses no randomness (SATCA-TC-032)." },
      ],
    },
  },

  // CPHM-TC-070 (S005-O01): the host verifier of the marketplace adds no
  // third-party crypto or supply-chain dependency. It imports the node:
  // builtins below and the first-party canonical-JSON helper, and that helper
  // imports nothing. A new import here is a change to this list, in review.
  {
    files: ["server/services/marketplace-integrity.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex:
                "^(?!(node:crypto|node:fs/promises|node:path|\\.\\./lib/canonical-json\\.js)$)",
              message:
                "The host verifier imports node:crypto, node:fs/promises, node:path and the canonical-JSON helper only (CPHM-TC-070).",
            },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: ":matches(ImportExpression, CallExpression[callee.name='require'])",
          message: "The host verifier loads no module at run time (CPHM-TC-070).",
        },
      ],
    },
  },
  {
    files: ["server/lib/canonical-json.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            ":matches(ImportDeclaration, ImportExpression, ExportAllDeclaration, ExportNamedDeclaration[source], CallExpression[callee.name='require'])",
          message: "The canonical-JSON helper of the host verifier imports nothing (CPHM-TC-070).",
        },
      ],
    },
  },

  // Disable ESLint rules that conflict with Prettier — must be last
  prettier,
);
