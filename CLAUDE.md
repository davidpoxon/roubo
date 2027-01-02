# Roubo

Local development environment manager for parallel worktree-based development. Named after André-Jacob Roubo, the 18th-century French master carpenter whose workbench design is the gold standard of precision and craft.

The docs below are the source of truth. This file holds only what reading the repo will not tell you.

| For                                                       | Read                                                                                                    |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Concepts, `~/.roubo` state layout, bench lifecycle        | [docs/architecture.md](docs/architecture.md)                                                            |
| Setup, commands, project structure, conventions, pre-push | [docs/development.md](docs/development.md)                                                              |
| API                                                       | [docs/api.md](docs/api.md), then the generated [docs/routes.md](docs/routes.md) for the full route list |
| `roubo.yaml` reference                                    | [docs/configuration.md](docs/configuration.md)                                                          |
| Vocabulary, voice, colour, typography, do/don't           | [docs/brand.md](docs/brand.md)                                                                          |
| Design tokens and component specs (machine-checkable)     | [DESIGN.md](DESIGN.md)                                                                                  |
| Plugin authoring                                          | [docs/plugin-sdk.md](docs/plugin-sdk.md)                                                                |
| Test charter: levels, names, what not to test             | [docs/testing.md](docs/testing.md)                                                                      |
| PR process, DCO sign-off                                  | [CONTRIBUTING.md](CONTRIBUTING.md)                                                                      |

## Positioning

Roubo is tool-agnostic across AI coding agents (Claude Code, Codex, Gemini CLI, and others), even though parts of the codebase and vocabulary still lean Claude Code-specific.

- In user-facing prose (marketing copy, marketplace listings, README, `/docs`, in-app strings) write "AI coding agent" or "AI coding tool", never a specific product name.
- Reserve specific names for technical docs, integration lists, and feature pages where naming the integration is the point.
- When you touch code that hardcodes "Claude Code", flag it as a candidate for generalisation as multi-agent support expands.

## CI gates you cannot infer from the code

- **`no-ai-coauthorship`** fails a PR when a `Co-Authored-By:` trailer on any commit in the range, or the PR body, credits an AI coding agent, or when either carries a "Generated with ..." attribution footer. Roubo commits credit no AI coding agent. Denylist: `scripts/check-ai-coauthorship.mjs`.
- **`schema-drift`** re-runs `npm run generate:schema` and fails on any diff under `schema/`. Change a zod source, regenerate, and commit the output. The hand-authored `schema/roubo-*.json` files are exempt; `lint:schema-agreement` covers them.
- **`route-inventory-drift`** re-runs `npm run generate:routes` and fails on any diff in `docs/routes.md`. Add, remove, or rename a route, regenerate, and commit the output.
- **`eslint-suppressions.json`** holds how many `test-query/role-before-test-id` errors each client test file still has (docs/testing.md). `npm run lint` fails when a count rises, and also when one falls and the file keeps the old number: `npx eslint . --prune-suppressions` lowers it. Never raise a count and never add a file or a rule to the list: find the element by its role, its label or its text.
- **`test:limit`** runs after each Vitest shard of CI and fails a test that takes more than three times the time budget of its level, two times in a row. The budgets and how to correct a slow test are in [docs/testing.md](docs/testing.md#the-time-budget).
- **`lint:component-guard`** (CP-NFR-006) fails if a component-type literal or a docker/compose field branch reappears in `server/` or `shared/`.
- **`lint:agent-guard`** (AP-NFR-006) fails if `server/` or `shared/` regrows an agent-specific identifier (any symbol or property naming a specific AI coding agent) or assembles a native agent CLI flag itself. Agent names survive in core only inside string literals: the install-location table, the `/claude-notification` hook endpoint, the workspace settings path. Denylist: `scripts/agent-identifier-guard.mjs`.
- **`lint:dep-pins`** fails if any dependency spec is not an exact version, or if `package-lock.json` records a spec that differs from the `package.json` it mirrors. The second rule is the one no other gate can see: Dependabot writes an exact pin into the manifest but a caret into the lock, and `npm ci` accepts that because the recorded range still satisfies the manifest. Four such drifts merged green before this gate existed. `save-exact=true` in `.npmrc` removes the cause: Dependabot regenerates the lock with `npm install <dep>@<version>`, which otherwise records the caret. The guard stays as the backstop. It also fails when a root override differs from the pins it shadows, since Dependabot moves pins without reliably editing `overrides`: an override on an `@electron-forge/*` package must match the Forge pins, and a top-level override on any package a workspace pins directly (such as `react`) must match that pin. A skewed override wins over the pin, so the pinned version never installs, and the next lock regeneration then fails `npm ci`. The repo's own workspace packages are exempt, since they are linked rather than fetched. Guard: `scripts/dependency-pin-guard.mjs`.
- **`lint:design-tokens`** fails if `client/src` or `client/index.html` paints with a raw palette colour utility (`text-stone-500`, any family, any colour prefix, any variant) or any `dark:` colour variant, instead of a [DESIGN.md](DESIGN.md) semantic role utility. The colour migration (#1293) is complete, so `scripts/design-token-allowlist.json` is empty; keep it that way, since an entry that covers no violation fails as stale and a new one must never be used to get a violation past the gate. Guard: `scripts/design-token-guard.mjs`. The "which token when" rule is in [docs/development.md](docs/development.md#design-token-gates).
- **`lint:semantic-dark`** fails if DESIGN.md's token block records a `-dark` colour that `design-tokens/semantic-dark.css` does not switch to under `.dark`. Nothing else catches it: the build compiles and the light value renders in dark mode. Guard: `scripts/semantic-dark-guard.mjs`.
- **`lint:emitted-tokens`** fails if DESIGN.md's token block and the generated `design-tokens/tokens.tailwind.css` disagree, in either direction or on a value. That file is written by the external ui-design `emit_tokens.py` and committed by hand, and nothing else looks at both: `lint:design-tokens` reads the legal token names out of it, so a name that never arrived is simply not a token and its absence is invisible. The build compiles and the utility paints nothing. Regenerate with the emitter rather than editing the file. Guard: `scripts/emitted-tokens-guard.mjs`.
- **`lint:contract-baselines`** fails if a contract baseline under `shared/__fixtures__/contract-baselines/` is not the render that `published.json` beside it pins, by sha256 and by the version in its `$id`, or if a pin and a baseline do not pair. The contract tests in `shared/` compare the live schema with the baseline, so a baseline refreshed in place makes any change look like no change. A baseline changes only when a version is published: bump the version of the contract, regenerate `schema/`, copy the render over the baseline, and pin the new version and sha256. Guard: `scripts/contract-baseline-guard.mjs`.
- **`lint:string-keys`** (IP-NFR-025) fails if an integration-plugin component carries inline English in its JSX text, or an English string literal in an attribute that the user sees or hears (`aria-label`, `title`, `placeholder` and the like). The text belongs in a module-scope `STRINGS` or `LABELS` record. Only the files in the list of the guard are covered, so add a new integration-plugin component to it. Guard: `scripts/plugin-string-keys-guard.mjs`.
- **`lint:sdk-docs`** fails if [docs/plugin-sdk.md](docs/plugin-sdk.md) and the agent surface that `plugin-sdk/src/index.ts` exports do not agree: the entry point and the contract types that the document names must be exports, and the document must carry the agent contract section, a `kind: agent` manifest example and an `agentCompatibility` example with both bounds. Guard: `scripts/sdk-docs-guard.mjs`.
- **`lint:sdk-types`** fails if the notification union that the SDK ships (`plugin-sdk/src/types.ts`) and the Zod schema in `shared/agent-launch-descriptor-schema.ts` do not carry the same members. The two are separate definitions, because a plugin author builds against the published SDK, and no other gate compares them. It also fails if the SDK barrel stops exporting a name that a plugin author can import. `tsc` compiles the checks and nothing runs them: `scripts/sdk-type-checks/`.
- **`lint:schema-agreement`** fails if a file that restates a zod schema by hand does not agree with it: the two hand-authored JSON Schemas (`schema/roubo-config.schema.json`, `schema/roubo-plugin.schema.json`), the `benches` table and example of [docs/configuration.md](docs/configuration.md), the copied schemas of the delivery contracts 3.4.0, 3.3.0, 3.2.0, 3.1.0 and 3.0.0 under `shared/delivery-v3/schemas/` (each also pinned by its sha256), and each committed `docs/specifications/<slug>/work-units.json`. The key walk compares the keys that each object accepts and requires; the value constraints and the kind gates of the plugin schema are pinned one by one, so add a pin when you add one. It runs in the `schema-drift` job. Guard: `scripts/schema-agreement-guard.ts`.
- **`lint:state-format`** fails if the shape of a covered state file (`shared/state-model/covered-files.ts`) changed and no new step in `shared/state-steps/` names the file in its `touches`, if a step that is on `main` is gone or has another root, `oneWay` reason or `drops`, or if a step has no fixture, or no `down` and no `oneWay` reason. The committed ledger is `schema/state-format.json`, with one render for each covered state file in `schema/state-format/`. It does not see a change of the `up`, the `down` or the `touches` of a step on `main`, so never make one. Add the step first, then run `npm run generate:state-format` and commit the output: a new ledger alone does not pass, because the guard also compares with the merge base of `HEAD` and `origin/main`. It runs in the `schema-drift` job. Guard: `scripts/state-format-guard.mjs`.
- **`lint:build-config`** fails if `server/tsup.config.ts` leaves a server dependency out of `noExternal` (the packaged app ships no server-side `node_modules`, so the app then fails at boot), if `plugin-sdk/package.json` is not publishable, or if a packaging setting of `electron/forge.config.ts` that has no branch on the environment is wrong. The signing and notarize settings are not checked: they depend on secrets of the release job. What a release then builds is the subject of #1898. Guard: `scripts/build-config-guard.ts`.
- **`lint:recorded-feed`** fails if a file of `shared/delivery-v3/fixtures/real-feed/` holds a path of a home folder, an e-mail address, a name of a host of the local network, or a GitHub owner other than `demo`. The feed is recorded on the machine of a maintainer, and this repository is public. Guard: `scripts/recorded-feed-guard.mjs`.
- **`lint:doc-links`** fails if a relative link or image of a tracked Markdown file names a file, a folder or a heading that the repository does not have. [docs/testing.md](docs/testing.md) links to test files as examples, so a rename of one fails here. Guard: `scripts/doc-links-guard.mjs`.
- **`lint:test-helper-copies`** fails if two test files, or a test file and a shared test folder, hold the same helper: a function or a class of three lines or more with the same code apart from its name, its texts and its numbers, or with the same name and 80% or more the same code. The message names the other one. Use that one, or move it to the shared folder that [docs/testing.md](docs/testing.md#where-a-helper-or-a-guard-goes) names. Two different helpers may have one name. Guard: `scripts/test-helper-copies-guard.mjs`.
- **`lint:client-reach`** fails if no page of the app uses a module of `client/src`: the guard follows the imports from the script of `client/index.html`, and an import in a test does not count. Use the module in the app, or remove it with its tests. Guard: `scripts/client-reach-guard.mjs`.
- **`lint:em-dash`** enforces the no-em-dash rule from [docs/brand.md](docs/brand.md#punctuation), but only over tracked files under `server/ client/ shared/ schema/ docs/`. The rule itself also covers commit messages, PR bodies, `electron/`, `e2e/`, and root markdown, where nothing checks it.
- **`lint:repo-refs`** fails if any tracked file, of any type, names a repository this public repository must not reference. The disallowed names are stored only as SHA-256 digests. Cite spec case and requirement ids or this repository's own issue and PR numbers, and use a neutral fixture project id (`demo`). FR-020 journey guards name their owning slices by title for the same reason. Guard: `scripts/repo-reference-guard.mjs`.
- **`lint:restart-instructions`** (HR-FR-019) fails if a file under `docs/` or `client/src`, or `README.md`, tells the user to restart, relaunch or reopen Roubo. Roubo applies `roubo.yaml`, plugin directories, settings, state files and project registration while it runs, so describe the live behaviour. An instruction that is still true needs its own marker on its line, `restart-guard: allow: <reason>` (in Markdown, inside an HTML comment). Test files are not scanned. Guard: `scripts/restart-instruction-guard.mjs`.
- The `commit-msg` hook installed by `npm install` requires a DCO `Signed-off-by` line matching the commit's author email (`git var GIT_AUTHOR_IDENT`). Commits authored by `poxon-agent[bot]` or Dependabot are exempt, here and in the DCO workflow: the maintainer signs off an app-authored pull request in its squash commit when merging it.
- `npm run typecheck` covers the SDK, the client, the server, the e2e fixture workspaces, the Playwright specs (`e2e/tsconfig.json`) and the Vitest files of the server, the SDK and `shared/` (`server/tsconfig.test.json`). The CI `typecheck` job runs the same command. It does not cover the TypeScript files of `scripts/` that no test imports, nor `electron/`: `npm run build` checks that one, app and tests, because it reads the types of the built server.
- `.claude/hooks/pre-push-checks.sh` runs prettier, lint, and typecheck on any `git push`, and on a `gh stack push`, `submit`, `sync` or `link`, but always exits 0. It advises rather than blocks, so read what it prints.

## Gotchas

- Terminals opened by a released Roubo app may carry the host's `ROUBO_PRODUCTION` and `ROUBO_PORT` (fixed by #877, but the app you are running may predate the fix). With `ROUBO_PRODUCTION` inherited, a dev or e2e server resolves state to the real `~/.roubo` instead of `~/.roubo-dev/<checkout>`, so it writes to live state. Prefix server and e2e commands with `env -u ROUBO_PRODUCTION -u ROUBO_PORT` when in doubt.
- To look at a screen, choose two free ports, such as 3344 and 3345, and make sure that no other server holds them: `lsof -nP -iTCP:3344 -iTCP:3345 -sTCP:LISTEN` must print nothing. A server of another worktree on the API port gives a page of mixed builds, and only the output of the command says that the port is in use. Then start the app with `env -u ROUBO_PRODUCTION HOME="$(mktemp -d)" DEV_PORT=3344 ROUBO_PORT=3345 DEV_API_PORT=3345 ROUBO_E2E=1 npm run dev`, and open `http://127.0.0.1:3344`. It has a scratch home folder, so it reads and writes no real state, and ports of its own. `ROUBO_E2E=1` registers the project `demo` with the bench `fixture`, whose screens are at `/projects/demo/benches/fixture?delivery-state=<screen>`.
- Vitest hides captured console output on passing runs. Confirm a suite is genuinely silent with `npx vitest run --disableConsoleIntercept`.
- `npm ls --package-lock-only @electron-forge/maker-base --all` exits `ELSPROBLEMS` by design: `@reforged/maker-appimage` declares `^6.0.0 || ^7.0.0` against a tree overridden to Forge 8. The rationale, and the rule that the override moves with every Forge bump, are in [docs/development.md](docs/development.md#electron-forgemaker-base-is-overridden-for-the-appimage-maker).

## Stacked pull requests

`.claude/skills/gh-stack/` is GitHub's own `gh-stack` skill, installed with `gh skill install github/gh-stack gh-stack --agent claude-code --scope project`. It covers the `gh stack` commands. It is a vendored copy, so do not edit it: refresh it with `gh skill update gh-stack --all`. `.prettierignore` leaves it out for the same reason. Its `LICENSE` is GitHub's MIT licence for the copy, which `NOTICE` records; `gh skill` does not write that file, so keep it through an update. The rules below are what the skill does not know, and they win where the two differ.

- Review every layer before `gh stack push`, `submit`, `sync` or `link`, as the working agreements below require for any push.
- Open the pull requests ready, not draft: `gh stack submit --auto --open`. `--auto` titles a branch of more than one commit with its branch name, so retitle each such pull request to a conventional subject with `gh pr edit`.
- Never run `gh stack merge`, with or without `--yes`. Merging is the user's action.

### A layer of a delivery

One skill delivers a spec: `/product-dev:deliver-spec`. The brief of the coder gives the stack position of the layer, the layer below it and the base of the stack. In a delivery these rules replace the `gh stack submit` rule above, and `gh stack link` is the only stack command that a coder runs.

First, for each position: review the layer, push its branch with `git push`, and open its pull request ready, with a conventional title and the base that the brief names. Do this before any link, because `gh stack link` titles a pull request that it opens with the branch name.

The layer below can merge while the coder works, and its branch can then be deleted. So read its state before you open the pull request, and again before a link:

```bash
gh pr view <number or branch of the layer below> --json state --jq .state
```

When it prints `MERGED`, the rule of `lowest` holds, whatever position the brief gives. Open the pull request on `main` in place of the base that the brief names. When it is open already, GitHub changes its base to `main` itself, so do not edit the base. Run no link, and do not rebase: the kernel moves the layer. This is no failed link, so report no finding for it.

Then follow the rule of the position:

- **`lowest`**: the layer is a plain pull request. Run no stack command.
- **`continues`**: link the pull request above the pull request of the layer below. First find the open stack that holds the layer below:

  ```bash
  gh api --paginate repos/davidpoxon/roubo/stacks --jq '.[] | select(.open and any(.pull_requests[]; .number == <layer below>)) | .number'
  ```

  When it prints a stack number, add the layer to that stack: `gh stack link --remote origin <stack number> <own pull request>`.

  When it prints nothing, make the stack: `gh stack link --remote origin --base <base of the stack> <layer below> <own pull request>`. When the base of the stack that the brief names is the branch of a merged pull request, use `main` in its place. Use this form only when the pull request of the layer below has the base of the stack as its base. Otherwise an earlier link failed: follow the bases down from the layer below to the pull request that has that base, and name each pull request from that one up to your own. A list that leaves out a lower layer gives the next layer the wrong base.

- **`starts`**: the layer leads a new stack, whose base is the branch of the layer below. Do not add it to the stack of the layer below. `gh stack link` refuses a single pull request, so the new stack appears on GitHub with its second layer: the coder of the `continues` layer above runs `gh stack link --remote origin --base <branch of the layer below the first> <first layer> <own pull request>`, which is the form of `continues` that makes a stack. For the `starts` layer itself, the pull request on that base is the whole publish step.

Give each layer to `gh stack link` as a pull request number, not as a branch name: a branch name also pushes the branch. A later push to a linked layer needs no new link. GitHub refuses each edit of the base of a linked pull request, also to the same base, so edit only its body. When a link fails, read the state of the layer below again: when it is `MERGED`, the rule above for a merged layer holds. When a link fails for another cause and you cannot correct it, the layer is still published: return the words of the failure as a finding of severity `low`.

No agent merges. The operator merges the pull request of the highest layer that the merge notice names, on GitHub. When the layers are linked, that merge also takes each layer of the stack below it. First make sure that they are linked, because a layer can be published without its link:

```bash
gh api "repos/davidpoxon/roubo/stacks?pull_request=<number that the notice names>" --jq '.[] | "stack \(.number) on \(.base.ref): \([.pull_requests[].number] | join(" "))"'
```

- When the stack is on `main` and holds each layer that the notice lists up to that number, merge the pull request that the notice names.
- In each other case, merge the lowest layer first, and merge each next one only when its base is `main`. A merge of a pull request on the branch of another layer puts its change into that branch and not into `main`.

## Cases, gates and commits of a delivery

- **Mark**: a test shows a spec case when its title, or the title of a `describe` block around it, names the case id. [docs/testing.md](docs/testing.md#one-owning-test-for-each-spec-case) says which test owns a case.
- **Evidence**: a case passes when each test that shows it, and each lint guard that the case names, passes in the gate. A test that is skipped in one run must pass in another one. When a case has no such test or guard, or when one of them did not run, the case is undecided, also when another one passed. [docs/testing.md](docs/testing.md#where-a-helper-or-a-guard-goes) says when a check is a guard and not a test.
  - A command decides PU-TC-061, PU-TC-073, PU-TC-074, PU-TC-075 and PU-TC-077, and it is the evidence of each one: `node scripts/release/evidence.mjs <case id>`, with the arguments that the preconditions of the case name. In the same way, `node scripts/release/evidence-notes.mjs <case id>` decides PU-TC-079, PU-TC-080, PU-TC-081, PU-TC-082 and PU-TC-083. These cases have no test. Run `npm ci` and `git fetch --tags` before a command. The exit code 0 passes the case. With the exit code 1, a line with `FAIL` says what the command found. When it found an error of a read, or a status such as 403, 429 or 503, run the command again. The case is undecided while that read fails, after the exit code 2 (the arguments are wrong, and no check ran), and while the maintainer has not done the release, the edit or the run that the case names.
- **Gate**: this run is for the verifier. A coder follows [Test runs](#test-runs): the targeted run while it works and after a review fix, and the broad run one time after the last review fix and before the push. A gate runs `npm test`, and then `npm run test:perf` with nothing beside it, because it measures time. That run takes more than 10 minutes, which is the limit of one tool call, so start it in the background. `npm test` skips the budget tests of the `.perf.` files. MBI-TC-009 measures the packaged app: for that case, on macOS, run `npm run electron:make` before `npm run test:perf`, and `npm ci` after it. Without a package of the present code its harness skips, and the case is undecided. The two runs hold no lint guard and no browser journey, so also run these for the cases of the gate:
  - Each guard that a case names: `npm run lint:<subject>`.
  - Each Playwright file (`e2e/**/*.spec.ts`) with a test that shows a case. Look for one also when a Vitest test shows the case. Run `npm run build` once after the checkout of the gate, also when a build is already there, and then `npx playwright test <file>`: these tests drive the built app.
- **Commits**: a coder follows the commit rules of this file, in [Working agreements](#working-agreements) and in [CI gates you cannot infer from the code](#ci-gates-you-cannot-infer-from-the-code).

## Test runs

- **Required run**: before a push, run the [pre-push checklist](docs/development.md#pre-push-checklist). Its test run is `npm test`, which runs all Vitest files and takes about one minute, so it fits the 600 seconds of one tool call. Run the full `npm run test:e2e` only in CI, and locally only the spec files that cover the change.
- **A change under `scripts/mutation/`**: run the sample on one module, `MUTATION_SAMPLE=server/services/github-error.ts npm run test:mutation`. Do not run the sample of a quarter: it breaks eight modules and does not fit a tool call. The `mutation-sample` workflow runs it on the pull request.
- **After a review fix**: do the targeted run again for the files of the fix. **After a rebase** with no conflict, run no test when the pull request has checks. After a rebase with a conflict, run the tests of the files that you resolved.
- **Targeted run**: while you work, run `npx vitest run --changed origin/main`, which selects the tests that import a changed file. Each targeted run includes the cross-cutting set: `npx vitest run shared/`, which holds the contract tests, `npm run lint` and `npm run typecheck`. For a change of a page, also run the Playwright file that opens it, after `npm run build`.
- **Broad run**: the required run above, one time after the last review fix and before the push. CI runs all suites on the pull request.
- **Targeted run of `scripts/mutation/`**: the folder has no test of its own, so each change of it maps to the run on one module above. Its cross-cutting set is `npm run lint`, `npm run format:check` and `npm run lint:dep-pins`. Do it while you work and one time after the last review fix. The broad run is the sample of the quarter, in CI only.

## Vocabulary

Never reintroduce the legacy terms. Slot is a **bench**, application is a **project**, service is a **component**, launcher is a **tool**, prompt is a **jig**, worktree is a **workspace**. Definitions, status labels, and action labels are in [docs/brand.md](docs/brand.md#vocabulary).

## Decisions

When a decision is the user's to make, ask it with `AskUserQuestion`, at any point of the task. Never leave it as a question or an "if you want" offer in prose. This includes a choice that blocks the work, a criterion that looks wrong, and an optional follow-up at the end. Do not ask about a choice that the request, the code or these rules already settle: take it, and say so in the report.

- Ask a decision that blocks the work when it comes up, and continue with the work that it does not block. Ask the other ones together, before the final report.
- Ask at least one question for each decision, and at most four questions in each call. Make more calls when there are more decisions.
- Put the context that the user needs in the question itself, because the user may not see the text before the call.
- Always recommend one option, for each decision. Put it first, end its label with "(Recommended)", and give the reason in its description.
- Give two to four options, each with a short consequence. When a decision has more alternatives, split it into more than one question. Or offer the strongest ones, and let the automatic "Other" answer cover the rest.
- After the user answers, act on each answer in the same session, then report what you did.
- A note that asks for no choice (a risk, a limit, an observation) stays in the report, not in a question.
- An agent without `AskUserQuestion` (a subagent, or a headless `claude -p` run) does not make the decision itself. It returns each decision in its final report as a question. The question has two to four options, a short consequence for each, and the recommended option first, with the reason for it. A calling session then asks the user with `AskUserQuestion`. A headless run leaves the questions in its output for the person who ran it.
- When an agent file, a brief or a skill says who makes a decision, or how to ask it, follow that instead. This includes a skill that needs a typed answer, or a question copied with no change.

## Working agreements

- Configuration is `roubo.yaml`. Do not propose `settings.json` or other JSON alternatives.
- Deferred work is cited by issue number. File the GitHub issue first, then write the reference inline (`#119`). Never "a follow-up issue", never the issue title alone, and never an inline description instead of the filed issue.
- Outside a delivery, a PR is done when CI is green, main merges cleanly, and every review comment is resolved. In a delivery, a coder ends when its layer is published. It does not watch the checks and does not wait for review comments: the kernel reads both, and sends a failed check that holds up the merge, and an open thread, back to a coder.
- When a design decision needs input, ask it as "Decisions" says, with three or four concrete options in plain language. No ASCII diagrams.
- Delegate narrowly. Subagents are for read-only exploration you would otherwise do serially across unrelated areas; cap at three concurrent for one task. Implementation, refactors, and anything that writes to the tree stay in this thread. An independent pre-push review (below) is the one other use: a session cannot review code it just wrote.
- The issue is the spec. Before finishing, list each acceptance criterion and how the change meets it. If a criterion looks wrong, ask the user, as "Decisions" says. Do not quietly skip or reshape it.
- Bugs: reproduce first, then a failing test, then the fix. If it does not reproduce, or is already fixed on the branch, stop and report.
- Before you write a test, read [docs/testing.md](docs/testing.md). In short: test only production code, at the lowest level that can see the behaviour, with no exception for a test that is the only test of a spec case.
- When a fix applies at one site, search for sibling sites and callers with the same defect and fix them in the same change.
- Before committing, grep for prose that describes what you changed (comments, docstrings, docs, specs) and correct what is now false. Claim no more than the evidence shows.
- Stage by explicit path, never `git add -A` or `git add .`. Commit with `-s` for the DCO sign-off, unless the commit is authored by `poxon-agent[bot]`: a bot cannot certify the DCO, so its commits carry no `Signed-off-by` line.
- Review before pushing: do the targeted run of [Test runs](#test-runs) first, then have the branch's diff reviewed against the issue by someone fresh who did not write it, and fix each finding that holds up. Then do the broad run. After a new commit, have only the new changes reviewed. A rebase that leaves the diff unchanged needs no new review. When a finding is about a layer below yours, do not fix it in your layer: report it, and push your layer.
  - A layer of a `deliver-spec` run with 1000 or more changed lines gets a second full review before its first push. Count the insertions and the deletions of `git diff --shortstat origin/<base of your pull request>...HEAD` after you fix the findings of the first review. The second review takes the place of a review of those fixes. It is also due when the first review found nothing. A new reviewer reads the whole diff one time and runs no test suite. After that review, only new changes get a review. A layer that is already pushed gets no second full review, also not after a move or a rework.
- Create an issue for a defect or a follow-up that the current task does not fix, after the user accepts it. An agent that cannot ask the user creates none and returns the proposal in its report. First search the open issues for the same subject. For a security defect, open no issue: follow [CONTRIBUTING.md](CONTRIBUTING.md).
  - Give it a conventional title, one label for its kind (`bug`, `feature`, `task` or `spike`) and one for its priority (`P0`, `P1` or `P2`).
  - Give the body these sections: `## Objective`, `## Context`, `## Acceptance Criteria`, `## Out of Scope`, `## Technical Notes` and `## Source`. This repository is public, so name no private repository in it.
- Never merge. Merging is the user's action.
- Size written deliverables to their content, not to a default. Match the length and section depth of the nearest existing example of the same artifact in this repo.
