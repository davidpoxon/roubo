# Changelog

All notable changes to `@roubo/plugin-sdk` are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The SDK is pre-1.0, so per [`docs/releasing-sdk.md`](../docs/releasing-sdk.md) a minor bump may carry breaking contract changes; those are called out under **Breaking**.

`@roubo/plugin-sdk` and `@roubo/shared` are published in lockstep at the same version by `.github/workflows/sdk-release.yml`, so entries below cover both packages. The JSON-RPC protocol itself is additive: a newer host keeps working with an older SDK, so plugin authors upgrade only when they want new contract methods.

## [Unreleased]

The SDK now names the bench's project on every host broker call, and the host calls the `stop` and `cleanup` hooks of an imperative component plugin in each teardown of a bench. Nothing is required of a plugin, and no existing plugin needs a change to build or run against it.

### Changed

- **`projectId` on host broker calls** (#1499). Bench ids restart at 1 in each project, so `benchId` alone does not name one bench when two projects share a component plugin. Every `host.*` request and notification a lifecycle handler makes now carries the `projectId` of the in-flight call's `BenchContext` beside its `benchId`, and the host routes the call to that project's bench. `host.capability.query` is not bench-routed and is unchanged.
- **`stop` and `cleanup` also run when a bench is torn down** (#2047). The host called the two hooks of an imperative component plugin only at a Stop. It now also calls them at a Clear, a Cleanup & Retry and a forced removal of the project. During such a teardown the host refuses `host.process.start`, `host.docker.composeUp` and `host.docker.composeRunInit`, and the `data.code` of the error is `bench-stopping`. The other host calls work in the two hooks.
- **The host lists the compose projects that a plugin starts** (#2047). A Clear takes them down also when the plugin does not run. The docs of `docker.composeUp` say which project name makes that certain.
- **The docs of `getFacetOptions` say when the host calls it** (#1915). The host asks for the options of each `enum-async` facet when the cut list loads, and again when the user opens the filter with options older than 5 minutes. The docs said that it asks only when the user opens the filter. The behaviour of the host is unchanged.

### Compatibility

A plugin built on an older SDK sends no `projectId`. The host still routes its calls by `benchId` while only one project has a bench with that id bound to the plugin. When two projects have one, the host refuses the call with the `no-broker-context` error rather than route it to the wrong bench, so rebuild the plugin on this SDK to run it on benches of several projects at once.

## [0.8.0] - 2026-09-26

One optional addition to the agent launch context, one new exported type, and one new agent launch failure class. Nothing is required of a plugin, and no existing plugin needs a change to build or run against it.

### Added

- **`appTheme` on `AgentLaunchContext`** (#1383). The host passes the app theme the session is spawned under, `"light"` or `"dark"`, with the user's `system` preference already resolved. An agent plugin can map it to its agent's own per-launch theme mechanism, for example a settings flag, so the agent's backgrounds and syntax palette match the terminal. The value is a snapshot taken at spawn: a later theme change does not reach a running agent. Every bench PTY, agent or shell, also gets the same hint as `COLORFGBG` (`0;15` light, `15;0` dark) before the descriptor's `env` is layered on, so a program that reads that variable matches without a plugin, and a plugin's own `env` can still override it.

- **`"workspace-unavailable"` in `AgentLaunchFailureClass`** (#1379). The host now checks that the bench workspace exists before any workspace write or spawn, and reports this class, naming the real cause, when it does not, rather than a misleading `missing-binary`.

- **New exported type:** `ResolvedTheme` (from `@roubo/shared`), a `ThemeMode` with `system` resolved. The host's terminal, assign-issue and create-bench request types gain an optional `appTheme` of that type.

### Compatibility

Nothing here is breaking for a plugin. `appTheme` is optional and travels from the host to the plugin, where no strict schema checks it, so the host API version does not move. A plugin reading it must treat it as absent on older hosts, and on launches where the host cannot tell the theme (a launch with no client theme while the stored preference is `system`).

`AgentLaunchFailureClass` is widened, which a plugin neither receives nor produces. A consumer that switches over it exhaustively, for example with a `never` check, needs a case for `"workspace-unavailable"`.

## [0.7.0] - 2026-09-24

Two optional additions to the agent plugin manifest, the permission rule tiers an agent's CLI carries and the steps to install or update that CLI, plus one new exported constant. Nothing is required of a plugin, and no existing plugin needs a change to build or run against this release.

### Added

- **`agentPermissionRuleTiers` on the plugin manifest, and the `PermissionRuleTier` type** (#1345). An agent plugin may name which tiers of Roubo's fine-grained permission rules its own CLI's rules format carries, drawn from `allow`, `ask` and `deny`. The permissions screen then offers only those tiers, states that a rule in a tier the agent does not carry is never written, and marks any such rule a project already saved rather than letting it look applied. Each entry appears at most once, the list may not be empty (an agent that carries no rules at all says so by declaring no `rules` capability on its descriptor), and the key is rejected on a non-`agent` manifest.

- **`agentInstallGuidance` on the plugin manifest** (#1362). An agent plugin may declare how a user installs its CLI and how they update it, as `{ install?, update? }` with each step `{ command?, url? }`. A launch that fails because the CLI is missing names the install step, and a launch blocked below `minVersion` names the update step, both in the guidance sentence and as a command to copy and a link. The AI Agents card shows the same steps. The host shows each step and never runs it: the command must be one line of printable text of at most 500 characters, the URL must be `http` or `https`, each step needs at least one of the two, and the key is rejected on a non-`agent` manifest.

- **`remedy` on `AgentLaunchFailure`, and `installGuidance` on `AgentPluginState`.** Both are optional and carry the declared steps structured, for the launch-failure panel and the AI Agents card.

- **`CHOICE_PROBE_TIMEOUT_MS` (from `@roubo/shared`)** (#1366). The host kills a configuration choice probe that has not exited after this many milliseconds (4000) and shows the field's failed state. The failure copy names the same value.

- **New exported types:** `PermissionRuleTier`, `AgentCliStep` and `AgentInstallGuidance` (from `@roubo/shared`).

### Compatibility

Nothing here is breaking for a plugin. The key is optional, so every existing manifest validates unchanged and an agent that declares nothing is offered all three tiers exactly as before. The manifest schema is strict, so a manifest declaring it pins `roubo: ^1.8.0` (the host API moves to 1.8.0 with this change) and a host below that floor refuses it with a message naming the version it needs rather than an unrecognised manifest key. A manifest fixture test asserts that refusal, so it does not depend on release order. The key takes 1.8.0 rather than riding the 1.7.0 that `0.6.0` moved to, because `0.6.0` shipped that version without it: a host reporting 1.7.0 may well not know the key, so a `^1.7.0` pin would be accepted and then fail on the unrecognised key, which is the failure a floor exists to replace.

`agentInstallGuidance` follows the same pattern one version up. The key is optional and every step falls back on its own, so a manifest that omits it validates unchanged and keeps the generic install and update wording. A manifest declaring it pins `roubo: ^1.9.0` (the host API moves to 1.9.0 with this change), and a manifest fixture test asserts the version-named refusal from a 1.8.0 host. It takes 1.9.0 rather than riding the unreleased 1.8.0, because hosts built from main before it already report 1.8.0 without the key.

`AgentPermissionsCapabilities` gains a required `ruleTiers: PermissionRuleTier[]` field, which narrows an exported interface. It is not classed as breaking the way `AgentPermissionsModel.rules` was in `0.3.0`, because nothing outside the host constructs or implements this one: it is the shape the host's own permissions-capabilities endpoint returns, and a plugin neither receives it nor produces it. A consumer that builds one by hand, such as a test fixture, does have to add the field.

## [0.6.0] - 2026-09-21

One addition to the workspace-write contract: a merge op for an array of objects. It is an additive member of the `WriteOp` union, nothing is removed or narrowed, and no existing plugin needs a change to build or run against this release.

### Added

- **The `upsertArray` write op** (#1344). `WorkspaceWriteSpec` could merge an array of strings (`unionArray`) or replace a value outright (`set`), and had nothing in between for an array of objects. A plugin whose write owns one entry in a list the user also writes to therefore had to `set` the whole array, which removed the user's entries on every launch. That is what the Cursor CLI plugin's `stop` hook registration did to a `stop` hook of the user's own in the bench worktree.

  `upsertArray` carries the one entry as `value`, an object, and a `match` of `{ key, contains }`. The host keeps every entry `match` does not select, in order, and appends `value` last. `match` selects an entry whose own `key` is a string containing `contains`, which is a substring test rather than equality because the value a registration writes can carry a per-launch id while the part identifying the writer stays fixed: a hook command holding `{{sessionId}}` differs on every launch, the `{{notifier}}` path inside it does not. The host tests the value a second time with shell single-quote escaping undone, so a needle still matches inside a value a carrier shell-quoted into a command string. Both `value` and `match.contains` are template-resolved. A path holding something other than an array is replaced, as it already was for `unionArray`, and the op is rejected on a `format: "text"` write, as `unionArray` already was.

### Compatibility

Nothing in this release is breaking. `upsertArray` is an additional member of a union no existing plugin names, so every shipped descriptor validates unchanged and both first-party agent plugins build against it without a change. The host API moves to 1.7.0: the launch descriptor schema is strict, so a host below that floor rejects a descriptor carrying the op at launch time. A plugin that emits one pins `roubo: ^1.7.0`, which turns that into a version-named refusal at install rather than a failed launch.

## [0.5.0] - 2026-09-19

Two optional additions to the agent plugin contract: a choice-probe declaration on the manifest and a `file-notifier` notification variant. Both landed on `main` after `0.4.0` was tagged, so this release carries them together. Both are optional, nothing is removed or narrowed, and no existing plugin needs a change to build or run against this release.

### Added

- **`choiceProbes` on the plugin manifest, and the `ChoiceProbeDirective`, `ChoiceProbeParseMode` and `ChoiceProbes` types** (#1263). A manifest may bind a configuration field to a host-executed probe, keyed by field name. Each directive mirrors `agentCompatibility.probe` field for field (`command`, `args`, `parse`), with a closed set of shape-named parse modes in place of `semver`; the one mode today is `dash-line-pairs`. An unrecognised mode fails validation with an error at the `parse` field. The key is optional, so every existing manifest validates unchanged, but the manifest schema is strict, so a manifest declaring it needs host API `^1.6.0` (the host API moves to 1.6.0 with this change). The declaration only: running the probe is #1266.

- **A `file-notifier` notification wiring variant** (#1264). `capabilities.notification` gains a third shape for an agent that reads its hook from a workspace file and runs the hook command through a shell: the registration rides a workspace write (as for `http-hook`), the host installs `roubo-notify` (as for `spawned-notifier`), and the new `{{notifierCommand}}` template resolves to the shell-quoted, space-joined `carrier.args` inside that write. `payload: "json-stdin"` states that the agent writes the event JSON to the command's standard input. The variant is named for its carrier, not for any agent. It is an additive member of the descriptor union, so every existing descriptor validates unchanged; a plugin that returns it declares `roubo: ^1.6.0`.
- **`roubo-notify` reads the event from standard input** (#1265). Invoked with the correlation token as its only argument, the notifier program reads the event JSON from standard input and posts the same body to the same endpoint as the argument path, bounded by the same five-second window. The argument count alone selects the path, so an existing `spawned-notifier` invocation (token first, event JSON last) behaves exactly as before.

### Compatibility

Nothing in this release is breaking (#1269). Both additions are optional: `choiceProbes` is an optional manifest key and `file-notifier` is an additional member of the notification union, so a plugin that uses neither is unaffected and no existing plugin needs a change. Every shipped manifest validates unchanged, and none needs a new field; both first-party agent plugins build and pass their own suites against it unchanged. A plugin that uses `choiceProbes` or `file-notifier` pins `roubo: ^1.6.0`, and a host below that floor refuses it with a message naming the version it needs rather than an unrecognised manifest key. A manifest fixture test asserts that refusal, so it does not depend on release order.

## [0.4.0] - 2026-08-23

Two additive fields on the component provision descriptor. Both landed on `main` after `0.3.0` was tagged, so this release carries them together. Nothing is removed or narrowed, every `0.3.0` descriptor still validates, and there are no breaking changes.

### Added

- **`DescriptorShell` and an optional `shell` on the process, oneshot and docker-migration descriptors** (#1218). A component command has always been spawned argv-only: the host executes the first token directly, so `&&`, `;`, globs, `$VAR` and a shell function such as `nvm` never resolve, and `nvm use && npm run dev` fails with a misleading `spawn nvm ENOENT`. `shell` is the opt-in out of that. `true` runs the command through `/bin/sh -c`, which makes operators, redirection, globs and `$VAR` work but sources no rc file; a string is the shell invocation the command is appended to as `-c`, so `"zsh -i"` spawns `zsh -i -c <command>` and is the only form that reaches an interactive shell, which an nvm-in-`.zshrc` setup needs. The host validates a string down to an absolute path (`/bin/zsh`) or a bare command name (`zsh`).

  The host owns the argv-vs-shell branch; a plugin only declares the field. `shell` is optional everywhere it appears (`ProcessProvisionDescriptor`, applying to both `command` and `setup`; `OneshotProvisionDescriptor`; and `DockerProvisionDescriptor.migration`), and omitting it leaves argv behaviour byte-identical, so a plugin that never sets it is unaffected.

- **`DescriptorUrl` and an optional `url` on every descriptor kind** (#1207). A `translate`-only plugin never holds the `reportStatus` sink, because `translate` runs once before the descriptor executes, so it had no way to report a runtime URL. The descriptor now declares one and the host's `LifecycleEngine` sets `ComponentStatus.url`, which is what `{{urls.<componentName>}}` resolves to. Set exactly one of two forms: `template`, a static or `{{port}}` / `{{ports.<componentName>}}` templated URL the host fills from the allocated port, or `fromOutput`, a regular expression run over the output the command already captured. `ProcessProvisionDescriptor.url` accepts `template` only, since a long-running process has produced no completed output to match by the time the host reports `running`.

- **New exported types:** `DescriptorShell`, `DescriptorUrl` (both from `@roubo/plugin-sdk`).

## [0.3.0] - 2026-07-30

### Breaking

- **`AgentPermissionsModel` declared its two fields the wrong way round** (#1061). It required `posture` and made `rules` optional, the exact inverse of what the host sends: the host omits `posture` whenever the project has never chosen one, and always sends `rules`. A plugin that typed or zod-validated `config.permissions` against the shipped contract would have rejected the common no-posture payload. `posture` is now optional and `rules` required, matching both the host producer and the shape already documented in `docs/plugin-sdk.md`.

  Host behaviour is unchanged; only the declared contract moved, and no first-party code validated against the old shape. It is listed as breaking because the correction narrows the published `0.2.0` type in both directions: a value with no `rules` no longer satisfies `AgentPermissionsModel`, so a plugin that annotated one (for example `{ posture: "guarded" }`) must add `rules`; and `posture` is now optional, so a plugin that read it as non-nullable must handle `undefined`. Both are source-level only, and the wire payload the host sends is exactly what it always was.

- **A version-probe bound must now be a bare `major.minor.patch` version** (#1076). `VersionProbeSpecSchema` (`@roubo/shared/agent-launch-descriptor-schema`) accepted any non-empty string for `minVersion` and `testedCeiling`. The host compares a bound to the detected CLI version numerically, segment by segment, so a bound it could not parse that way (`v2.1.111`, `2.1`, `>=2.1.0`, or a prerelease or build-metadata suffix such as `2.1.111-beta.1`) silently compared as `NaN`: the floor half then classified every detected version `below-floor` and **hard-blocked every launch of that agent**, naming a floor the user could do nothing about.

  Such a bound is now rejected when the descriptor is validated, as an `AgentDescriptorError` naming the offending field. An agent plugin that declared one against `0.2.0` must correct it to `major.minor.patch`; it was never functional, so the practical effect is that a launch which used to fail mysteriously now fails with an error the author can act on. The manifest half of the same rule is the entry below, so the two declarations agree again on one shape.

- **A manifest `agentCompatibility` bound must now be a bare `major.minor.patch` version too** (#1082). `minVersion` and `testedCeiling` validated through `PluginManifestSchema` (`@roubo/shared`) previously admitted a prerelease or build-metadata suffix such as `2.1.111-beta.1` or `2.1.111+build.5`. The host reads a manifest-declared window straight into its version probe without passing it through the descriptor schema, so such a bound reached the same numeric comparison as #1076's and compared as `NaN`: a detected version sharing `major.minor` with the floor was classified `below-floor` even though it satisfied the window.

  The blast radius is narrower than #1076's. The launch gate reads the descriptor's `capabilities.versionProbe`, not the manifest, so a manifest bound never blocked a launch; it fed the pre-launch compatibility verdict on the AI Agents card, which showed a floor the CLI already cleared. Both bounds are now rejected at manifest-validation time with an error naming the offending field. The manifest and descriptor schemas share one predicate again, so `roubo-plugin.yaml` and the descriptor a plugin returns from `translateLaunch` enforce exactly the same shape, which is the single rule `docs/plugin-sdk.md` documents. An agent plugin that declared such a bound against `0.2.0` must correct it to `major.minor.patch`; as with #1076 it was never functional, so the practical effect is an authoring error in place of a silently wrong verdict. No first-party plugin declared one.

## [0.2.0] - 2026-07-29

Adds the **agent plugin contract**, a third plugin kind alongside integration and component. An agent plugin teaches Roubo to launch and supervise an AI coding agent CLI without the host hardcoding anything about that tool.

### Added

- **`defineAgentPlugin()`** (`@roubo/plugin-sdk`). Registers an agent plugin's contract over the host JSON-RPC channel, parallel to `definePlugin()` and `defineComponentPlugin()`. The contract is a single method, `translateLaunch({ config, context })`, returning an `AgentLaunchDescriptor` the host validates and executes:

  ```ts
  import { defineAgentPlugin } from "@roubo/plugin-sdk";

  defineAgentPlugin({
    translateLaunch({ config, context }) {
      return {
        schemaVersion: 1,
        kind: "agent-launch",
        command: "my-agent",
        args: ["--session-id", "{{sessionId}}"],
        cwd: context.workspacePath,
      };
    },
  });
  ```

- **`SUPPORTED_AGENT_CONTRACT_VERSION`** (currently `1`), the agent-contract counterpart to `SUPPORTED_CONTRACT_VERSION`.
- **New exported types:** `AgentCapabilities`, `AgentContract`, `AgentContractMethodName`, `AgentLaunchContext`, `AgentLaunchDescriptor`, `AgentPermissionsModel`, `AgentPluginHandle`, `AgentPosture`, `DeclarativeAgentContract`, `DefineAgentPluginOptions`, `NotificationWiring`, `PermissionsCapability`, `VersionProbeSpec`, `WaitingDetectionSpec`, `WorkspaceWriteSpec`, `WriteOp`.
- **Manifest schema (`@roubo/shared`):** `kind: agent` is an accepted value alongside `integration` and `component`, and an optional `agentCompatibility` block declares the agent CLI version floor and tested ceiling the host probes before launch.
- **New `@roubo/shared` subpath export:** `./agent-launch-descriptor-schema`, the zod schema and types for the descriptor an agent plugin returns.

### Breaking

- **`vscode-jsonrpc` upgraded from `8.2.1` to `9.0.0`** (#908). It is a direct `dependency` of `@roubo/plugin-sdk`, so a plugin that also imports `vscode-jsonrpc` directly should move to `9.x` to avoid two copies of the transport in one process. A plugin that only uses the SDK's own entry points needs no change.

### Security

- **An agent-kind manifest may not declare a `processes` permission** (#1030). A child process started through `host.process.spawn` does not inherit the filesystem broker allowlist, so spawn access would let an agent plugin write into a bench workspace and sidestep the descriptor path core validates and executes. Rejecting the permission at the schema layer leaves the declarative descriptor as an agent plugin's only write route.
- **An agent plugin holds no host broker client at all.** `defineAgentPlugin()` registers only `translateLaunch`, so every other contract method, including `host.fs.*`, `host.process.*`, `host.docker.*` and `host.ports.*`, answers `MethodNotFound`. There is deliberately no imperative escape hatch. Every privileged action (the PTY spawn, workspace writes, hook wiring, the version probe) is declarative data on the descriptor, carried out by the host.

### Compatibility

- **Existing integration and component plugins need no changes.** Every published manifest validates unchanged against the widened schema, with zero new required fields, and `agentCompatibility` is optional and absent on them. Nothing is misclassified as an agent by the added branch.
- Verified by the `smoke` matrix in `sdk-release.yml`, which builds and tests `github-com`, `process` and `database` standalone against the published version with no surviving workspace link.

## [0.1.1] - 2026-06-26

Released before this changelog existed; see the [`sdk-v0.1.1`](https://github.com/davidpoxon/roubo/releases/tag/sdk-v0.1.1) tag and the commits it spans for details.

## [0.1.0] - 2026-05-23

Initial public release of `@roubo/plugin-sdk`. Predates this changelog and the `sdk-v*` tagging convention.
