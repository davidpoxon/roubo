# Development

This guide is for working on Roubo itself. If you just want to use it, start with [Getting Started](./getting-started.md).

## Prerequisites

- **Node.js** >= 24.14.0. Version is pinned in [`.nvmrc`](../.nvmrc); `nvm use` will pick it up.
- **Docker Desktop**. Required for database containers in benches you set up against test projects.
- **Git**.

## Setup

```bash
git clone https://github.com/davidpoxon/roubo.git
cd roubo
nvm use
npm install
```

`npm install` resolves every npm workspace in a single pass: `shared`, `plugin-sdk`, `server`, `client`, `electron`, and the e2e fixtures. The first-party plugins are not here; their sources live in the roubo-plugins repository. The authoritative list is the `workspaces` array in the root [`package.json`](../package.json).

## Running the dev stack

```bash
# Server + client together
npm run dev
```

This runs the Express API server on **`localhost:3335`** and the Vite dev server for the client on **`localhost:3334`**. The Vite dev server proxies `/api` requests to the Express server. Open `http://localhost:3334` in your browser to use the dev UI.

To run the Electron app on top of the dev servers:

```bash
npm run electron:dev
```

This spawns the Vite dev server, the Express server, and Electron together with hot reload on the renderer side.

This run can be open beside an installed Roubo. It keeps its own app data folder and does not register for `roubo://` links.

To run pieces individually:

```bash
npm run dev:server    # Express only, port 3335
npm run dev:client    # Vite only, port 3334
```

> **Note.** Production builds (both the Electron app and a globally-run server) serve everything from a single Express process on port **3333**. The split ports (3334 / 3335) are only used during `npm run dev`.

## Code quality

CI runs all of the following on every PR. Run them locally before pushing to avoid round-trips.

```bash
# Lint
npm run lint
npm run lint:fix      # auto-fix where possible

# Format (CI runs format:check and fails on drift)
npm run format
npm run format:check

# Type-check
npm run typecheck

# Design tokens (DESIGN.md conformance)
npm run lint:design-tokens
npm run lint:semantic-dark
npm run lint:emitted-tokens

# No references to disallowed repositories
npm run lint:repo-refs

# Contract baselines match their published pins
npm run lint:contract-baselines

# Integration-plugin components keep their text in a STRINGS or LABELS record
npm run lint:string-keys

# docs/plugin-sdk.md and the agent surface of the SDK agree
npm run lint:sdk-docs

# The SDK types agree with the schema in shared/, and the barrel exports each name that a plugin author can import
npm run lint:sdk-types

# The hand-written JSON Schemas, the benches docs, the copied delivery schemas and the committed work units agree with zod
npm run lint:schema-agreement

# Each change to the shape of a covered state file has a numbered step
npm run lint:state-format

# The server bundle, the SDK package manifest and the static packaging settings
npm run lint:build-config

# The recorded feed of a delivery holds no private name
npm run lint:recorded-feed

# Each relative link of a document has its target
npm run lint:doc-links

# No two test files hold the same helper
npm run lint:test-helper-copies

# The app reaches each module of the client
npm run lint:client-reach

# No instruction to relaunch for a change that Roubo applies live
npm run lint:restart-instructions
```

> **Note.** `npm run typecheck` covers the SDK, the client, the server, the e2e fixture workspaces, the Playwright specs and the Vitest files, and the CI `typecheck` job runs the same command. It does not cover the TypeScript files of `scripts/` that no test imports, nor `electron/`: `npm run build` checks that one, app and tests, because it reads the types of the built server.

### Design-token gates

[DESIGN.md](../DESIGN.md) records colour as roles, not shades, and the client is built to it. Three gates in the `pr-check` `lint` job keep the tree in line with it: two over the client, one over the generated token file itself. All three read committed files only, so they need no install.

**Which token when.** Paint with a semantic role utility, never a raw palette shade and never a `dark:` pair. A ground is a `bg-*` token (`bg-bg-surface`, `bg-bg-hover`). Text on it is one of the three text tones (`text-text-primary`, `text-text-body`, `text-text-secondary`) or a paired `*-text` token (`text-danger-text` on `bg-danger-surface`). `accent` is never text, `danger` is never decoration, a `status-*` colour never appears without its label, and a categorical hue never carries text. `design-tokens/semantic-dark.css` switches every role for dark mode, so one utility covers both themes. The full rule is in [DESIGN.md](../DESIGN.md#components) under "Which token when".

- **`npm run lint:design-tokens`** fails when a file under `client/src`, or `client/index.html`, uses a raw palette colour utility (`text-stone-500`, `bg-amber-500/15`, `ring-offset-stone-950`, under any colour prefix and any variant chain) or any `dark:` colour variant (`dark:text-stone-300`, `dark:bg-white`, even `dark:bg-bg-surface`). The colour migration (#1293) is complete, so `scripts/design-token-allowlist.json` is empty and the guard covers all of `client/src` and `client/index.html`. Keep it empty: the list only shrinks, an entry that covers no violation fails as stale, and a new entry must never be used to get a violation past the gate. Guard: `scripts/design-token-guard.mjs`.
- **`npm run lint:semantic-dark`** fails when the DESIGN.md token block records a `-dark` colour (`text-secondary-dark`) and `design-tokens/semantic-dark.css` has no `--color-text-secondary: var(--color-text-secondary-dark);` line under `.dark`. Without that line the build still compiles and the light value renders in dark mode. The failure prints the exact lines to add. Guard: `scripts/semantic-dark-guard.mjs`.
- **`npm run lint:emitted-tokens`** fails when the DESIGN.md token block and the generated `design-tokens/tokens.tailwind.css` disagree: a token DESIGN.md records that the `@theme` block never emitted, a `--*` the block still emits that DESIGN.md dropped, or a value that changed (an `alpha` included, which the emitter bakes into an 8 digit hex, so `0.4` becomes `#F59E0B66`). That file is generated by the ui-design `emit_tokens.py` and committed by hand, so a half-finished emit otherwise merges green: the build compiles and the utility naming the variable that never arrived paints nothing. Fix it by re-running the emitter and committing the result, not by hand editing the file. The failure prints the exact lines to add, remove or replace. Guard: `scripts/emitted-tokens-guard.mjs`.

## Testing

**Read the [test charter](testing.md) before you write a test.** It says at which level a behaviour is tested, how a test file is named, and what is not tested. This section says how to run the suites and what their setup does.

Roubo uses [Vitest](https://vitest.dev) with a single root config, `vitest.config.ts`. Test files live next to the code they test (`foo.ts` → `foo.test.ts`). The config has three projects, `unit`, `dom` and `int`, which select files by name.

A client test may import the sources of the server, and the type check of the client then covers them with its own settings. It writes no output: Vite builds the client.

```bash
npm test                    # run everything once
npx vitest                  # watch mode
npx vitest server/          # server tests only
npx vitest client/          # client tests only
npm run coverage            # CI-parity run with v8 coverage
npm run test:perf           # the performance harnesses, budget assertions on
npx vitest run --project unit              # one project: unit, dom or int
npx vitest run --disableConsoleIntercept   # verify a suite is genuinely silent
```

The browser suite runs the built app by default, so build first. A run stops with a message when the build is missing or older than its sources (`scripts/check-e2e-build.mjs`):

```bash
npx playwright install --only-shell chromium   # once
npm run build                                  # after each checkout and each change of the app
npm run test:e2e                               # the whole suite, two spec files at a time
E2E_WORKERS=4 npm run test:e2e                 # four spec files at a time
npx playwright test e2e/e2e-flow/config-flow.spec.ts   # one file
```

`E2E_RUN_MODE` runs the same specs against another form of the app (`e2e/hot-reload/hardening-run-mode.ts`). CI uses it for the hot-reload journeys only, with `dev` and on Linux. No check on a pull request or on `main` uses a macOS runner, so run the journeys in both modes on a Mac when you change what they cover:

```bash
# The server and the client of `npm run dev`. Build first here too: the stub plugins run from their build.
E2E_RUN_MODE=dev npx playwright test --project=hot-reload

# The packaged app, on macOS only. Package it first, and again after each change of the app.
npm run electron:make
E2E_RUN_MODE=packaged npx playwright test --project=hot-reload
npm ci   # packaging removes the dev dependencies of electron/, which the next build needs
```

The journeys HR-TC-011 and HR-TC-012 start a container, so they need Docker with the compose command. Without it they skip on your machine and fail in CI. They have the tag `@container`: on Linux, the start of a container ends the open requests of each Chromium page on the machine, so CI runs them after the other journeys, with one worker (`E2E_WORKERS=1 npx playwright test --grep @container`). HR-TC-048 has the tag `@budget` and takes minutes: `--grep-invert @budget` leaves it out.

The journeys in `e2e/multi-bench-interaction/` that use `_support/desktop-app.ts` start the built desktop app, with a server and a home directory of their own, and open its windows on your screen for a few seconds. On Linux without a display they skip on your machine and fail in CI: run them with `xvfb-run -a npx playwright test --project=multi-bench-interaction`. The build of the app is part of the check above, so the browser suite also stops when `electron/dist` is missing or older than its sources.

Each Playwright worker has a Roubo server of its own, with its own port, home directory and temp directory (`e2e/worker-servers.ts`), so spec files that run at the same time do not share state. Set the number of workers with `E2E_WORKERS` and not with `--workers`, because the run starts a server for each of them. The ports start at 3336, or at `E2E_SERVER_PORT`. When another run holds these ports, leave that run alone, and set `E2E_SERVER_PORT` to the first of as many free ports as there are workers. A spec writes a file only below the temp directory (`os.tmpdir()`) or in a project that the server made for it: a file in the repository or at a fixed path is shared with the other workers. The ports of the benches are shared too: a component of a fixture project must not listen on its port.

Every test file runs with a throwaway home directory. `server/test/setup-home.ts` points `HOME` at a fresh temp directory before the file loads and removes it afterwards, so a test cannot read or write `~/.roubo-dev/<checkout>`, or anything else under the real home. A test that needs files in the state directory writes them under that home and needs no mock of `state.ts`.

Two lint rules hold what a test may reach ([test charter](testing.md#levels)). `test-reach/level` refuses a unit test or a DOM test that imports a module for a process, a file watch or a socket and does not replace what it uses with `vi.mock`. `test-reach/writes` refuses a test that writes to a path in the repository, or to a path that is spelled out. Both read the test file only, so they do not see a call that the code under test makes.

An e2e run has a home directory of its own too. `playwright.config.ts` starts each server under test with `HOME` at a fresh temp directory and removes that directory when the run ends, so the state directory of a server is `<that home>/.roubo-dev/<checkout>`. Each spec calls `POST /test/__reset`, which wipes the state directory of the server. The reset refuses `~/.roubo` and `~/.roubo-dev/<checkout>` of your account and answers 500, so a server that you started by hand with `ROUBO_E2E=1` keeps your projects and benches.

Performance budgets live in files with `.perf.` in the name, beside the code they measure. Their budget assertions are gated behind `RUN_PERF_HARNESS=1`, so the default run skips them (a wall-clock assertion on a shared CI runner is a flake generator) and most of these files also hold a non-gated structural test, which the default run does run. `npm run test:perf` sets the flag, runs those files alone and one at a time (`--no-file-parallelism`, so a wall-clock sample is never taken while another file is starting up on the same cores), and prints each one's `perf-evidence` JSON. A harness writes that record with `process.stdout.write`, and not with `console.log`: the console guard (below) fails a test that calls `console`, and the record is the report of the harness, which the `perf` workflow keeps. A render harness warms up with several unmeasured renders before it samples: one is not enough to reach steady state, and p95 over 20 samples then reports a cold render. Keep testing-library role queries out of the timed region, since they walk the whole accessibility tree and can cost as much as the render being measured. The script selects files by `.perf.` in the name, so a new budget harness only gets run if its filename carries it. The `perf` workflow runs `npm run test:perf` on every merge to `main` (and on demand via `workflow_dispatch`). It has one more job: `save-latency` runs the browser tests with the tag `@budget`. Because the workflow runs post-merge it gates nothing: no PR is ever blocked by a wall-clock budget, and a breach instead turns `main` red. Each run's `perf-evidence` output is uploaded as a retained artifact, including when the run fails, so the numbers behind a breach are there to read.

One harness, MBI-TC-037 (`server/routes/hooks-pile-mbi-tc-037.perf.int.test.ts`), measures the time from the POST of an agent hook to the painted card of the pile of waiting benches: at most 200 ms at p95 of 20 samples, for the first card and for a card under it. It makes a production build of the client, starts the server, and shows the page in a headless Chromium, so it needs `npx playwright install chromium`. The desktop window itself is not measured. `RUN_PERF_HARNESS=1` gates the whole test.

Another harness, MBI-TC-009 (`electron/src/pop-out-mbi-tc-009.perf.int.test.ts`), measures the packaged app, on macOS only. It holds the two budgets of pop-out: a popped window shows its bench within 1.5 seconds of the click at p95 of 20 samples, and with four windows open no popped renderer has a working set of more than 250 MB. Each of its measurements needs that app, so `RUN_PERF_HARNESS=1` gates the whole test and not only the budget assertions. The file has no structural test, and `npm test` skips all of it. The `perf` workflow runs on Linux and skips it, so a green run there says nothing about these budgets. `npm run test:perf` does not make the package. Without a package, or with one older than the code of the app, the harness skips, and its `perf-evidence` record gives the reason. So package the app first, and again after each change of the app. The harness opens windows on your screen: do not use the machine during the run.

```bash
npm run electron:make
npm run test:perf
npm ci   # packaging removes the dev dependencies of electron/, which the next build needs
```

A test must be able to fail. `npm run lint` checks these three things in every Vitest file (`*.test.ts`, `*.test.tsx`) and every Playwright spec (`e2e/**/*.spec.ts`): each test has an assertion, no assertion is inside an `if`, a `catch` or another condition, and no test is focused with `.only`. An assertion in a condition runs only on some runs, so the test passes when the condition never holds. The rule on conditions covers the whole test file: a helper function, a call of a helper that asserts, and a test that is defined inside an `if` (use `it.runIf` or `it.skipIf`).

- A helper that asserts is named `expect...` or `assert...`, and the observer of a journey `observe...`, with no lower-case letter after the prefix (`expectRow`, `observe001`). The lint rule takes a call of such a name for an assertion, and a call of `expect` or `assert`. It takes no other call: `expectedRows()`, `expected.map(...)`, `expect.any(String)` and `expect.assertions(0)` assert nothing.
- A matcher such as `expect.any(String)` asserts nothing, so lint refuses it as a statement of its own. Pass it to an assertion.
- To narrow a result, write `assert(result.ok)` (from `vitest`) and then the assertions, not `if (result.ok) { ... }`.
- To assert on an error, get it first and assert after: `const err = await thrownBy(() => call())` (`server/test/thrown.ts`), or `await expect(call()).rejects...`. `thrownBy` fails the test when nothing is thrown.
- For a value that depends on the data of a loop, compute what you expect and assert it on every pass: `expect(shown).toBe(row.open ? "open" : "closed")`.
- In a journey, a wait that must not fail is `waitUntil(...)` (`e2e/agent-plugins/_support/tolerated-wait.ts`), not `expect(...).catch(() => {})`.

CI enforces **80% coverage** on lines, functions, branches, and statements via the `pr-check` workflow. Code changes not covered by existing tests must come with new tests.

CI runs each suite in shards, each on its own runner, so that a pull request has its result sooner. The `test` check needs four Vitest shards (`npm run coverage:shard -- --shard=1/4`): a shard applies no coverage threshold, writes a blob report to `.vitest/blob/` and then checks the [time budget](testing.md#the-time-budget) of its tests, and `npm run coverage:merge` merges the four reports and applies the thresholds to the merged coverage. The `e2e / e2e` check needs two Playwright shards with two workers each (`npx playwright test --grep-invert "@budget|@container" --shard=1/2`). They run under `xvfb-run`, which gives a display to the journeys that start the desktop app. The first shard then runs the `@container` journeys with one worker, and each shard ends with the time budget of its tests. It also needs the `reload-dev` job, which runs the hot-reload journeys under `npm run dev` on Linux (`E2E_RUN_MODE=dev`). Each check fails when one of its shards or jobs fails. `npm run coverage` is still the one command that gives the same verdict on your machine.

Tests must also produce **zero stdout and zero stderr output**, beyond the Vitest reporter's own summary and the `perf-evidence` records of `npm run test:perf`. That covers `console.log`, `console.info`, `console.warn`, and `console.error` noise, React `act()` warnings, and library warnings such as React Aria's `PressResponder`. `client/src/test/console-guard.ts` enforces the `console` part in every test file: a call of `console.error`, `warn`, `log`, `info` or `debug` that the test did not expect fails the test, and the failure quotes the call. Output that does not come through `console` (a direct write to `process.stdout`, or the stderr of a child process) is not caught, and Vitest hides captured output during passing runs by default, so verify the rest with `npx vitest run --disableConsoleIntercept`.

Where the source legitimately calls `console.*` as part of expected behaviour (a fallback path, for instance), the test says so before the code runs: `expectConsole("warn", "catalog fetch failed")` (`shared/test/console.ts`). The test fails when no such line comes, and each other line still fails it. `expectConsole` gives the list of the lines, for a test that asserts how many there are or what else is in them. Each line is one string, with the arguments of the call joined as the console joins them. To show that nothing is written, assert on `unexpectedConsole()`.

When the code under test writes routine lines in most tests of a file, such as the steps of a start, name them in the `beforeEach` with `allowConsole("info", "[input-watcher] surface=")`: such a line may come and need not. Name the line as closely as you can, because `allowConsole` hides each line with that text. In every other case, fix the root cause rather than suppressing the symptom. Never replace a console method to make tests quiet: a blanket replacement hid a dialog with no accessible name until #1844. `npm run lint` refuses it.

A React `act()` warning says that state changed while the test was not looking. `client/src/test/setup.ts` runs each TanStack Query notification inside `act()`, so a query that settles during a plain `await` does not warn. For the rest, wait on what the user sees (`findBy`, `waitFor`) after the action, or wrap the plain `await` that the update lands in (`await act(async () => { ... })`). A direct `element.focus()` is a React update too: `act(() => element.focus())`.

A client test must not reach the network. `client/src/test/network-guard.ts` replaces the global `fetch` for each test file under `client/src`: a request that has no answer fails the test, and the failure names the method and the URL. `client/src/test/fake-server.ts` gives the answers (see [testing.md](testing.md)). Answer each request of the rendered component, also the ones the test does not look at. A loopback URL and a `data:` URL are let through, for a test that starts its own server.

The client tests load their largest libraries from one bundle. Vitest makes it at the start of a run, under `node_modules/.vite/vitest/`, and keeps it until the config or the lockfile changes. The list is `BUNDLED` in `vitest.config.ts`. A library in the bundle and the same library loaded from `node_modules` are two copies, and a context, a registry or an `instanceof` of one copy does not know the other. So when you add a library to the list, add each library that shares state with it and that the client also imports, as the CodeMirror packages do. An error that names more than one copy, such as "Unrecognized extension value" from CodeMirror, can mean that one of a family is not in the list. The code under test reads a CommonJS library of the list (`lucide-react`, Testing Library) from its default export, so a `vi.mock` of one must give the fakes under `default` as well.

## Driving the built app by hand

Use this to verify a spec or to probe a change on the real server. To only look at a screen, the command in [CLAUDE.md](../CLAUDE.md#gotchas) is enough.

**The server**

- Run `npm run build` first. Then start the server with a scratch home: `env -u ROUBO_PRODUCTION HOME=<scratch>/home ROUBO_E2E=1 ROUBO_PORT=<free port> npm run start -w server`. Development state is in `~/.roubo-dev/<checkout folder>`, and two checkouts can have the same folder name, so without a scratch `HOME` a run can overwrite the projects of another checkout.
- `ROUBO_FILESYSTEM_ROOTS=<scratch>` lets the folder browser, and the check and the scan of a repository, reach a folder outside the home directory. `POST /api/projects` itself takes any absolute path.
- A scratch repository with no origin needs `PUT /api/projects/:id/settings` with `{"worktreeSource":{"branchFromDefault":false,"pullLatest":false}}` before you make a bench.

**A scratch Playwright spec**

- Keep the spec, a `package.json` with `{"type":"module"}` and a link to `node_modules` in the scratch folder. Use `baseURL` and no `webServer`. The run then writes nothing to the repository.
- With a scratch `HOME`, set `PLAYWRIGHT_BROWSERS_PATH` to the full path of the browsers of your account.
- Focus rings show only after a real key press, not after `.focus()`.

**Fixtures**

- `server/routes/test.ts` holds the `/test/__*` routes. Call `POST /test/__reset`, and then `POST /test/__register-fixture-project` with `{projectId, portBase, gitInit, seedSpecs}`. Give each project its own `portBase`. A `projectId` that is still registered gives 409, so reset first.
- A case of `seedSpecs` with no `linked_requirement_ids`, or with an empty list, makes the spec invalid: the picker shows it as invalid, and you cannot choose it.
- The request that makes a bench answers before the worktree exists, so poll for it. `DELETE /api/projects/:projectId/benches/:id` removes the worktree only with `?removeWorkspace=true`, and it also answers before the work is done.
- A saved `roubo.yaml` applies while the server runs ([Live apply](./configuration.md#live-apply)).

**Plugins and agents**

- `ROUBO_USER_PLUGINS_DIR` and `ROUBO_BUNDLED_PLUGINS_DIR` choose the plugin folders. Point them at scratch copies with `roubo-plugin.yaml` and `dist/`. A real install writes to the user folder and survives a reset, so never point it at `e2e/fixtures`.
- The reset disables each plugin that its body does not name. Send `{"plugins":["<id>"]}` with it, or call `POST /api/plugins/:id/enable` after it. A component or agent plugin also needs `POST /api/plugins/:id/consent` with `{"acknowledgedCategories":[...]}`, which names each permission category of its manifest, also when it is in the bundled folder. Without `ROUBO_E2E=1`, give the consent first.
- `ROUBO_E2E=1` keeps plugins out of Docker. Without it, and with Docker up, they run under `docker run`. Check a change to the plugin host in both.
- Make a plugin package with `COPYFILE_DISABLE=1`, or the extra files of macOS change its digest.
- To read what an agent launch runs, put a program with the name of the agent first on `PATH`. It logs its arguments, prints one line and sleeps. Without output, no "waiting" notification comes.

## Delivery of a spec

One skill delivers a spec: `/product-dev:deliver-spec`. A Spec Bench starts and resumes each delivery with it, and [The Delivery tab of the new delivery core](./delivery-new-core.md) describes what Roubo shows of the delivery. The rules for an agent that codes a layer of this repository are in [CLAUDE.md](../CLAUDE.md#a-layer-of-a-delivery), and the rules for its cases, gates and commits are in [the section after it](../CLAUDE.md#cases-gates-and-commits-of-a-delivery).

## Project structure

```
roubo/
├── shared/                  # @roubo/shared, TypeScript types imported by both server and client
├── server/                  # Express API server
│   ├── index.ts             # Entry point
│   ├── routes/              # Express route handlers
│   └── services/            # Business logic (bench-manager, port-allocator, docker, …)
├── client/                  # React 19 + Vite frontend
│   └── src/
│       ├── components/      # UI components
│       ├── hooks/           # React Query data fetching
│       └── lib/             # API client
├── electron/                # Electron wrapper (forge config, main process)
├── plugin-sdk/              # @roubo/plugin-sdk, published independently
├── schema/                  # JSON Schema for roubo.yaml and plugin manifests
├── scripts/                 # Lint guards, schema generation, git hooks, release tooling
├── e2e/                     # Playwright specs and their fixture workspaces
├── docs/                    # This documentation set
├── .github/workflows/       # CI: pr-check, dco, no-ai-coauthorship, e2e, release
└── eslint.config.js         # ESLint 9 flat config
```

This is an npm-workspaces monorepo. The `shared/` workspace exports types as `@roubo/shared`, consumed by both `server/` and `client/`.

## Tech stack

| Layer            | Technology                                            |
| ---------------- | ----------------------------------------------------- |
| Server           | Express 5, TypeScript, dockerode, tsx                 |
| Client           | React 19, Vite, Tailwind CSS 4, React Aria Components |
| Data fetching    | TanStack React Query (5s polling for live state)      |
| Desktop wrapper  | Electron 44 + Electron Forge 8                        |
| Persistent state | `~/.roubo/` (JSON files)                              |
| Project config   | `roubo.yaml`, validated with JSON Schema + AJV        |
| Tests            | Vitest, Testing Library, supertest, jsdom             |

Dependencies are pinned (no `^` ranges) and updated by Renovate. Never widen a range manually.

## Conventions

- **React Aria Components** for interactive UI: `<Button>` not `<button>`, `<Dialog>` not a custom modal. Native HTML elements don't integrate with React Aria's event system (tooltips, focus management).
- **PUT, not PATCH**, for update endpoints.
- **Express 5 wildcard syntax** is `/{*path}`, not `*`.
- **Never disable an ESLint rule**. Fix the code.
- All user-facing text must use the Roubo vocabulary (bench, project, component, …). See [brand.md](./brand.md).
- **No em dashes** in any prose we ship or commit, including code comments, commit messages, and PR descriptions. See [brand.md](./brand.md#punctuation); partially enforced by `npm run lint:em-dash`.
- **Cite public identifiers only.** In comments, test titles, and fixtures, cite spec case and requirement ids (`APCC-TC-046`, `CPHM-FR-008`) or this repository's own issue and PR numbers. FR-020 journey guards name owning slices by title. `npm run lint:repo-refs` (`scripts/repo-reference-guard.mjs`) fails on a reference to a disallowed repository.

The CI gates that are not visible from the code, and the repo-specific gotchas worth knowing before you run anything, are in [CLAUDE.md](../CLAUDE.md).

## Building the desktop app

```bash
npm run electron:make
```

This runs `npm run build`, then `electron-forge make`, producing an unsigned local DMG and ZIP under `electron/out/`. Unsigned artifacts trigger Gatekeeper warnings on other machines. They are fine for local testing, not for distribution.

Internally, `electron:make` performs a nested `npm install` inside `electron/` before invoking `electron-forge make`. This populates `electron/node_modules/` with the production dependencies (`mssql`, `node-pty`) that npm normally hoists to the repo root. electron-forge's dependency walker (`flora-colossus`) cannot follow the hoist, so without this step packaging fails with `Failed to locate module "mssql" …`. The install uses `--no-save --package-lock=false` and does not modify any tracked files.

For **signed, notarized release builds** and the full release checklist (including the GitHub Actions workflow, code signing certificates, and notarization), see [releasing.md](./releasing.md).

### `@electron-forge/maker-base` is overridden for the AppImage maker

The root `package.json` `overrides` block pins `@electron-forge/maker-base` to the same exact version as the `@electron-forge/*` packages in `electron/package.json`. `@reforged/maker-appimage@5.3.1`, its latest release, still declares `@electron-forge/maker-base: ^6.0.0 || ^7.0.0`. Without the override, npm nests a second, Forge 7 copy of `maker-base` under it, and that copy brings back `@electron/packager@18`, `@electron/get@3`, `extract-zip@2`, and `@electron/rebuild@3` with their open advisories. The maker is ESM and only imports `{ MakerBase }`, which Forge 8 still exports.

So one warning is a known, accepted state:

```bash
npm ls --package-lock-only @electron-forge/maker-base --all
# ├── @electron-forge/maker-base@8.0.1 invalid: "^6.0.0 || ^7.0.0" from node_modules/@reforged/maker-appimage
```

**When you bump Forge, change the override in the same commit.** Dependabot moves the `@electron-forge/*` pins but never `overrides`, so `npm run lint:dep-pins` fails while the two differ. Remove the override once `@reforged/maker-appimage` declares a range that admits the Forge version in use.

npm honours this override when it resolves a tree from scratch, but not always when it updates an existing lockfile. If an install leaves `node_modules/@reforged/maker-appimage/node_modules/@electron-forge/` in `package-lock.json`, delete the `node_modules/@reforged/` entries from the lockfile and run `npm install` again.

### `image-size` stays on 0.7.5

`image-size@0.7.5` sits in the dev tree and carries GHSA-w3rx-r6r6-pgpr, a denial of service in the ICNS parser (high). It reaches the tree through one edge: `@electron-forge/maker-dmg` to `electron-installer-dmg@5.0.1` (optional) to `appdmg@0.6.6`, which declares `image-size@^0.7.4`. The first patched release is 2.0.3, but 2.x drops the `sizeOf(path, callback)` call that `appdmg` makes on the DMG background image, and `electron-installer-dmg` always supplies a background. An `overrides` entry would therefore break `.dmg` packaging.

The risk is accepted. The package is dev-scope, optional, darwin-only, and runs at build time over images in this repository, so no untrusted input reaches the parser.

## Pre-push checklist

Run the same checks CI runs, in this order:

```bash
npm run format:check
npm run lint
npm run lint:design-tokens
npm run lint:semantic-dark
npm run lint:emitted-tokens
npm run lint:repo-refs
npm run lint:contract-baselines
npm run lint:string-keys
npm run lint:sdk-docs
npm run lint:sdk-types
npm run lint:schema-agreement
npm run lint:state-format
npm run lint:build-config
npm run lint:recorded-feed
npm run lint:doc-links
npm run lint:test-helper-copies
npm run lint:client-reach
npm run lint:restart-instructions
npm run typecheck
npm test
```

If any of these fail locally, CI will fail too. The fix is faster locally.

## Contributing back

Read [CONTRIBUTING.md](../CONTRIBUTING.md) for the PR process, DCO sign-off, and what to expect during review.
