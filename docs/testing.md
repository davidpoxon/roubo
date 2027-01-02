# Test charter

Read this page before you write a test. It says at which level a behaviour is tested, and what is not tested at all. How to run the suites, and what the setup of the suite does for a test, is in [development.md](development.md#testing).

## Levels

The name of a test file says its level, and the projects of `vitest.config.ts` select files by that name.

| Level                       | What it can see                                                                                              | Name                                      | Project                           | Budget of one test |
| --------------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------- | --------------------------------- | ------------------ |
| Unit                        | The result of a function or a module, with no process, git, file watch or socket                             | `*.test.ts`                               | `unit` (Node)                     | 100 ms             |
| DOM                         | What a component or a hook shows, and what it does on a click or a key                                       | `*.test.tsx`, only in `client/src`        | `dom` (jsdom)                     | 300 ms             |
| Integration                 | Code together with a real process, git, a file watch or a socket. A route test sends requests, so it is here | `*.int.test.ts`                           | `int` (Node)                      | 2 s                |
| Journey in the test process | The steps of a spec case of the type `e2e_flow`, through several modules                                     | `*.journey.test.ts`, `*.journey.test.tsx` | `int`, or `dom` for a `.tsx` file | 5 s                |
| Journey in a browser        | The built app: a page and its server, layout and navigation in a real browser                                | `e2e/**/*.spec.ts`                        | Playwright                        | 5 s                |

- When one test of a file starts a process, runs git, watches files or opens a socket, the whole file is an integration test. A journey keeps its own name. `npm run lint` refuses a unit test and a DOM test that imports a module for one of them and does not replace what it uses with `vi.mock`. It does not see a call that the code under test makes, so the review asks about that.
- No test writes outside the temp directory. `npm run lint` refuses a Vitest file that gives a write function of `node:fs` a path in the repository, or a path that is spelled out. The setup of the suite gives each test file its own home directory, so what the code writes there is in the temp directory too.
- A client test that needs a real server is a `.journey.test.tsx` file.
- A client test that needs a DOM is a `.test.tsx` file, also when it holds no JSX. One that needs none is a `.test.ts` file. Do not set an environment in the file.
- The base name has no other dot. A hyphen separates the topic when one subject has more than one file: `bench-manager-variant-host.int.test.ts`. A performance harness has `.perf` before the pattern.
- The keyboard, focus and axe checks of a component are in the test file of the component.

### The time budget

A test over its budget is slow for its level, and a test over three times its budget fails the job. `npx vitest run <file> --reporter=verbose` prints the time of each test, and so does `npx playwright test <file>`. A CI runner takes two to three times as long as a developer machine.

- **The limit.** Each Vitest shard of CI ends with `npm run test:limit`. One time does not judge a test, because on a CI runner the same test can take twice its usual time. So the shard runs the file of a test over the limit again, with no other file beside it and no coverage, and the test fails only when it is over the limit both times. The message names the test, its two times and its budget. Each Playwright shard does the same with `npm run test:e2e:limit`, which runs only the slow test again. The weekly `e2e-reliability` workflow does not. The performance files (`.perf.` in the name) have no such check.
- **The summary.** The summary of the `test` job lists each test over its budget, the slowest for its level first. Under it is the test time of each project and of the whole run against `main`. The base is the median of the last 10 runs of `main`. The column **Change** does not count what all files have in common, which the line above the table gives: the speed of the runner, or a change that slows every file, such as one in a setup file. When that number stays high on a second run, look for such a change. A rise of more than 10% is a warning on the pull request that names the files that grew most. It does not fail the job. The summary of the `e2e` job lists the browser tests over their budget, the slowest first, and the time of each shard. The time of a browser test counts its hooks, so also the reset of the server.
- **To correct a slow test,** check one behaviour in each test, use the smallest data that shows the behaviour, and put a long text in a field with `pasteInto`. When the first test of a file is slow because it compiles the module that it loads with `import()`, load the module once in `beforeAll`. When a test needs a real process, git, a file watch or a socket, it is at the wrong level: rename its file. A browser test is most often slow because it waits for the next read of a page that reads its data every 5 seconds. Make the change before the page loads. Load the page again only when a DOM test checks that the open page reads the change by itself.
- **No test asserts on its own time,** except against a limit of a spec case that is far above the usual time. A limit close to the usual time goes in a performance file.

## Pick the lowest level that can see the behaviour

Ask what must be real for the behaviour to show, and stop at the first level that has it. A rule about data is a unit test. A message that a component shows for an error is a DOM test, with the error given as data. Only a behaviour that needs the built app, such as a layout that wraps at a narrow width, or a page that updates when a file changes on disk, is a journey in a browser.

A new test does not repeat the cases of a lower level. When a unit test covers each branch of a rule, the journey walks one path through it.

## What not to test

A test is about production code: what a user gets. That is the server, the client, the Electron shell, the shared code, the SDK packages, and a script that npm runs at install, because the build of the app runs it too. There is no exception for a test that is the only test of a spec case: retire the case, or give it a test of production code.

| Do not test                                                                      | Example that was removed                                                            | Do this                                                                                                   |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| A script that only CI or a maintainer runs                                       | 276 tests of the guards and the maintainer scripts in `scripts/` (#1852)            | Plant a violation once, and show in the pull request that the guard fails                                 |
| The test suite itself: a harness, a helper, a fake or a stub plugin              | The tests of the e2e harness, the axe helper and the stub plugins (#1852)           | Nothing: the tests that use it show that it works                                                         |
| The contents of a fixture, the state of a fake, or something that the test built | A tarball that the test packed and then read (#1896)                                | Assert on what production code returned, wrote or asked for                                               |
| The text of a source file, a document or a configuration                         | A search for English text in the components (#1893), the packaging settings (#1899) | Write a lint rule or a guard                                                                              |
| The behaviour of a dependency                                                    | What `undici` does with a header on a redirect (#1896)                              | Test what our code does with the result                                                                   |
| The stylesheet, or contrast that is computed from the colour tokens              | 109 contrast tests (#1896)                                                          | Check the contrast of a rendered surface in a browser, with `axe-contrast.ts` of `e2e/e2e-flow/_support/` |
| Whether a screen matches its prototype                                           | 26 browser tests that compared the delivery screens with the prototype (#1972)      | Test what the screen shows for its data, and what its controls do, in a DOM test                          |
| Code that only an e2e run reaches                                                | What the `/test` routes do (#1852)                                                  | Test only that the code does nothing outside an e2e run                                                   |
| Code that no page of the app uses                                                | 19 modules of the client, with 216 tests (#2040)                                    | Use the module in the app, or remove it. `npm run lint:client-reach` finds it                             |

`npm run lint` refuses a Vitest file that imports a script, a build configuration or a file of `e2e/`, also with `import()` or `vi.mock`, and one that is in `e2e/` or in a `scripts/` or `test/` folder. The exceptions, with the reason of each, are in `eslint.config.js`.

A test may use a helper or a fixture, but each of its assertions is about production code. It may read a file of the repository only as input for production code, or as the output that production code must give.

## Three questions for a new test

Ask them of each new test before you push, and in the review. A test that fails one of them is changed or dropped.

1. **If I break the behaviour, does this test fail?** Break it by hand once, and see the test go red.
2. **Can a lower level see the same break?** Then the test belongs there.
3. **Does another test already fail for that break?** Then this one adds time and no safety.

## One owning test for each spec case

A new spec case gets one owning test, at the lowest level that can see the behaviour, with the id of the case in its title. Another test may name the id in a comment. Before you add a test for a case, search for its id.

## Good examples

| File                                                                                      | Why                                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [gate-external-id.test.ts](../server/services/gate-external-id.test.ts)                   | Unit. One small builder, no mock, and each title says a rule of the function.                                                                                                                                 |
| [CutListGroupByControl.test.tsx](../client/src/components/CutListGroupByControl.test.tsx) | DOM. It finds each control by role and name, acts as a user does, and asserts on what the control reports.                                                                                                    |
| [worktree-registry.int.test.ts](../server/services/worktree-registry.int.test.ts)         | Integration. Real git in a temp directory, because the defect that it guards against shows only there.                                                                                                        |
| [delivery-v3-digest.int.test.ts](../server/routes/delivery-v3-digest.int.test.ts)         | Integration, a route. The services run over a temp directory, and a write is checked in the state file.                                                                                                       |
| [gate-merge.journey.test.ts](../server/services/gate-merge.journey.test.ts)               | Journey in the test process. The production modules of the verify gate run together, the only fake is the plugin at the edge, and each step asserts on what production code returned or asked the plugin for. |
| [config-flow.spec.ts](../e2e/e2e-flow/config-flow.spec.ts)                                | Journey in a browser. One spec case in one test, each step on the page as a user takes it, and then the saved state.                                                                                          |

## A route test runs the real services

A route test sends a request, and the services behind the route run as in the app. When a service is a fake, the test passes also when the route and the service do not agree. Eight breaks that were planted in the services passed the older delivery route tests, and the tests over the real services fail on each one (#1978).

- `useLiveProjects()` of `server/test/live-projects.ts` gives each test a temp directory, and registers projects and benches there. Assert on the answer, and on what `persisted()` reads from the state file, not on a call of `state.ts`.
- Use a stand-in only for what leaves the server: a process, git, Docker, a terminal, the network. Put it as far out as you can. `live-terminal.ts` replaces the process of a terminal and not the terminal service, `live-keychain.ts` replaces the keychain of the machine and not the routes that use it, and `useDeliveryLaunches()` replaces the start of an agent and not the launcher.
- `useLiveAgents()` installs agent plugins from their manifests, so a manifest that the app refuses also fails the test. With `useScriptedAgent()`, the test also writes the launch that the plugin answers, and reads what the server asked for. `useLiveTracker()` does the same for an integration plugin whose issues are in a file: put an issue there, send the request, and read the issue again.
- `server/test/live-catalogs.ts` puts the catalogs of the marketplace and their releases on the fake network. The signature check and the installer are the real ones, with a key of the test.
- `useRepository()` of `server/test/repository.ts` makes a git repository one time for the file, and each test gets a copy. To make one takes longer than the rest of most tests.
- `server/test/spec-folder.ts` writes the files of a spec: the plan, the results, the work units and the manifest.

### The shared fakes

Some modules at the edge of the server have one shared fake each, and so has `api.ts`, the edge of the client. A second fake of the same module can differ from it, and nobody corrects both. So `npm run lint` refuses a Vitest file that replaces one of these modules with its own `vi.mock` or `vi.doMock`:

| Module                        | Shared fake                                                                                                                                                                                         |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `credential-store.js`         | `keychain` of `server/test/live-keychain.ts`, a keychain in memory. Assert on what it holds, `keychain.secrets()`, not on a call. `keychain.refuse()` makes it fail                                 |
| `undici`, `node:dns/promises` | `server/test/fake-network.ts`. `putOnline()` puts a page at an address, `resolveTo()` gives a host name an IP address, and `requests` is what the server asked for. Each other page is out of reach |
| `node-pty`                    | `server/test/fake-pty.ts`. `lastSpawn()` is the program that started last, with its arguments and its process                                                                                       |
| `git-helpers.js`              | `server/test/git-identity.ts`. Git names `OPERATOR` as the author, and the rest of the module is the real one                                                                                       |
| `marketplace-integrity.js`    | `server/test/live-catalogs.ts`. The root key is one of the test, and the rest of the module is the real one                                                                                         |
| `client/src/lib/api.ts`       | `client/src/test/fake-server.ts`. The whole module is the real one, and the test gives the answers of the server behind it (see the next section)                                                   |

A server test imports the fake before any module of the server. A module that gets a shared fake later also goes in the `SHARED_FAKES` list of `eslint.config.js` and in this table. The one exception, a test that measures the start of a real terminal, is in the same file.

A module inside the app, such as `state.js` or `plugin-manager.js`, gets no shared fake, because a shared fake of it makes it easy to test without the code that a user runs. Use the real one, with the helpers above. Some shared files replace such modules for the tests of one subject only, such as `server/test/bench-manager.ts` for the bench manager. That one also replaces the branch functions of `git-helpers.js`.

## A client test runs the real `api.ts`

A hook or a component gets its data through `client/src/lib/api.ts`. A test that replaces this module passes also when the function sends the wrong address, method or body, or reads an error in the wrong way. With `client/src/test/fake-server.ts` the real module runs, and the test gives the answers of the server behind it:

- `server.answer("GET /benches", [makeBench()])` gives the answer of a route. More answers go to the requests one after the other, and the last one stays. A function gives an answer that depends on the request.
- `refusal(409, { error: "In use", code: "plugin-in-use" })` is an answer with an error, with the status and the body that the server sends. A rate limit, and a route that throws, answer with a text: `refusal(500, "Internal Server Error")`.
- `server.hold("GET /benches")` keeps the request waiting, for a test of what the page shows until the answer comes.
- `server.requests("POST /projects")` is what the client sent. Assert on it only when the request is the result of the test, as for a write. For a read, assert on what the page shows.

The types come from `api.ts`: an answer that the function cannot return does not compile. A request to a route with no answer fails the test and names the address.

## Wait on a condition, not for a time

A fixed sleep is too long on a fast machine and too short on a loaded one. `npm run lint` refuses a timer that settles a promise when it fires, in a test and in a helper of a test. A poll in a `while` or a `for` loop with an end time is allowed, and so is a time limit that the code keeps in a variable to clear it.

In a browser journey, `npm run lint` also refuses `waitForTimeout`, a wait for `networkidle`, and a promise that is not awaited, because an assertion without `await` can fail after its test has passed. Wait for something that the page shows. A `void` before the call does not count as an `await`. A handler of the rejection counts for an action, such as a click, but not for an assertion or for a wait such as `waitForResponse`.

The reset before a browser journey starts no plugin unless the journey names it: `resetWithScenario(request, SCENARIO, NOW, { plugins: ["e2e-stub"] })`. Name only the plugins that the journey needs, because each one is a process that every reset starts and stops.

| The test waits for                                           | Use                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A result                                                     | `vi.waitFor`, `waitFor` of Testing Library, or `expect.poll` of Playwright                                                                                                                                                                            |
| Time in the code under test, such as a debounce or a timeout | A fake clock: `vi.useFakeTimers()`, then advance it to just before the limit and just after it                                                                                                                                                        |
| Nothing to happen                                            | Something that comes after it, such as a later event on the same stream. When there is none, `quiet()` of `server/test/waits.ts`, or `waitUntil()` of the browser journeys on the violation. The length comes from the timings of the code under test |

### A file watch on macOS

macOS loses some events of a file watch for good, so a longer wait does not help: a save beside the start or the end of another watch of the same process can give no event, and so can the rename of a directory on a busy machine.

- Do not raise the time limit of such a test. First find out whether the event came at all.
- A test does not wait for a real rename event on macOS. It emits the event on the watcher there, and waits for the real one on Linux.
- New production code with a watch has a fallback, as the poll of `server/services/input-watcher.ts` is.
- Say that the test is fixed only after a loop of it beside two full runs of `npm test`.

## Find an element as a user does

A client test finds an element by its role and name, its label or its text. A test that finds a button by its name also fails when the button has no name, and then a screen reader cannot use it either (#1954).

- A test id is for an element that has none of these. `npm run lint` looks up the element of the id in the code of the app, and refuses the id when the element is a control, a heading or an image with a text, or has a `role`, an `aria-label` or an `aria-labelledby`.
- `npm run lint` also refuses a query on the `container` of a render, and a helper that takes the `container`. A test reads a part of the page that has no role, label or text through a helper of `client/src/test/`, such as `region()` for the regions of a delivery screen.
- Many tests are older than the first rule. `eslint-suppressions.json` holds how many such queries each file still has. The lint fails when a file goes over its number, and a new file starts at zero. It also fails when a file has fewer: run `npx eslint . --prune-suppressions` to lower the number. A change never raises one: when it gives an element of the app a role or a name, its tests then find the element by that.

## Act as a user does

A client test clicks, types and presses keys with `userEvent`, and awaits each call. `userEvent` sends all the events of a real click or key, and it refuses a control that a user cannot reach. `npm run lint` refuses `fireEvent` for an event that `userEvent` can send, a `userEvent` or a `findBy` that is not awaited, and an action inside `waitFor`. `fireEvent` stays for an event that `userEvent` does not have, such as a wheel. A `*.perf.test.tsx` file can use it for each event, because `userEvent` adds its own events and pauses to the time that the test measures.

| Case                                 | Use                                                                                                                                                                                     |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A long text whose keys do not matter | `pasteInto(user, field, text)` of `client/src/test/fields.ts`: typing 300 characters runs 300 updates                                                                                   |
| A `<select>`                         | `userEvent.selectOptions`, which fails for an option that the list does not have                                                                                                        |
| Enter in a form                      | `{Enter}` in the field, not a `submit` event                                                                                                                                            |
| A fake clock                         | `useFakeClockUser()` of `client/src/test/fake-clock.ts`, which starts the clock and gives a user whose pauses run on it. On a clock that stands still, a call of `userEvent` never ends |

## Assert on what a user gets

`npm run lint` checks these in every Vitest file, and the first two in every browser journey as well. The rules on a missing, a conditional and a focused assertion are in [development.md](development.md#testing).

- A test does not check class names only. A class says how an element is painted, and it stays right when the element is empty or in the wrong place. A test can check a class that carries a state, together with the text, the role, an attribute or a call. The rule reads the text of the assertion. So one that names a class and a text together counts as a check of the class: write two. An `expect...` helper, or a class name in a variable, counts as something else.
- A test is not disabled without a reason that someone can follow. Correct it or delete it. While it waits for a fix, its title or its reason names the open issue: `it.skip("... (#123)")`. The rule reads the text of the call, so write the number there. For a platform or a run that a test does not apply to, use `it.skipIf` or `it.runIf`, and in a browser journey `test.skip(condition, "reason")`.
- Two tests of one `describe` do not have the same title, because a failure report then does not say which one failed.
- An `expect` is inside a test, a hook or a helper. One that runs while the file loads belongs to no test. The rule knows a helper that is a function declaration, or a function in a variable or a property.

## A test that fails now and then

A test that fails on one run and passes on the next one hides a defect, in the app or in the test. It gets no retry: `npm run lint` refuses `retry` and `retries` in a test file.

1. File an issue with the failure: the test, the message and a link to the run.
2. Correct the cause. In most cases the test waits for a time and not for a [condition](#wait-on-a-condition-not-for-a-time), or two tests share state.
3. When the correction cannot come at once, skip the test with the number of the issue, for 14 days at most. After that, correct it or delete it.

## A sample of mutations each quarter

Once a quarter, the `mutation-sample` workflow breaks eight modules in small ways, one break at a time, and runs the tests that cover the broken line. A break that every test passes with is a hole in the tests. The workflow opens an issue that lists these breaks, and it fails nothing. The name of the quarter picks the modules, from those that have a unit test or a DOM test beside them, so each quarter has another sample. A module can come again.

For each break in the issue, decide one of these: write the missing test, delete code that nobody needs, or leave a break that changes nothing for a user. The tool can report a break in a constant of a module as missed when a test does catch it. Make such a break by hand and run the tests before you write one.

`npm run test:mutation` runs the sample of this quarter on your machine, and `MUTATION_SAMPLE=server/services/github-error.ts npm run test:mutation` runs one module. The tool is [Stryker](https://stryker-mutator.io). It has its own install in `scripts/mutation/`, so no other job installs it.

### Show that a test can go

To remove a test because others cover its behaviour, delete it first. Then break the code, and run the others: one of them must fail.

- When you pass a list of files to `npx vitest run`, make sure that it is not empty. With an empty list Vitest runs every test. When the test that you want to remove is still there, it fails itself, and each break looks covered.
- Break each default value and each part of an address too, such as the project id.

## Where a helper or a guard goes

- A helper that tests of more than one part need goes in `shared/test/`. A helper for server tests goes in `server/test/`, for client tests in `client/src/test/`, for the tests of the plugin SDK in `plugin-sdk/test/`, and for the browser journeys of one folder in its `_support/`. Look there before you write one. When a second file needs a helper, move it there. `npm run lint:test-helper-copies` fails when two files hold the same helper of three lines or more. Two different helpers may have one name.
- A check of source text, a document, a configuration or a schema file is not a test. When ESLint can state it, it is a rule in `eslint.config.js`. Otherwise it is a guard: `scripts/<subject>-guard.mjs`, or `.ts` when it imports production code, a `lint:<subject>` script in `package.json`, a step in the `lint` job of `pr-check` (or the `schema-drift` job, for a schema), and a line in [CLAUDE.md](../CLAUDE.md#ci-gates-you-cannot-infer-from-the-code). A guard has no test.
