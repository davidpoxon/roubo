# Plugin author guide

`@roubo/plugin-sdk` is the package plugin authors import to talk to the Roubo host. It wraps the JSON-RPC protocol so authors implement only contract methods and call typed host helpers; the SDK handles framing, stdio binding, and error wrapping.

This document covers the manifest format, the integration contract methods, the [agent contract](#agent-contract) (`defineAgentPlugin`, the launch descriptor, and the `kind: agent` manifest), pagination, host helpers, the error shape, and the trust model. The SDK source itself lives at [`plugin-sdk/`](../plugin-sdk/).

## Install

The SDK is published to npm. Add it to your plugin project:

```bash
npm install @roubo/plugin-sdk
```

The package ships ESM (`type: "module"`) with bundled `.d.ts` declarations. SDK versions follow the plugin contract, not the Roubo app version; a newer host keeps working against an older SDK because the JSON-RPC protocol is additive.

## Quick start

A plugin is a directory with two files: a `roubo-plugin.yaml` manifest and a Node entry script. Drop the directory into `~/.roubo/plugins/<id>/` and Roubo discovers it while it runs, with no relaunch: once the copy into the directory stops, Roubo validates the manifest and registers the plugin, and a notice names the outcome. See [Live discovery and updates](#live-discovery-and-updates).

```yaml
# ~/.roubo/plugins/example/roubo-plugin.yaml
id: example
name: Example Tracker
version: 0.1.0
description: Example integration
kind: integration
roubo: ^1.0.0
entry: ./index.mjs
permissions:
  network:
    hosts:
      - api.example.com
  credentials:
    slots:
      - slot: api-token
        scope: read-write
        description: Personal access token
  filesystem:
    paths: []
  processes: false
```

```js
// ~/.roubo/plugins/example/index.mjs
import { definePlugin, host } from "@roubo/plugin-sdk";

definePlugin({
  async getCurrentUser() {
    const token = await host.credentials.get("api-token");
    const res = await host.fetch("https://api.example.com/me", {
      headers: { authorization: `Bearer ${token}` },
    });
    const me = JSON.parse(res.body);
    return { externalId: String(me.id), displayName: me.name };
  },
  async listIssues({ cursor, pageSize }) {
    const url = `https://api.example.com/issues?cursor=${cursor ?? ""}&pageSize=${pageSize}`;
    const res = await host.fetch(url);
    const page = JSON.parse(res.body);
    return { items: page.items, nextCursor: page.nextCursor ?? null };
  },
  async validateConfig({ config }) {
    if (!config.workspace)
      return { ok: false, errors: [{ field: "workspace", message: "Required" }] };
    return { ok: true };
  },
});
```

Roubo will spawn the plugin as a Node child process, talk to it over stdio, and call the contract methods you implemented.

The scaffold above is an integration plugin. For an `agent`-kind plugin, which registers with `defineAgentPlugin` and implements one method, start from [Agent quick start](#agent-quick-start) instead.

### Live discovery and updates

Roubo watches `~/.roubo/plugins/` while it runs, so installing, updating or removing a plugin directory takes effect with no relaunch. Each change shows a one-line notice in the Roubo window, and the [`input-changed`](./api.md) event carries the same line.

- **A new directory** is validated once the copy into it stops, then registered. An invalid manifest registers nothing, and the notice names its first error. An integration plugin starts unless the user disabled it. A component or agent plugin stays inert until the user grants consent on **Settings > Plugins**, where its card offers **Review permissions**. Discovery never grants consent, so the plugin stays inert across a relaunch too.
- **A changed manifest or entry file** swaps the plugin's process, and every bench keeps its resources. A swap that would break what the benches use, such as a change of kind, is refused and the old process keeps running. A component plugin that keeps its component state in its own process is not swapped while a bench uses it, and the notice names the benches to stop first. With no bench using it, the swap applies.
- **A removed directory** unregisters the plugin, unless a bench uses it: then the removal is refused and the plugin keeps running.

## Manifest reference

The manifest is validated by [`schema/roubo-plugin.schema.json`](../schema/roubo-plugin.schema.json). Fields (required unless marked optional):

| Field                           | Type                                    | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`                            | kebab-case string                       | Stable plugin id. Used as a log prefix and as the credential namespace                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `name`                          | string                                  | Display name in the Plugins settings tab                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `version`                       | semver string                           | Your plugin version                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `description`                   | string                                  | One-line summary shown in the UI                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `kind`                          | `integration` \| `component` \| `agent` | Plugin kind: `integration` (issue trackers), `component` (bench components), or `agent` (AI coding agents). Widens in lockstep with the marketplace kind; existing manifests validate unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `roubo`                         | semver range                            | Host API range you require (e.g. `^1.0.0`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `entry`                         | relative path                           | Node entry script, relative to the plugin directory                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `icon`                          | string                                  | Optional. Tile icon: a `data:` URI (`data:image/svg+xml;...` or `data:image/png;base64,...`) or a relative POSIX path inside the plugin directory. Rendered at 32×32 on the Plugins tile and 24×24 in the Configure modal header. Currently only `data:` URIs render; relative paths fall back to the generated monogram until path serving lands                                                                                                                                                                                                                                                                                                |
| `permissions.network.hosts`     | string[]                                | Glob allowlist for `host.fetch`. `*` matches one DNS label; `**` matches one or more                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `permissions.credentials.slots` | object[]                                | Each slot: `{ slot, scope: "read" \| "read-write", description }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `permissions.filesystem.paths`  | string[]                                | Reserved for future filesystem access                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `permissions.processes`         | `false` or object                       | `false` for no child processes, or `{ executables: string[] }` listing the executables the plugin may spawn. Enforced: `host.process.spawn` rejects any executable not on the list, pins the child's working directory to the plugin's own directory (a path declared in `permissions.filesystem.paths` is readable through `host.fs.*` but is not a legal `cwd`), and rejects any bench-workspace path, as `cwd`, as the executable, or as an argument. Agent plugins must declare `false`; a `processes` block on a `kind: agent` manifest is rejected at validation, because a spawned child would sidestep the declarative launch descriptor |
| `configSchema`                  | JSON Schema object                      | Optional, describes user-facing config fields                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `capabilities`                  | object                                  | Optional capability flags                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `defaultIntegrationConfig`      | object                                  | Optional. Plugin-global defaults seeded into the three-layer effective-config merge (per-project and per-source layers override these). See [Default integration config](#default-integration-config)                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `agentCompatibility`            | object                                  | Optional (agent plugins). Agent-CLI compatibility window `{ minVersion?, testedCeiling?, probe? }`; the two versions are exact semver. The host blocks a launch below `minVersion`, warns above `testedCeiling`, and uses `probe` to detect the installed version without launching. See [Agent compatibility](#agent-compatibility)                                                                                                                                                                                                                                                                                                             |
| `agentInstallLocations`         | string[]                                | Optional (agent plugins). Where your agent CLI installs itself, probed in declared order when it is not on the `PATH` the server inherits. Each entry is absolute or `~/`-prefixed, with no `..` segment and no `{{ }}` template. Rejected on a non-`agent` manifest. See [Where your agent CLI installs](#where-your-agent-cli-installs)                                                                                                                                                                                                                                                                                                        |
| `choiceProbes`                  | object                                  | Optional. Binds a `configSchema` field to a host-executed probe whose output populates that field's choices, keyed by field name. Each value is `{ command, args, parse }`, all three required. See [Configuration choice probes](#configuration-choice-probes)                                                                                                                                                                                                                                                                                                                                                                                  |
| `agentPermissionRuleTiers`      | string[]                                | Optional (agent plugins). Which tiers of the fine-grained permission rules your agent CLI's own rules format carries, drawn from `allow`, `ask` and `deny`. A tier you leave out is never written and the permissions screen offers no control for it. Rejected on a non-`agent` manifest. See [Which permission rule tiers you carry](#which-permission-rule-tiers-you-carry)                                                                                                                                                                                                                                                                   |
| `agentInstallGuidance`          | object                                  | Optional (agent plugins). How a user installs your agent CLI and how they update it, `{ install?, update? }`, each step `{ command?, url? }`. A launch that fails because the CLI is missing names the install step, and a launch blocked below `minVersion` names the update step. The host shows each step and never runs it. Rejected on a non-`agent` manifest. See [How users install and update your agent CLI](#how-users-install-and-update-your-agent-cli)                                                                                                                                                                              |

`host.fetch` to a host outside `network.hosts` is rejected with a structured error before any DNS lookup, and so is a redirect to one. `host.credentials.get/set` to a slot not declared in `permissions.credentials.slots` is rejected before the keyring is touched.

`roubo` is enforced twice, and the first check happens before anything is downloaded. The catalog build copies your declared range onto the published catalog entry, so a host outside it marks your **marketplace listing** incompatible, names the range you require, and offers no Install or Update action at all. The install API refuses the same entry with `incompatible-host` for a caller that skips the UI. The second check is the one that has always been there: the host re-reads the range off the real manifest after staging and refuses again, which is what still catches a plugin an older or stale catalog never marked. Keep the range as wide as your plugin genuinely supports; an unnecessarily narrow one now costs you the Install button on hosts that would have run you fine.

### Default integration config

`defaultIntegrationConfig` ships plugin-global defaults that become the base layer of the host's three-layer effective-config merge (plugin defaults < per-project < per-source). The host reads it at manifest load and exposes it through the `/integration` config endpoints; the user can override any value in the Configure dialog.

```yaml
defaultIntegrationConfig:
  # Issue statuses to hide from the cut list by default, as the provider's
  # native state strings.
  excludedStatuses:
    - Closed
    - Cancelled
  # Category-first status exclusion (e.g. "Done"), ANDed alongside
  # excludedStatuses for providers whose query language supports status
  # categories (e.g. Jira's statusCategory in JQL).
  excludedStatusCategories:
    - Done
```

Both keys are optional string arrays. The host resolves the merged exclusion set and passes it back to your plugin on each `listIssues` call as `excludedStatuses` / `excludedStatusCategories` (see [Pagination](#pagination)), so a plugin that filters server-side never has to read the manifest field itself.

### Agent compatibility

An `agent`-kind plugin drives an external AI coding agent CLI whose version moves independently of the plugin. `agentCompatibility` declares the version window the plugin was built and tested against, so the host can probe the installed CLI before launch:

```yaml
kind: agent
agentCompatibility:
  # Lowest CLI version the plugin supports. A launch below this floor is blocked
  # with an actionable message.
  minVersion: 2.1.83
  # Highest CLI version the plugin was verified against. A launch above it
  # proceeds, with a staleness warning.
  testedCeiling: 2.1.207
  # How the host reads the installed version WITHOUT launching a session, so the
  # AI Agents card can show a detected version and a verdict on a bench that was
  # never started. Optional; omit it and the card shows the declared window only.
  probe:
    command: example-cli
    args:
      - --version
    parse: semver
```

`minVersion` and `testedCeiling` are optional and each must be a bare `major.minor.patch` version: not a range, not `v`-prefixed, and no prerelease or build-metadata suffix. The whole block is optional, so integration and component manifests, and agent manifests that omit it, validate unchanged. One rule covers both places the window is declared: the descriptor enforces exactly the same shape (see [The version probe and its gate](#the-version-probe-and-its-gate)), because the host cannot compare anything else.

`probe` carries the three fields the host needs to run the CLI itself: `command` (a bare name or an absolute path, resolved the same way a launch resolves it), `args` (spawned as argv, never through a shell), and `parse`, which is always `semver` and scans for the first `major.minor.patch` anywhere in the merged stdout and stderr. All three are required when `probe` is present.

The window is declared in two places, deliberately, and they must agree. The **manifest** block above is what the **Settings > AI Agents** card renders, so a user sees the supported window, and the detected version, without ever launching. The **descriptor**'s `capabilities.versionProbe` (below) is what the launch gate actually enforces, because the descriptor is resolved per launch and can vary its command with the effective config. Declare both. A manifest that declares the window but no `probe` still renders its floor and ceiling; the card reports the version as not yet detected until a launch has probed it.

The host probes at most once per resolved binary and caches the result, so opening the AI Agents screen never spawns a CLI per request. It warms that cache in the background at startup and re-probes at most once a minute on launch, which is what makes "update the CLI, then launch again" work after a below-floor refusal.

The declared window is also what a **marketplace listing** shows, before anything is installed. An `agent`-kind listing renders `minVersion` and `testedCeiling` on its card and in its detail drawer, so a user can see which CLI versions a plugin supports without installing it first. Only the two bounds are shown: nothing has been probed at that point, so there is no detected version and no verdict, and `probe` is a host instruction rather than something a consumer reads. Declare the bounds even if you omit `probe`, or your listing reads "compatibility not declared". Only `agent`-kind listings show this; a component or integration listing never does.

The pre-install listing reads the bounds from the **catalog entry**, which carries them alongside the plugin's name, version, and summary. That is what makes them visible for a published plugin: a release-sourced entry has no manifest the host can read until it is installed. You do not author this separately, the catalog build copies the two bounds off your manifest when it packs an `agent`-kind plugin, so the manifest stays the single place you declare them. Once the plugin is installed the manifest wins, so the card can never disagree with what is on disk.

### Where your agent CLI installs

Roubo's server does not always inherit the `PATH` a user's shell has. A per-user shim and a Finder or Dock launch both produce a server whose `PATH` is missing the directory your CLI lives in, and a descriptor declaring a bare `command` then fails to launch on exactly those installs. `agentInstallLocations` is how you fix that for your own CLI:

```yaml
kind: agent
roubo: ^1.5.0
# Probed in this order when `example-cli` is not on the PATH the server inherits.
# Absolute or ~/-prefixed only; no `..` segment, and no {{ }} template (a
# manifest is read at install time, long before a launch context exists).
agentInstallLocations:
  - ~/.local/bin/example-cli
  - /opt/homebrew/bin/example-cli
  - /usr/local/bin/example-cli
```

Note the `roubo` range. The field landed in host API **1.5.0**, and the manifest schema is strict: a host that predates it rejects the whole manifest at validation, on the unrecognised key, rather than ignoring the field. Declaring `^1.5.0` does not convert that into a compatibility refusal, because the strict parse runs before the range is ever read. What the range does buy you is a clean refusal, naming the version the host reports, from a host that knows the field but sits below the floor. So declare `^1.5.0` (or higher) whenever you declare the list, and do not declare the list at all until a host carrying the field is your minimum supported release. Take the real locations from your CLI's own installers rather than guessing, and keep the entries static: a version-scoped path (an nvm or volta Node prefix, say) cannot be expressed here, and those installs already resolve through `PATH`, which is probed first.

The list belongs on the manifest rather than on the descriptor because it is install-time metadata about where a CLI puts itself, not a per-launch instruction: the descriptor stays declarative and host-agnostic. It also keeps the knowledge out of Roubo's core, which carries no per-agent branches (see `lint:agent-guard`).

Every entry is a **candidate, not an instruction**. The host does the probing throughout: a candidate counts only when it is a regular file the host may execute, the first such candidate wins, and a total miss still fails the launch with an error naming every location tried. Nothing outside the list you declared is ever spawned, and a malformed entry is refused at manifest validation rather than probed. Declaring the list does not let your plugin spawn anything it could not already name.

A plugin that declares nothing keeps today's behaviour: `PATH`, then Roubo's own legacy table, which is frozen at one base name. When you do declare a list, it **replaces** that table for your CLI rather than adding to it, so your plugin's answer is the whole answer for its own binary. The same list is used by the version probe, so the AI Agents card detects the version of the binary a launch would actually spawn.

### Configuration choice probes

Some configuration fields take a value from a list that only the installed CLI knows, such as the models it can run. `choiceProbes` binds such a field to a probe the host runs, so the list comes from the CLI rather than from a hard-coded enum in your manifest:

```yaml
roubo: ^1.6.0
configSchema:
  type: object
  properties:
    model:
      type: string
choiceProbes:
  # Keyed by the configuration field name the probe populates.
  model:
    command: example-cli
    args:
      - models
      - --list
    parse: dash-line-pairs
```

Each probe has the same three fields as [`agentCompatibility.probe`](#agent-compatibility): `command` (a bare name or an absolute path, resolved the same way a launch resolves it), `args` (spawned as argv, never through a shell), and `parse`. All three are required. `parse` names the shape of the output, not the tool that produces it, and it takes no options. The one mode today is `dash-line-pairs`: a listing where each choice is one `<value> - <label>` line. Any other `parse` value fails manifest validation with an error at the `parse` field.

The host runs a choice probe the same way it runs the version probe, with a shorter time bound: it resolves `command` the way a launch resolves it, spawns it with your `args` only, gives it no stdin, and kills it if it has not finished within 4s. The bound is a second under the version probe's 5s, so the field below can show the result within 5s of opening the screen. A killed probe reports a timeout, even when the CLI printed nothing. For `dash-line-pairs` the host then reads the output under these rules:

- It reads stdout only, and only when the CLI exits with code 0. A nonzero exit is a probe failure, and the first line of stderr is its reason, so print the reason there.
- Each line that matches `^(\S+) - (.+)$` becomes one choice: the value before `-` and the label after it. Every other line, such as a heading, a blank line or a trailing tip, is skipped.
- Output larger than 256 KiB, or longer than 2000 lines, is refused.
- Output with no matching line is a failure, not an empty list.
- Values and labels are kept as the exact text the CLI printed. The host never interprets markup or control characters in them.

A successful result is reused for about 60 seconds, so opening the settings screen twice in that window spawns the CLI once. A failed result is never kept: the next read runs the probe again, and it reports the failure rather than a list an earlier run returned.

When a probe resolves, the host writes its choices into the `configSchema` that the **Settings > AI Agents** screen and a project's agent overrides section read. The field's property gets a `oneOf` of `{ const, title }` branches, one per choice, with the value as `const` and the label as `title`. That is the same shape a static choice list uses, so the form draws a probed field with the same control as any other choice field and marks neither as probed. The form shows each label and saves the value. For the `model` example above, a CLI that prints `gpt-5 - GPT-5` serves this property:

```json
{ "type": "string", "oneOf": [{ "const": "gpt-5", "title": "GPT-5" }] }
```

A resolved probe keeps every other key on that property. The host changes only the served copy of the schema, never your manifest, and it validates a save against the schema your manifest declares, so a user can still save the field while its probe is loading or has failed. For the same reason, declare a probed field as a plain `{ "type": "string" }` with no `enum` or `oneOf` of its own: a static list in the manifest would reject every probed value it does not name. Beside `configSchema`, each agent in the response carries a `choiceProbes` map with one entry per probed field: `{ "state": "loading" }` before the first result and again while a result older than a minute is re-probed, `{ "state": "resolved" }` when the choices are in the schema, and `{ "state": "failed", "cause": "...", "reason": "..." }` when the probe failed, where `cause` is `command-not-found`, `probe-error`, `parse-error` or `timeout`. The map is absent for a plugin that declares no `choiceProbes`.

Every surface that edits a probed field reads that map: the app-level settings form, a project's agent overrides, the agent tool editor, and the per-launch override dialog. Each draws the field in one of three states, and the rest of the form stays usable in all three:

- **Loading.** The field shows an empty choice control and a status line saying the choices are being read. While any field is loading, the screen re-reads the list every second, so the field leaves this state as soon as the probe answers, and within 5s at most: the 4s kill plus at most one re-read. The host runs probes only for an agent it can run, so an unavailable agent's fields stay loading and the screen does not re-read the list for them.
- **Resolved.** The field is the ordinary choice control, filled with the probed choices.
- **Failed.** The field is empty and offers no free-text entry, because an unset field already means the account default. A status line states the cause and a remedy. For `command-not-found`, `timeout` and `parse-error` the host writes both. For `probe-error` the cause is the first line your CLI printed to stderr, shown to the user as written, so make that line a sentence a user can act on, such as `Not signed in. Run the login command first.` That line is how a sign-in problem reads differently from a missing command.

The control stays in the keyboard tab order in every state, and the status line is announced to assistive technology. A value saved earlier is kept while the field is loading or failed; the form only stops offering a way to change it. On a project's agent overrides, a probed field with no app default and no `default` of its own cannot be switched to an override until its choices arrive, because the override would have no value to start from.

The declaration lives on the manifest rather than on the descriptor because the host runs it when the settings screen needs the choices, before any launch context exists.

`choiceProbes` is optional. An existing agent plugin needs no change: a manifest that omits it validates unchanged, and its configuration fields render from `configSchema` exactly as before.

Note the `roubo` range. The key landed in host API **1.6.0**, and the manifest schema is strict, so the same rule as [`agentInstallLocations`](#where-your-agent-cli-installs) applies: declare `^1.6.0` (or higher) whenever you declare `choiceProbes`.

### Which permission rule tiers you carry

Roubo's fine-grained permission rules have three tiers: `allow`, `ask` and `deny`. Some agent CLIs carry all three. Others have only two, and prompt by default for whatever is neither allowed nor denied, which leaves nothing for an `ask` rule to be written as. If you declare the rules capability and your rules format cannot express a tier, say so:

```yaml
agentPermissionRuleTiers:
  - allow
  - deny
```

The permissions screen then offers only the tiers you name. A rule a project already saved in a tier you do not carry stays listed, marked as not applied, so the user can still remove it, and the screen states plainly that such a rule is never written. Without the declaration the user would save a rule, see it persist, and never learn it was dropped on the way to the bench.

This is metadata about your CLI, not about a launch, which is why it sits on the manifest beside [`agentInstallLocations`](#where-your-agent-cli-installs) rather than on the descriptor's `capabilities.permissions.rules`. The host never learns which agent dropped a tier, only that one did, so the permissions screen stays agent-agnostic.

Each entry is `allow`, `ask` or `deny`, named at most once, and the list may not be empty: an agent that carries no rules at all says so by declaring no `rules` capability on its descriptor. The key is rejected on a non-`agent` manifest.

`agentPermissionRuleTiers` is optional. An existing agent plugin needs no change: a manifest that omits it validates unchanged and is offered all three tiers, exactly as before.

Note the `roubo` range once more. The key landed in host API **1.8.0**, so declare `^1.8.0` (or higher) whenever you declare `agentPermissionRuleTiers`. It has a version of its own rather than riding 1.7.0 because 1.7.0 shipped before it, so a host reporting 1.7.0 may not know the key at all.

### How users install and update your agent CLI

Your plugin drives a CLI it does not ship. When that CLI is missing, the launch fails, and when it is older than your `minVersion`, the launch is blocked. Without more to go on, Roubo can only say "install the agent CLI" or "update the agent CLI". Say how:

```yaml
agentInstallGuidance:
  install:
    command: curl https://example.com/install -fsS | bash
    url: https://example.com/docs/cli/installation
  update:
    command: example-cli update
```

A `missing-binary` failure then names the install step, and a `below-floor-version` failure names the update step, both in the guidance sentence and as a command the user can copy and a link they can open. The AI Agents card shows the same install step when it cannot detect the CLI, and the same update step when the detected version is below your floor, so the user can learn how before a launch is refused.

This is metadata about your CLI, not about a launch, so it sits on the manifest beside [`agentInstallLocations`](#where-your-agent-cli-installs). Core carries no installer knowledge of its own (see `lint:agent-guard`), so this key is the only place the right command can come from.

A step is **display text, never an instruction**. The host shows the `command` for the user to copy and never runs it, so it must be one line of printable text, at most 500 characters: a newline or a control character would render as a different command from the one the user copies. The `url` must be `http` or `https`, the only schemes the desktop app opens externally. Each step needs a `command`, a `url`, or both, and the block needs an `install` step, an `update` step, or both. The key is rejected on a non-`agent` manifest.

`agentInstallGuidance` is optional, and each step falls back on its own. A manifest that omits the key validates unchanged and keeps the generic wording, and a plugin that declares only `install` keeps the generic update wording.

Note the `roubo` range again. The key landed in host API **1.9.0**, so declare `^1.9.0` (or higher) whenever you declare `agentInstallGuidance`. It has a version of its own rather than riding 1.8.0 because hosts built before it already report 1.8.0, so a `^1.8.0` pin could be accepted by a host that does not know the key.

## Agent contract

An `agent`-kind plugin registers with `defineAgentPlugin` instead of `definePlugin`, and implements exactly one method, `translateLaunch`. It is a pure function: given the plugin's config and the host-resolved launch context, it returns an `AgentLaunchDescriptor` describing how to start the AI coding agent. The host validates that descriptor and executes it.

```ts
import { defineAgentPlugin } from "@roubo/plugin-sdk";

defineAgentPlugin({
  translateLaunch({ config, context }) {
    return {
      schemaVersion: 1,
      kind: "agent-launch",
      command: "my-agent",
      args: ["--model", config.model as string, "--session-id", "{{sessionId}}"],
      cwd: context.workspacePath,
    };
  },
});
```

`defineAgentPlugin` validates synchronously, at definition time, never at launch time: an incompatible `contractVersion` (it must equal the SDK's `SUPPORTED_AGENT_CONTRACT_VERSION`) and a contract missing `translateLaunch` both throw before the process ever answers a request. The agent contract is versioned separately from the component contract's `SUPPORTED_CONTRACT_VERSION`, so the two can move independently.

The `config` your `translateLaunch` receives is whatever the user saved for your plugin, and your manifest `configSchema` is the only thing that decides what that form looks like. Roubo renders the schema's top-level properties on the **Settings > AI Agents** screen: a `string` becomes a text field, a `boolean` a checkbox, a `number` or `integer` a number field, and a property with an `enum` (or a `oneOf` of `const` branches, each of which may carry its own `title`) becomes a select of exactly those values. Give each property a `title` and a `description` and they become the control's label and help text. The host validates every save against the same schema and refuses an out-of-range value, so `translateLaunch` can trust that its `config` conforms. A property can carry its own `errorMessage` string alongside its other JSON Schema keywords (for example, next to a `pattern`); the refusal returned to the form uses that text verbatim instead of Ajv's default message for the keyword that failed. This is most useful on a `pattern`, where Ajv's own message is the raw regex: say what the field actually wants, in the field's own terms, rather than showing a reviewer a pattern to reverse-engineer. Leave it off and the refusal falls back to Ajv's default, exactly as before; a host that predates this reads and ignores the unknown keyword the same way, so no `roubo: ^x.y.z` host-API version floor is needed to use it. Each agent plugin's saved defaults live in their own file, `~/.roubo/agents/_global/<pluginId>.yaml`, so nothing you declare can collide with another agent plugin's configuration.

### Agent quick start

An agent plugin is a directory Roubo discovers under `~/.roubo/plugins/<id>/`, exactly like an integration plugin. It needs a `roubo-plugin.yaml` declaring `kind: agent` and a Node entry script that calls `defineAgentPlugin`. The scaffold below is complete: follow the five steps top to bottom and you get a plugin that compiles against the published SDK and loads as an agent.

```text
my-agent/
  roubo-plugin.yaml
  package.json
  tsconfig.json
  src/index.ts
```

**1. Declare the manifest.** `kind: agent` and `permissions.processes: false` are the two agent-specific requirements. A `processes` block on an agent manifest is rejected at validation, because the launch descriptor is an agent plugin's only route to a process or a workspace file (see [Workspace writes are declarative, always](#workspace-writes-are-declarative-always)). `agentCompatibility` is optional, and it is what lets the **Settings > AI Agents** card show your supported version window and the detected CLI version before anything is launched (see [Agent compatibility](#agent-compatibility)). `configSchema` is optional too; every property you declare becomes a control on that same screen and arrives back as `config` on each `translateLaunch`.

```yaml
# my-agent/roubo-plugin.yaml
id: my-agent
name: My Agent
version: 0.1.0
description: Launches the My Agent CLI in a bench workspace.
kind: agent
roubo: ^1.0.0
entry: ./dist/index.js
agentCompatibility:
  minVersion: 1.4.0
  testedCeiling: 1.9.2
  probe:
    command: my-agent
    args:
      - --version
    parse: semver
configSchema:
  type: object
  properties:
    model:
      title: Model
      type: string
      default: default
      description: The model the session runs on. `Account default` sends no `--model` flag.
      oneOf:
        - const: default
          title: Account default
        - const: fast
          title: Fast
permissions:
  network:
    hosts: []
  credentials:
    slots: []
  filesystem:
    paths: []
  # An agent plugin MUST declare `processes: false`. Anything else is rejected
  # when the manifest is validated.
  processes: false
```

**2. Depend on the SDK.** The SDK is ESM, so the package sets `"type": "module"`. Pin the version exactly; the agent contract arrived in `0.2.0`.

```json
{
  "name": "my-agent",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": { "build": "tsc" },
  "dependencies": { "@roubo/plugin-sdk": "0.8.0" },
  "devDependencies": { "@types/node": "26.0.1", "typescript": "6.0.3" }
}
```

The SDK ships bundled `.d.ts` declarations, so resolving them needs nothing beyond a Node-style resolver. `@types/node` is not optional: the SDK's declarations reference the `NodeJS` namespace, and the `"types": ["node"]` entry below asks for it by name, so a project without it fails on the config before it ever reaches your code. Keep `skipLibCheck: true` as well; it is the usual guard against type errors surfacing from inside the SDK's own dependency declarations, which are not yours to fix.

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "skipLibCheck": true,
    "types": ["node"],
    "outDir": "./dist",
    "rootDir": "./src"
  },
  "include": ["./src/**/*.ts"]
}
```

**3. Write the entry.** `translateLaunch` is the only method there is. It is a pure function: read `config` and `context`, return an `AgentLaunchDescriptor`. Leave `{{sessionId}}` in the argv verbatim; the host resolves it (see [The descriptor](#the-descriptor)).

```ts
// my-agent/src/index.ts
import {
  defineAgentPlugin,
  SUPPORTED_AGENT_CONTRACT_VERSION,
  type AgentContract,
  type AgentLaunchContext,
  type AgentLaunchDescriptor,
} from "@roubo/plugin-sdk";

const contract: AgentContract = {
  translateLaunch({
    config,
    context,
  }: {
    config: Record<string, unknown>;
    context: AgentLaunchContext;
  }): AgentLaunchDescriptor {
    const args = ["--session-id", "{{sessionId}}"];
    const model = config.model;
    if (typeof model === "string" && model !== "default") {
      args.push("--model", model);
    }
    return {
      schemaVersion: 1,
      kind: "agent-launch",
      command: "my-agent",
      args,
      cwd: context.workspacePath,
    };
  },
};

defineAgentPlugin(contract, { contractVersion: SUPPORTED_AGENT_CONTRACT_VERSION });
```

`contractVersion` defaults to `SUPPORTED_AGENT_CONTRACT_VERSION` when you omit the options argument entirely, so `defineAgentPlugin(contract)` is exactly equivalent to the line above: passing the constant you imported from the SDK can never disagree with the SDK's own value. Pin a literal (`{ contractVersion: 1 }`) only if you want a future contract bump to refuse to register rather than to be picked up silently; that refusal is a throw at definition time, when the plugin process starts, not a build error.

**4. Build and install.** Roubo spawns the entry with its own Node binary and the plugin directory as the working directory, so a bare `@roubo/plugin-sdk` import resolves from a `node_modules` sitting beside `dist/`. Copying it across is what makes the dropped-in directory self-contained.

```bash
cd my-agent
npm install
npm run build
mkdir -p ~/.roubo/plugins/my-agent
cp -R roubo-plugin.yaml dist node_modules ~/.roubo/plugins/my-agent/
```

For distribution rather than local development, bundle the SDK into the entry instead (the first-party plugins build with tsup and `noExternal: ["@roubo/plugin-sdk"]`), so the published artifact ships `roubo-plugin.yaml` and `dist/` with no `node_modules` at all.

**5. Enable it.** Roubo picks up the new directory while it runs, with no relaunch. Once the copy stops it validates the manifest, registers the plugin and shows the notice `Plugin my-agent installed. Grant consent in Settings > Plugins to enable it.` The plugin then appears on **Settings > Plugins** as an agent, inert: discovery never grants consent. Choose **Review permissions** on its card, review its declared permissions and grant consent there. Consent is checked before any launch, so an un-consented agent plugin stays inert no matter what its process is doing. Once consented it is selectable on **Settings > AI Agents** and as a tool when you open a terminal on a bench.

Everything past this point is optional. An agent that declares no capabilities launches as a plain terminal session, which is what the scaffold above does; add a [declared capability](#declared-capabilities) only when you need the behaviour it buys.

### Exported agent surface

Every agent-contract name this document describes is a named export of `@roubo/plugin-sdk` (agent support landed in `0.2.0`). Value exports are importable directly; the rest are types, imported with `import type` or an inline `type` specifier.

| Export                             | Kind  | What it is                                                                                                                                           |
| ---------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `defineAgentPlugin`                | value | The agent definition entry point. Registers the contract and validates it synchronously. See [Agent contract](#agent-contract)                       |
| `SUPPORTED_AGENT_CONTRACT_VERSION` | value | The agent contract version this SDK speaks. `defineAgentPlugin` rejects any other `contractVersion`                                                  |
| `AgentContract`                    | type  | The contract you implement. Currently an alias of `DeclarativeAgentContract`                                                                         |
| `DeclarativeAgentContract`         | type  | The one-method shape: `translateLaunch({ config, context })`. See [`translateLaunch`](#translatelaunch-config-context--promiseagentlaunchdescriptor) |
| `AgentContractMethodName`          | type  | The method-name union the host may call. `"translateLaunch"`                                                                                         |
| `DefineAgentPluginOptions`         | type  | The second argument to `defineAgentPlugin`: `contractVersion`, plus `streams` for test harnesses                                                     |
| `AgentPluginHandle`                | type  | What `defineAgentPlugin` returns. Carries `dispose()` only; there is deliberately no `host` client                                                   |
| `AgentLaunchContext`               | type  | The per-launch `context`: ids, workspace path, host-minted session id, merged effective config, resolved jig                                         |
| `AgentLaunchDescriptor`            | type  | What `translateLaunch` returns. See [The descriptor](#the-descriptor)                                                                                |
| `AgentCapabilities`                | type  | The optional `capabilities` block on the descriptor. See [Declared capabilities](#declared-capabilities)                                             |
| `VersionProbeSpec`                 | type  | `capabilities.versionProbe`. See [The version probe and its gate](#the-version-probe-and-its-gate)                                                   |
| `WaitingDetectionSpec`             | type  | `capabilities.waitingDetection`: `hook-driven` or `quiescence-only`                                                                                  |
| `NotificationWiring`               | type  | `capabilities.notification`: `http-hook`, `spawned-notifier`, or `file-notifier`                                                                     |
| `PermissionsCapability`            | type  | `capabilities.permissions`: the per-posture bindings and the optional `rules` declaration                                                            |
| `AgentPosture`                     | type  | `"read-only" \| "guarded" \| "auto-edit" \| "full-auto"`                                                                                             |
| `AgentPermissionsModel`            | type  | The model the host layers onto the config as `config.permissions`: an optional `posture` plus `allow` / `ask` / `deny` rules                         |
| `WorkspaceWriteSpec`               | type  | A declared workspace file mutation. See [Workspace writes are declarative, always](#workspace-writes-are-declarative-always)                         |
| `WriteOp`                          | type  | One op inside a `WorkspaceWriteSpec`: `unionArray`, `upsertArray`, `set`, or `delete`                                                                |

The manifest fields these pair with (`kind: agent`, `agentCompatibility`, `agentInstallLocations`, `agentPermissionRuleTiers`, `agentInstallGuidance`, `choiceProbes`, `configSchema`, `permissions.processes`) are in the [Manifest reference](#manifest-reference); they are validated by [`schema/roubo-plugin.schema.json`](../schema/roubo-plugin.schema.json) and have no SDK type of their own.

### `translateLaunch({ config, context }): Promise<AgentLaunchDescriptor>`

`context` is an `AgentLaunchContext`:

| Field             | Meaning                                                                         |
| ----------------- | ------------------------------------------------------------------------------- |
| `projectId`       | The project the bench belongs to.                                               |
| `benchId`         | The bench being launched into.                                                  |
| `workspacePath`   | The bench workspace root. The default `cwd` for the launch.                     |
| `sessionId`       | A session id the HOST minted. A plugin never mints one.                         |
| `effectiveConfig` | App defaults, project overrides, preset, and per-launch values, already merged. |
| `initialPrompt`   | The resolved jig content, when the launch carries one.                          |
| `appTheme`        | `"light"` or `"dark"`: the app theme at spawn, when the host can tell it.       |

`appTheme` is there so a plugin can start its agent in the matching theme through whatever per-launch mechanism the agent has, such as a settings flag. It is a snapshot: a later theme change does not reach a running agent. It is absent on hosts that predate it, and when the host cannot tell the theme (a launch with no client theme while the stored preference is `system`), so treat absent as "leave the agent's own theme alone".

### The descriptor

`command` and `args` are the entire mandatory surface. `args` is an argv array and is **never** shell-interpreted. String elements may embed `{{sessionId}}`, `{{port}}`, and `{{workspace}}`; the host resolves them, so a plugin declares shape and never learns a real port or mints a session id.

```ts
interface AgentLaunchDescriptor {
  schemaVersion: 1;
  kind: "agent-launch";
  command: string;
  args: string[];
  env?: Record<string, string>; // additive, after the host strips its internal keys
  cwd?: string; // defaults to the bench workspace
  initialPrompt?: { mode: "argv-positional"; maxLength?: number };
  capabilities?: AgentCapabilities;
}
```

### Declared capabilities

Everything else the launch needs is an optional declared capability, and **absence is first-class**. An agent that declares none launches as a plain terminal session; nothing in the host requires any capability to exist.

| Capability         | Declares                                                                            | If absent                                                  |
| ------------------ | ----------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `initialPrompt`    | How jig content reaches the agent: `argv-positional`, with an optional `maxLength`. | No jig content is injected; the session launches normally. |
| `workspaceWrites`  | Files to write in the bench workspace, as ordered ops.                              | No workspace file is touched.                              |
| `notification`     | How the agent signals the host (`http-hook`, `spawned-notifier`, `file-notifier`).  | Nothing is wired; quiescence detection only.               |
| `versionProbe`     | The probe args, the semver floor, and the tested ceiling.                           | No version gate; the launch proceeds.                      |
| `waitingDetection` | `hook-driven` (with a quiescence fallback) or `quiescence-only`.                    | 8000ms if hook-wired, else the generic 2000ms.             |
| `permissions`      | How the agent realises each permission posture, and whether it honours rules.       | No permission controls render; nothing is injected.        |

`initialPrompt` sits on the descriptor itself rather than under `capabilities`, but it behaves exactly like one: the host injects jig content only when you declare it, and only in the way you declare. With `argv-positional` the resolved jig is appended as the final positional argument, after your own `args` and after any posture binding's. Your `maxLength` is capped by the host's own 100,000-character ceiling, so you can ask for a shorter prompt than the host would allow and never a longer one. Declare nothing and a jig-driven launch still succeeds: the agent starts with no prompt at all, and the host neither claims the jig was injected nor writes it into the PTY after startup.

The permissions model has two axes: a universal `posture` (`read-only`, `guarded`, `auto-edit`, `full-auto`) every agent plugin maps to its native mechanism, and optional fine-grained `allow` / `ask` / `deny` rules honoured only by plugins that declare the `rules` capability. Rule strings are opaque to the host: it stores, unions, and injects them, and never parses them.

The host layers the project's stored model onto the effective config as `config.permissions`, above all four configuration layers, so `translateLaunch` reads it like any other config field:

```ts
// config.permissions, as the host supplies it
{ posture?: AgentPosture; rules: { allow: string[]; ask: string[]; deny: string[] } }
```

A plugin that carries rules turns them into `WorkspaceWriteSpec` ops (`unionArray` rather than `set`, so entries the user or the agent itself put in the file survive) and declares:

```ts
permissions: {
  postures: { "read-only": { args: [...] }, /* ... */ },
  rules: { carrier: "workspace-write", resync: true },
}
```

`resync: true` is the plugin's statement that those writes are safe to re-apply to an already-created bench workspace, which is what `POST /api/projects/:projectId/permissions/resync` dispatches through. A plugin that declares no `rules` key gets no rules editor in the UI and is skipped by re-sync; declaring `rules` with `resync: false` keeps the editor but not the re-sync control. A plugin that carries rules but not every tier of them declares that on its manifest instead, with [`agentPermissionRuleTiers`](#which-permission-rule-tiers-you-carry), and the host then sends the model as stored while the screen offers only the tiers it can reach. Path-escaping patterns in the access-granting groups never reach a plugin: the host rejects an `allow` or `ask` entry naming a path outside the bench workspace when it is stored, and filters any survivors before the model is handed over. `deny` entries are subtractive, so they are passed through as written and a plugin must not assume every rule string it receives is workspace-relative.

### Notification wiring

`capabilities.notification` is how your agent tells the host it is done, rather than leaving the host to infer it from an idle terminal. Three shapes, and the host executes all of them:

```ts
// The agent can POST for itself, and already knows the host's session id.
capabilities: {
  notification: {
    kind: "http-hook",
    event: "waiting",
    carrier: { workspaceWrite: { /* registers the hook in the agent's own settings file */ } },
    correlation: { field: "session_id", source: "agent-native" },
  },
}

// The agent cannot POST, but spawns a configured program when a turn ends.
capabilities: {
  notification: {
    kind: "spawned-notifier",
    event: "turn-complete",
    carrier: { args: ["-c", 'notify=["roubo-notify","{{sessionId}}"]'] },
    payload: "json-arg",
    correlation: { source: "template", template: "{{sessionId}}" },
  },
}

// The agent reads its hook from a workspace file, runs the hook command through
// a shell when a turn ends, and writes the event to that command's stdin.
capabilities: {
  notification: {
    kind: "file-notifier",
    event: "turn-complete",
    carrier: {
      workspaceWrite: {
        relPath: ".agent/hooks.json",
        format: "json",
        ops: [
          {
            op: "upsertArray",
            path: "hooks.stop",
            value: { command: "{{notifierCommand}}" },
            match: { key: "command", contains: "{{notifier}}" },
          },
        ],
      },
      args: ["roubo-notify", "{{sessionId}}"],
    },
    payload: "json-stdin",
    correlation: { source: "template", template: "{{sessionId}}" },
  },
}
```

Choose the shape from how your agent runs a hook, not from which agent it is:

- Declare `http-hook` when the agent can make the HTTP request itself and already quotes back the session id the host gave it.
- Declare `spawned-notifier` when the agent cannot make the request but runs a program you register on its command line when a turn ends, and passes the event as an argument.
- Declare `file-notifier` when the agent reads its hook from a file in the workspace, runs the hook's command through a shell, and delivers the event on that command's standard input.

With `http-hook` the registration rides a workspace write and the correlation is `agent-native`: the agent quotes back the session id the host already gave it, so there is nothing else to track.

With `spawned-notifier` the registration rides argv, and the host supplies the program. It writes `roubo-notify` into `~/.roubo/bin` at launch with its own endpoint baked in (nothing can read the port at runtime, because the host strips it from every child environment), leads the agent's `PATH` with that directory so a bare `roubo-notify` in your carrier resolves, and appends your `carrier.args` to argv. Your `correlation.template` is resolved through the same substitution, in the same context, as those args, so the token the program is invoked with is exactly the one the host registered. Declare something session-derived: a constant is guessable, and the host refuses a token another live session already owns rather than let two agents share one. `payload: "json-arg"` states what every such agent does, which is to append the event JSON as one final argument; the host forwards it and does not read it.

With `file-notifier` the registration rides a workspace write, as it does for `http-hook`, and the host installs the same `roubo-notify` program, leads `PATH` with its directory, and resolves `{{notifier}}`, as it does for `spawned-notifier`. What differs is how the invocation reaches the agent. An agent that reads its hook from a file has no argv array to fill: it runs the hook's command string through a shell. So the host resolves each element of `carrier.args`, shell-quotes it, joins the results with single spaces, and substitutes that one string for `{{notifierCommand}}` wherever your carrier write declares it. An element made only of characters no shell treats specially passes through bare; anything else is single-quoted, so a workspace path with a space in it stays one word and nothing a template resolves to can start a second command. The carrier contributes nothing to argv. `correlation` is the same `template` shape as `spawned-notifier`'s and is resolved in the same context as `carrier.args`, so the token in the registered command is the one the host looks up. `payload: "json-stdin"` states that the agent writes the event JSON to the command's standard input and appends nothing to its argv. Declare the resolved correlation token as the first argument after the program. The notifier program keeps its side of this contract: invoked with the token as its only argument, it reads the event JSON from standard input and posts the same body to the same endpoint as the argument path. The read is bounded by the same five-second window as the request, so an agent that holds standard input open without sending end of file cannot hang it. If the host cannot install the program, it drops the registration write together with the rest of the wiring, and the session falls back to quiescence.

The program reads its own argv positionally, so declare the carrier to match: the resolved correlation token must be the **first** argument the agent passes it. With two or more arguments the event JSON is the **last**, and anything in between is ignored. With exactly one argument, the token, it reads the event JSON from standard input instead. The argument count alone selects the path, never whether standard input is a terminal. No arguments exits `2`. Nothing validates this at launch, because the invocation is buried inside your agent's own configuration string, so a carrier that puts a flag where the token belongs reports nothing and raises nothing.

In short, the three differ in two places. Registration: `http-hook` and `file-notifier` register through a workspace write, and `spawned-notifier` registers through argv. Payload: `http-hook` posts the event itself, `spawned-notifier` passes it as the last argument (`json-arg`), and `file-notifier` writes it to standard input (`json-stdin`).

Whichever shape you declare, the host raises the same bench notification, and the waiting state clears itself when the session goes on. After a report of your agent, that takes output that goes on for three seconds with no pause of more than 1.5 seconds, because an agent repaints its prompt after its report. So let an agent that works draw something at least once a second. Quiescence stays armed behind all three, on the 8000ms fallback window rather than the generic 2000ms one, because a turn-complete signal never fires for an agent sitting on an approval prompt.

Note the `roubo` range for `file-notifier` too. The variant, and the notifier's standard-input path it relies on, landed in host API **1.6.0**. Neither is a manifest key, so the manifest schema has nothing to reject, but a host below 1.6.0 does not know the variant, so it rejects a descriptor that declares it and the launch fails. Declare `^1.6.0` (or higher) whenever your descriptor can return `file-notifier`, as you would for `choiceProbes`. A host below the floor then refuses the plugin at install time with a message naming the version it needs.

`file-notifier` is optional, like every capability. An existing agent plugin needs no change: one that declares `http-hook`, `spawned-notifier`, or no notification at all keeps the behaviour it has today.

### The version probe and its gate

`capabilities.versionProbe` is how a plugin gets the host to check the installed CLI **before** it spawns anything. The plugin declares; the host spawns, parses, and decides. Plugin code never runs a process.

```ts
capabilities: {
  versionProbe: {
    args: ["--version"], // spawned as command + args, never through a shell
    parse: "semver", // the first X.Y.Z anywhere in the merged output
    minVersion: "2.1.111", // inclusive floor; below it the launch is blocked
    testedCeiling: "2.1.207", // inclusive; above it the launch warns, never blocks
  },
}
```

The host resolves the same binary the launch will spawn (step 9 below), runs the probe with no stdin, kills it if it has not finished within 5s, reads at most 256 KiB of its output, and scans the merged stdout and stderr for the first `X.Y.Z`. A version found in the output counts even when the CLI exits nonzero, and a date-based version such as `2026.09.12-abc123` reads as `2026.09.12` and compares by year, then month, then day. Resolution and the probe spawn both use the PATH the launch will use, so a descriptor that sets `env.PATH` is gated against its own binary rather than a same-named one on the host's PATH. A templated `env.PATH` is resolved first, against the same context the launch itself resolves against, so declaring `{{workspace}}/node_modules/.bin` still gets a real gate. One exception: `command` is resolved only at spawn time, so a `command` still carrying an unresolved `{{...}}` template cannot be probed at all and reports `probe-failed` rather than being gated. The lenient scan is why one probe shape works across agents whose `--version` output looks nothing alike. The result is cached per resolved binary (and, when that resolves to a bare name, per PATH), so repeated launches and the AI Agents screen reuse one spawn.

There are four verdicts:

| Verdict                | When                                                                     | What the host does                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `within-tested-range`  | `minVersion <= v <= testedCeiling`                                       | Launches, silently. No warning is the observable outcome.                                                          |
| `above-tested-ceiling` | `v > testedCeiling`                                                      | Launches, with a non-blocking notice in the session and an amber chip on the plugin card.                          |
| `below-floor`          | `v < minVersion`                                                         | **Refuses**, before anything is spawned and before any workspace write, naming the detected version and the floor. |
| `probe-failed`         | Binary unresolvable, `command` still templated, or output has no version | Launches, with a notice saying the check did not run. A probe that cannot decide never blocks.                     |

Both bounds are inclusive and both are optional, and each must be a bare `major.minor.patch` version: not a range, not `v`-prefixed, and no prerelease or build-metadata suffix. The host compares a bound to the detected version numerically, one dot-separated segment at a time, so anything outside that shape is uncomparable. Such a bound is rejected when the manifest or the descriptor is validated, naming the offending field, rather than silently reading as a floor nothing satisfies. A probe with no `minVersion` can never block, and one with no `testedCeiling` can never warn. The ceiling is deliberately non-blocking, because agent CLIs ship weekly and refusing to run on an unrecognised newer version would age far worse than a warning does. It still earns its keep: when a launch above the ceiling fails, the host attributes the failure to a probably-stale argument map rather than leaving the user guessing.

### When a launch fails

Every way a launch can fail ends in an actionable in-terminal error with the agent's own captured output, never a dead terminal. A PTY has no separate stderr, so the host buffers the merged stream from byte zero and treats the buffer as the error text when the process exits inside the first five seconds.

| Class                   | Detected by                                                                                                  | What the user sees                                                                                                                                                                                                                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `missing-binary`        | The command resolves nowhere, or the child exits nonzero inside 5s with no output, or it exits 127           | "CLI was not found", with every location tried and an install next step: your declared [install step](#how-users-install-and-update-your-agent-cli) when you declare one.                                                                                                                        |
| `below-floor-version`   | The pre-launch probe reads a version below the floor                                                         | The detected version, the required floor, and the update action: your declared [update step](#how-users-install-and-update-your-agent-cli) when you declare one. Nothing was spawned.                                                                                                            |
| `launch-failure`        | Exit inside 5s, nonzero code, and non-empty output, all three                                                | The captured output verbatim, ANSI-stripped, as the error body.                                                                                                                                                                                                                                  |
| `host-install-broken`   | `pty.spawn` itself throws                                                                                    | A Roubo install error. Every spawn fails in this state, so it is not attributed to your plugin. When the host can name the cause (for example a node-pty spawn helper missing its executable bit) the guidance carries the exact fix.                                                            |
| `workspace-unavailable` | The bench's workspace directory does not exist on disk yet (checked before any workspace write or the spawn) | "Could not start: the bench's workspace does not exist yet", telling the user to wait for the bench to finish preparing and retry. This is the same exit-nonzero-no-output shape `missing-binary` detects after the spawn, caught earlier here because the cause is the directory, not your CLI. |

All three signals are required for `launch-failure`, which is what keeps the classifier honest: timing alone would flag a fast clean `--version` exit, an exit code alone would flag a session that dies at six seconds, and nonzero-with-no-output is the exec failure of an unrunnable binary, where the right message is about the binary and not about your flags. A clean exit is never a failure, however fast it was, and a session that outlives the five-second window is a session that ended rather than one that never started.

Each failure offers the recovery actions it declares: **Open plugin settings** (which lands on your plugin's card) and **Retry** (which re-runs the same launch). A plugin needs to do nothing to get any of this; declaring an accurate `versionProbe` is what makes the version classes precise rather than generic.

### Workspace writes are declarative, always

A plugin can never write a bench workspace through the filesystem broker. The broker's allowlist grants a plugin only its own directory plus the paths its manifest declares, and no allowlist entry ever covers a bench workspace. An agent plugin is granted strictly less than an integration plugin: the same v1 host surface (`host.fs.*` confined to its own directory, `host.credentials.*`, `host.fetch`), none of the component broker (`host.process.start` / `run` / `stop` / `status` / `logs`, `host.docker.*`, `host.ports.*`), and no `host.process.spawn` at all. A spawned child process runs under its own confinement rather than inheriting the broker allowlist: `host.process.spawn` pins the child's working directory to the plugin's own directory and rejects a bench-workspace path given as `cwd`, as the executable, or as an argument. Argument scanning is a second barrier, not a guarantee, since it cannot see a path composed inside a string the child itself interprets, so an agent manifest must still declare `processes: false`; anything else is rejected at manifest validation. That leaves a `WorkspaceWriteSpec`, which the host resolves under the bench workspace root and executes, as the only route from the agent contract to a workspace file:

```ts
interface WorkspaceWriteSpec {
  relPath: string; // resolved within the workspace; escapes are rejected
  format: "json" | "text";
  ops: WriteOp[]; // applied in order against the existing file
}

type WriteOp =
  | { op: "unionArray"; path: string; values: string[] }
  | {
      op: "upsertArray";
      path: string;
      value: Record<string, unknown>;
      match: { key: string; contains: string };
    }
  | { op: "set"; path: string; value: unknown }
  | { op: "delete"; path: string };
```

Ops mutate the parsed existing file rather than replacing it, so unknown keys the user (or another tool) put there survive. A `relPath` that escapes the workspace, or an absolute one, aborts the whole batch before anything is written.

`upsertArray` is the merge op for an array of objects, where `unionArray` is the merge op for an array of strings. Use it where your write owns one entry in a list the user also writes to, such as a hook registration. The host keeps every entry `match` does not select, in order, and appends `value` last. `match` selects an entry whose own `key` is a string containing `contains`, so needle the part that identifies your write rather than the whole value: a registration carrying `{{sessionId}}` differs on every launch, while the `{{notifier}}` path inside it does not, and that is what lets the next launch replace its own entry instead of adding a second one. The host tests the value a second time with shell single-quote escaping undone, so a needle still matches inside a value a carrier shell-quoted into a command string, such as a `{{notifier}}` path inside a `{{notifierCommand}}`. A path holding something other than an array is replaced, as it is for `unionArray`.

Note the `roubo` range for `upsertArray`. The op landed in host API **1.7.0**. It is not a manifest key, so the manifest schema has nothing to reject, but a host below 1.7.0 does not know the op, so it rejects the whole descriptor and the launch fails. Declare `^1.7.0` (or higher) whenever your descriptor can return `upsertArray`, as you would for `choiceProbes` or `file-notifier`. A host below the floor then refuses the plugin at install time with a message naming the version it needs.

### The launch pipeline

`POST /api/projects/:projectId/benches/:id/terminals` with an `agentPluginId` opens a PTY session from your descriptor. Two server modules own it: `server/services/agent-launch-pipeline.ts` resolves the configuration and asks your plugin for a descriptor, and `server/services/terminal.ts` (`createAgentSession`) does everything privileged. What happens, in order:

1. **Availability gate.** `resolveAgent` checks installed, then agent-kind, then compatible, then consented, then running. Each blocker is its own status on the route (404 / 400 / 409 / 403 / 503), so a declined consent leaves your plugin inert no matter what its process is doing.
2. **Session id.** The host mints the session id **before** anything else, because you receive it in `context.sessionId`, the descriptor's argv embeds it as `{{sessionId}}`, and an `http-hook` notification carrier writes it into a workspace file. One mint keeps all three pointing at the same real session.
3. **Effective config.** Four shallow overlays, in this order, later layers winning per field: application defaults (`~/.roubo/agents/_global/<pluginId>.yaml`), project overrides (`~/.roubo/agents/<projectId>/<pluginId>.yaml`), the preset, then per-launch overrides. A field a layer does not mention falls through, so it keeps tracking the layer beneath it. The result arrives as both `config` and `context.effectiveConfig`.
4. **`translateLaunch`.** One round trip. Your plugin returns a descriptor; the host validates it against the Zod schema before touching anything.
5. **Version gate.** When the descriptor declares a `versionProbe`, the host probes the CLI here, in the spawn-free half of the launch. Below the floor the launch is refused outright with a structured error; above the ceiling, or on a probe that could not decide, the verdict is carried forward as a non-blocking notice. This step is why "no PTY is spawned for a below-floor launch" is structural rather than incidental.
6. **Template resolution.** `{{sessionId}}`, `{{port}}`, and `{{workspace}}` are resolved through `command`, every element of `args`, every `env` value, `cwd`, and both the `relPath` and the values of every workspace write. `{{port}}` is the port the host is actually listening on. A fourth, `{{notifier}}`, resolves in all the same places, but only for a descriptor whose `capabilities.notification.kind` is `spawned-notifier` or `file-notifier`: it is the absolute path of the program the host installed for that launch, and is left verbatim for every other descriptor. A fifth, `{{notifierCommand}}`, resolves only for a `file-notifier` descriptor, to the shell-quoted, space-joined `carrier.args` (each already resolved), and belongs in that carrier's workspace write. An unrecognised `{{...}}` is left verbatim rather than blanked.
7. **Workspace writes.** Executed core-side, path-validated, and **before** the spawn, so a descriptor that tries to escape the bench workspace aborts the launch with nothing written anywhere rather than leaving a half-configured agent running.
8. **Posture bindings, then the notification carrier.** When the effective config selects a `posture` your descriptor declares a binding for, **both** carriers of that binding are applied: its `args` are appended to argv (after your descriptor's own `args`), and its `workspaceWrites` join the write batch in step 7. Declare whichever carrier your agent uses; a binding is never half-applied. A `spawned-notifier` notification carrier's `args` are appended after those, and a positional initial prompt still comes last of all. An `http-hook` or `file-notifier` carrier adds nothing to argv: its `workspaceWrite` joins the end of the write batch in step 7, after the posture binding's writes.
9. **Command resolution.** A `command` containing a path separator is an explicit path and is spawned exactly as given. A bare name is looked for on the child's `PATH` first, then in the host's well-known install locations for that CLI, so a bare command resolves on installs the server's own `PATH` would miss (a shim under the agent's home directory, or a Dock launch whose `PATH` the server never inherits). A candidate counts only when it is a regular file the host may execute, so a directory or an unchmodded file at one of those locations is skipped rather than spawned and does not shadow a working install further down the list. A command found nowhere fails the launch with an error naming every location tried, before the PTY is opened. The well-known list comes from your manifest's [`agentInstallLocations`](#where-your-agent-cli-installs) when you declare one, and otherwise from a host-side table keyed on the command's base name and frozen at one base name, so an agent that declares nothing and is not that one resolves through `PATH` alone. Keep declaring a bare command, and never hardcode an absolute install path in a descriptor: the manifest is where an install location belongs.
10. **Spawn.** `args` reaches the PTY as an **array**. Nothing joins it into a shell string, so shell metacharacters anywhere in the effective config, including a free-form extra-arguments field, arrive at your agent as literal argv elements. There is no shell, so there is nothing to expand.

The environment the agent inherits is the host environment minus the host-internal keys (`ROUBO_PRODUCTION`, `ROUBO_PORT`), plus a `COLORFGBG` theme hint (`0;15` light, `15;0` dark) when the launch has an `appTheme`, with your descriptor's `env` layered on top. A plain shell session gets the same hint. A descriptor `env` entry for `COLORFGBG` overrides the hint. The layering skips those same keys, so a descriptor can neither reinstate nor observe what the host withholds: declaring one is silently dropped rather than honoured. If you need the port, template `{{port}}`.

The session is labelled from your manifest's `name`, and records the `agentPluginId` that launched it. Nothing in the label path is specific to any one agent.

## Contract methods

All contract methods are optional. If the host calls a method you did not register, the SDK responds with JSON-RPC `MethodNotFound` (-32601). Implement the methods relevant to your integration.

### `listSourceCandidates(): Promise<SourceCandidatesResponse>`

Returns a declarative envelope describing the sources the user can pick (repos, projects, boards, queues) when they configure the integration. The host renders the source-picker UI from this envelope; plugins ship no React. Called by the source picker UI.

```ts
type SourceCandidatesResponse = {
  shape: "multi-list" | "categorized-multi-list" | "searchable-categorized";
  items?: SourceCandidateItem[]; // present iff shape === "multi-list"
  categories?: SourceCandidateCategory[]; // present iff shape === "categorized-multi-list"
  searchableCategories?: SearchableSourceCategory[]; // present iff shape === "searchable-categorized"
  nextCursor?: string | null; // reserved for future pagination; v1 returns undefined
};

type SourceCandidateItem = {
  externalId: string;
  label: string;
  sublabel?: string;
  icon?: "repo" | "project" | "board" | "epic" | "filter";
};

type SourceCandidateCategory = { id: string; label: string; items: SourceCandidateItem[] };

type SearchableSourceCategory = {
  id: "project" | "board" | "filter" | "epic" | "mine";
  label: string;
  icon?: SourceCandidateItem["icon"];
  scopedBy?: "project"; // category is disabled until the named parent selection exists
  options?: { id: string; label: string }[]; // inline modes for synthetic categories like "mine"
};
```

Pick a `shape` by how the upstream's sources are organised:

- `multi-list`: one flat, eagerly-shipped list. Populate `items`.
- `categorized-multi-list`: a handful of fixed groups, all shipped inline. Populate `categories`.
- `searchable-categorized`: the source set is large or remote. Declare which categories exist via `searchableCategories` and ship no items inline; the host fetches each category's items lazily via [`getSourceOptions`](#getsourceoptions-category-scope-search-cursor--promisesourceoptionsresult) as the user searches.

### `listIssues({ sources, cursor, pageSize, filters? }): Promise<{ items, nextCursor }>`

The paginated list endpoint. The host passes `sources` (the per-project source selections, see [ConfiguredSource](#configuredsource)), `cursor` (null on the first page), `pageSize` (defaults to 50, plugin-overridable via `configSchema.pageSize`), plus optional `filters: { labels?, search? }`. Return a page of `NormalizedIssue` plus the cursor the host should pass next, or `null` when there are no more pages.

### `getIssue({ externalId }): Promise<NormalizedIssue>`

Returns the full issue for a single id. Used when the user opens an issue directly.

### `NormalizedIssue`

The shape `listIssues` and `getIssue` return. Normalize your upstream's issue into this:

```ts
type NormalizedIssue = {
  integrationId: string; // the plugin id this issue came from
  externalId: string; // plugin-native id (the key for getIssue/assign/transition)
  externalUrl: string; // canonical web URL for the issue
  title: string;
  body: string | null; // markdown/plain body, or null
  currentState: string; // provider-native state string (e.g. "open", "In Progress")
  allowedTransitions: string[]; // states this issue may move to (see applyTransition)
  assignees: Array<{ externalId: string; displayName: string }>;
  labels: string[];
  issueType: string | null; // provider issue type, powers issue-type→jig mapping
  blocks: string[]; // externalIds this issue blocks
  blockedBy: string[]; // externalIds blocking this issue
  updatedAt: string; // ISO-8601
  raw: unknown; // opaque cache hint, see below
  facetValues?: Record<string, string | string[]>; // host-API 1.1.0+, see below
};
```

`blocks` / `blockedBy` drive the bench dependency graph; `issueType` powers the issue-type-to-jig mapping UI. Leave `assignees`/`labels` as empty arrays (not `null`) when the upstream has none.

### The opaque `raw` field

Every `NormalizedIssue` carries a `raw: unknown` payload that is opaque to the host. Roubo never inspects it; only your plugin reads it back.

- **Lifecycle.** While a bench is active, `raw` for the bench's assigned issue may be persisted to `~/.roubo/state.json` so your plugin can re-hydrate without an extra upstream fetch when Roubo restarts. When the bench is cleared, the whole record (including `raw`) is removed from `state.json`. Nothing else in `state.json` carries `raw`.
- **PII contract (IP-NFR-004).** Plugins MUST NOT put personally identifying information in `raw` unless functionally required. Treat it like a cache hint, not a data sink: upstream ETags, internal IDs, page tokens, transition metadata. Avoid full upstream payloads, free-text bodies, emails, and access tokens. If a field is already on `NormalizedIssue` (assignees, labels, body), it does not also need to live in `raw`.
- The host may reduce or re-evaluate `raw`'s lifetime in a follow-on slug, so do not rely on long-lived persistence.

### `getComments({ externalId }): Promise<NormalizedComment[]>`

Returns the comments on an issue. Optional; if omitted the comments panel is empty.

```ts
type NormalizedComment = {
  externalId: string;
  author: { externalId: string; displayName: string };
  body: string;
  createdAt: string; // ISO-8601
  updatedAt: string; // ISO-8601
};
```

### `getCurrentUser(): Promise<{ externalId, displayName }>`

Called once when the user finishes configuring the integration, to capture their identity on the external system for write-back operations.

### `validateConfig({ config }): Promise<{ ok, errors? }>`

Called when the user clicks **Test connection**. Return `{ ok: true }` on success or `{ ok: false, errors: [{ field?, message, code? }] }` to highlight specific config fields. The optional `code` is a stable discriminator your UI copy can switch on.

### `setActiveConfig({ config }): Promise<{ ok, errors? }>`

Optional. Receives the plugin-wide configuration (e.g. an API instance URL, TLS toggles) before any source-bound RPC runs, so a plugin that holds global config can validate and cache it once. Same result shape as `validateConfig`. Per-project state never flows through here: source selections arrive via `sources` on each source-bound call, so the plugin process holds no per-project state. Plugins with a fixed API host (e.g. github.com) can skip this method entirely.

### `applyTransition({ externalId, transition }): Promise<void>`

Transition an issue's state (e.g. from `open` to `closed`). The valid transitions for an issue are surfaced via `allowedTransitions` on the issue or via `getAvailableTransitions`.

### `assignIssue({ externalId, assigneeExternalId }) / unassignIssue(...): Promise<void>`

Assign or unassign a user. The assignee id matches the `externalId` shape on `NormalizedIssue.assignees`.

### `getAvailableTransitions({ externalId }): Promise<string[]>`

Optional. Useful when allowed transitions depend on the issue's current state or workflow.

### `listIssueTypes({ sources }): Promise<{ id, name }[]>`

Optional. Returns the issue types defined on the external system for the given `sources` (see [ConfiguredSource](#configuredsource)). Powers the issue-type-to-jig mapping UI.

### `listLabels({ sources }): Promise<string[]>`

Optional. Returns the labels available on the external system for the given `sources` (see [ConfiguredSource](#configuredsource)).

### `listStatusCategories(): Promise<string[]>`

Optional. Enumerates the connected instance's status categories. The host uses these as the option list for the Configure dialog's status-category exclusion toggle (the same values that flow back as `excludedStatusCategories`, see [Default integration config](#default-integration-config)). Returned names must be valid wherever your plugin consumes excluded categories (e.g. Jira returns `statusCategory` names usable in JQL). If you omit this method (`MethodNotFound`) or discovery fails, the host falls back to a canonical category set.

### `probeRepoAccess({ repoFullName }): Promise<ProbeRepoAccessResult>`

Optional. Directly probes access to a single source (e.g. `GET /repos/{owner}/{repo}`) so the host can explain why a configured source is missing from `listSourceCandidates`. it distinguishes "no such source" from "access blocked by policy" (e.g. org OAuth App access restrictions) rather than reporting a generic miss.

```ts
type ProbeRepoAccessResult = {
  accessible: boolean;
  status?: number; // underlying HTTP status, forwarded verbatim
  message?: string; // underlying error message, for host classification
};
```

### `getSourceOptions({ category, scope?, search?, cursor? }): Promise<SourceOptionsResult>`

Optional. The lazy, paginated, type-ahead loader behind the `searchable-categorized` source-picker shape (see [`listSourceCandidates`](#listsourcecandidates-promisesourcecandidatesresponse)). The host calls it as the user types and pages within a searchable category. `scope` carries the parent selection a scoped category is confined to (e.g. the Jira project keys a board/filter/epic search lives under); a scoped category with no `scope.project` returns an empty page. `search` is the optional user-typed term (debounced client-side); plugins MAY ignore it. The plugin stays stateless: the parent `scope` is supplied on every call.

```ts
type GetSourceOptionsParams = {
  category: "project" | "board" | "filter" | "epic";
  scope?: { project?: string[] };
  search?: string;
  cursor?: string | null;
};

type SourceOptionsResult = {
  items: SourceCandidateItem[]; // same shape as listSourceCandidates items
  nextCursor: string | null; // opaque token, or null when the set is exhausted
};
```

### `getConnectionStatus(): Promise<ConnectionStatus>` (host-API 1.1.0+)

Optional. Returns the plugin's self-reported connectivity. The host calls this to render the Settings > Plugins status chip without paying a full `listIssues` round-trip.

```ts
type ConnectionStatus = {
  state: "connected" | "disconnected" | "auth-problem" | "errored";
  detail?: string;
  checkedAt: string; // ISO-8601
  // Present on `connected` when the plugin can cheaply resolve the authenticated
  // account (e.g. from the same GET /user probe). The host forwards it to the
  // UI's "Connected as <login>" label; omit it otherwise.
  account?: { login: string };
};
```

```js
async getConnectionStatus() {
  const token = await host.credentials.get("api-token");
  if (!token) {
    return { state: "auth-problem", detail: "No token stored", checkedAt: new Date().toISOString() };
  }
  const res = await host.fetch("https://api.example.com/me", {
    headers: { authorization: `Bearer ${token}` },
  });
  if (res.status === 401) {
    return { state: "auth-problem", detail: "Token rejected", checkedAt: new Date().toISOString() };
  }
  if (res.status >= 500) {
    return { state: "errored", detail: `Upstream ${res.status}`, checkedAt: new Date().toISOString() };
  }
  return { state: "connected", checkedAt: new Date().toISOString() };
}
```

If you omit this method, the host catches the resulting `MethodNotFound` and falls back to calling `validateConfig`, inferring `connected` vs `auth-problem` from its result. Plugins built against host-API 1.0.0 keep working without changes.

### `probeAlertCategories({ sources, enabledCategories, timeoutMsPerProbe? }): Promise<ProbeAlertCategoriesResult>`

Optional. Probes each requested alert-category endpoint for a sample source and returns one report per category. The host invokes it as part of **Test connection** and renders one result-strip row per report. A throw or `MethodNotFound` is treated as "no per-category data" and never fails the overall test.

```ts
type ProbeAlertCategory = "code-scanning" | "secret-scanning" | "dependabot";

type ProbeAlertCategoriesParams = {
  sources: ConfiguredSource[]; // plugin samples a target (typically the first repo)
  enabledCategories: ProbeAlertCategory[]; // never empty
  timeoutMsPerProbe?: number; // host hint; defaults to 5000ms when omitted
};

type ProbeAlertCategoriesResult = {
  reports: Array<{
    category: ProbeAlertCategory;
    status: "ok" | "scope-missing" | "not-enabled" | "timed-out" | "error";
    detail?: string;
    httpStatus?: number;
  }>;
};
```

Status semantics: `ok` (HTTP 2xx), `scope-missing` (token lacks the scope, 401/403), `not-enabled` (feature off for the repo, 404/410/451), `timed-out` (exceeded the per-probe cap; rendered amber, does not fail the test), `error` (unexpected status or non-timeout throw). If none of `sources` are probeable, return an `error` row per requested category.

### `filterFacets(): Promise<FilterFacet[]>` (host-API 1.1.0+)

Optional. Declares the filter facets the core cut-list UI should render for this plugin. Core renders generic filter controls from the descriptors; you populate the per-issue values via the new `facetValues` field on `NormalizedIssue`.

```ts
type FilterFacet = {
  id: string;
  label: string;
  type: "enum" | "enum-async" | "multi-enum";
  options?: FilterFacetOption[];
};

type FilterFacetOption = {
  value: string;
  label: string;
};
```

Pick a `type` based on how big and stable the option set is:

- `enum`: small, stable set; ship `options` inline. Recommended only when you expect the option set to stay under roughly 100 items.
- `enum-async`: set is large or remote; omit `options` and implement `getFacetOptions` (below). The host asks for the options when the cut list loads, so that the filter can show them at once, and again when the user opens the filter with options older than 5 minutes.
- `multi-enum`: multi-select variant of `enum`.

```js
async filterFacets() {
  return [
    { id: "milestone", label: "Milestone", type: "enum-async" },
  ];
}
```

If you omit this method, the host falls back to a fixed common-facet set (Status, Label, Assignee, Type). Plugins built against host-API 1.0.0 keep working without changes.

### `getFacetOptions({ facetId, sources, search? }): Promise<FilterFacetOption[]>` (host-API 1.1.0+)

Optional. Gives the options of each facet you declared with `type: "enum-async"`. The host does not wait for the user to open the filter: it calls this for each such facet as soon as it has the descriptors from `filterFacets`, which is when the cut list loads. It keeps the answer for 5 minutes, and calls this again when the user opens the filter after that. So keep the call cheap. `search` is the optional user-typed prefix/substring (apply it server-side if your upstream supports it, otherwise filter the full set yourself).

`sources` is the same `ConfiguredSource[]` shape the rest of the source-bound RPCs receive, so the plugin stays stateless across projects.

```js
async getFacetOptions({ facetId, sources, search }) {
  if (facetId !== "milestone") return [];
  const titles = await fetchMilestones(sources[0].externalId);
  const options = titles.map((title) => ({ value: title, label: title }));
  if (!search) return options;
  const needle = search.toLowerCase();
  return options.filter((o) => o.label.toLowerCase().includes(needle));
}
```

If you omit this method, the host resolves to an empty option list rather than surfacing `MethodNotFound`; the dropdown stays empty. Plugins built against host-API 1.0.0 keep working without changes.

### Per-issue facet values (host-API 1.1.0+)

`NormalizedIssue` gains an optional `facetValues?: Record<string, string | string[]>` field. When you declare facets via `filterFacets`, populate this map on each issue with values keyed by the facet `id`. Core filters the cut list on these values.

```js
async listIssues({ sources, cursor, pageSize }) {
  // ... fetch a page from your API ...
  return {
    items: page.items.map((upstream) => ({
      // ... other NormalizedIssue fields ...
      facetValues: {
        milestone: upstream.milestone?.title ?? "",
      },
    })),
    nextCursor: page.nextCursor ?? null,
  };
}
```

Plugins built against host-API 1.0.0 omit this field; core treats absence as an empty map.

## Source-bound calls

`listIssues`, `listIssueTypes`, and `listLabels` are source-bound: the host passes the per-project source selections on every call, so the plugin process never holds per-project state.

### `ConfiguredSource`

```ts
type ConfiguredSource = {
  // Plugin-defined source kind, e.g. `"repo"` or `"project"` for the GitHub plugins.
  kind: string;
  // Plugin-native id for that source, e.g. `"owner/repo"` or `"owner/#42"`.
  externalId: string;

  // Jira self-hosted only (ignored by other plugin families):
  project?: string; // the project key this source is scoped to
  boardMode?: "active-sprint" | "whole-board"; // for a `board` source
  mineScope?: "in-project" | "anywhere"; // for the synthetic "assigned to me" source

  // github.com / GHE only (ignored by other plugin families): per-source toggles
  // for the GitHub Advanced Security alert categories surfaced as security-* issue
  // types. Default false on each.
  includeCodeQLAlerts?: boolean;
  includeSecretScanningAlerts?: boolean;
  includeDependabotAlerts?: boolean;
};
```

The host derives `sources` per request from the project's `roubo.yaml` integration block. The core `{ kind, externalId }` pair is all most plugins read; the optional fields are namespaced to the GitHub and Jira families and safely ignored by everyone else.

## Pagination

`listIssues` is the only paginated method. The shape is:

```ts
type ListIssuesParams = {
  sources: ConfiguredSource[];
  cursor: string | null;
  pageSize: number;
  filters?: { labels?: string[]; search?: string };
  // Status exclusion the host resolved from the three-layer merge (plugin
  // defaultIntegrationConfig < per-project < per-source). Apply it in your query
  // so excluded issues never occupy a page. `excludedStatusCategories` is the
  // category-first default (e.g. ["Done"]); `excludedStatuses` is the status-name
  // fallback for instances whose query language lacks status categories. A plugin
  // that does not filter server-side ignores both.
  excludedStatusCategories?: string[];
  excludedStatuses?: string[];
};

type ListIssuesResult = {
  items: NormalizedIssue[];
  nextCursor: string | null;
  // Optional. Non-fatal per-source/per-category fetch problems (e.g. a missing
  // GitHub Advanced Security scope) surfaced as chips without failing the pull.
  // A warning clears on the next successful page-1 result that omits it.
  warnings?: ListIssuesWarning[];
  // Optional. Count of issues dropped in-query by the status exclusion above, so
  // the cut list can show "N filtered out by status". The host sums it across
  // pages; absence means "unknown".
  excludedCount?: number;
};

type ListIssuesWarning = {
  category: "code-scanning" | "secret-scanning" | "dependabot" | string;
  sourceExternalId: string;
  cause: string;
  code?:
    | "missing-scope"
    | "scope-unverifiable"
    | "feature-disabled"
    | "insufficient-permission"
    | "not-found"
    | "rate-limited"
    | "unknown";
  detail?: { status?: number; code?: string; missingScope?: string };
};
```

- The first call has `cursor: null`.
- Return the cursor your API uses for the next page, or `null` to signal the end.
- The host detects non-progressing cursors. If your plugin returns the same `nextCursor` twice in a row, the host stops paging and surfaces a note to the user. Make sure each cursor moves forward.

`pageSize` defaults to 50 (see IP-FR-022). Expose `pageSize` in your `configSchema` if the upstream API has its own minimums or maximums.

## Host helpers

All helpers are accessible via the top-level `host` export. Calling them before `definePlugin` runs throws an explanatory error.

### `host.fetch(url, init?): Promise<FetchResult>`

Performs an HTTP request through the host. Allowlist enforcement happens on the host before the request is dispatched. Out-of-allowlist URLs reject with a `network-denied` error (see [Error shape](#error-shape)).

The host follows redirects itself, up to 20 of them, and checks each one as it checks the first URL. A redirect to a host outside the allowlist, or to a URL that is not `http` or `https`, rejects with `network-denied`, and the host does not request it. So does a redirect to a URL that does not parse, and the 21st redirect of a chain: read `data.reason` to tell them apart. So list each host that an endpoint redirects to. For an integration plugin with a configured instance, the first URL and each redirect must also stay on the host and port of that instance, whatever `network.hosts` lists. A redirect to another origin does not carry the `Authorization`, `Cookie` or `Proxy-Authorization` header of the request.

`init` accepts `{ method?, headers?, body?, allowSelfSignedTls? }`. `body` is a string (JSON, form-encoded, or plain text). Binary request bodies are not supported. `allowSelfSignedTls` (default `false`) opts this single request into a TLS agent with `rejectUnauthorized: false`; the flag is scoped to the call and does not mutate global Node TLS state. Reserve it for self-hosted integrations against test endpoints.

`FetchResult` is `{ status, headers, body }`. Response headers are passed through verbatim (including `set-cookie` as an array, and `etag`, `retry-after`, `x-ratelimit-*` exposed for your own caching and backoff). `body` is the response text. `host.fetch` currently supports textual content types only (`text/*`, `application/json`, XML, form-encoded); non-textual responses reject with an `unsupported-response` error.

### `host.credentials.get(slot): Promise<string | null>`

Reads from the OS keyring (macOS Keychain on Darwin, libsecret on Linux). Returns `null` if no value is stored. The user enters the value in the integration config dialog; you never see it in plaintext at rest on disk.

### `host.credentials.set(slot, value): Promise<void>`

Writes to the OS keyring. Slot must be declared with `scope: read-write` in the manifest.

### `host.logger.info(payload) / warn / error`

Fire-and-forget structured logs. `payload` is either a string or `{ message, data? }`. The host writes one line per call to the plugin's `current.log` file, visible in the **View logs** dialog. Use this for things you want the user to be able to inspect when debugging your plugin.

## Error shape

Every error the host throws is a JSON-RPC `ResponseError` with a numeric `code` and a structured `data` discriminator. The SDK forwards these directly, so contract code can:

```js
try {
  await host.fetch("https://blocked.example.com/x");
} catch (err) {
  if (err.data?.code === "network-denied") {
    // user has not allowlisted this host; surface a clear message via host.logger.error
  }
}
```

Discriminators:

| `data.code`            | Source               | Meaning                                                                                                                                                                         |
| ---------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `permission-denied`    | `host.credentials.*` | Slot not declared in the manifest, or scope is read-only on a `set`                                                                                                             |
| `network-denied`       | `host.fetch`         | Host not in `permissions.network.hosts` or not the configured instance host, URL was invalid, or a redirect led outside those hosts, to an invalid URL, or past the limit of 20 |
| `unsupported-response` | `host.fetch`         | Response content type is not textual; `data.contentType` carries the rejected type                                                                                              |
| `invalid-params`       | All host RPCs        | Required parameter missing or wrong type                                                                                                                                        |
| `internal-error`       | All host RPCs        | Underlying call (keyring, network) failed; `message` carries the cause                                                                                                          |

Errors are also written to the plugin's log with a stable identifier of the form `<pluginId>.<methodName>` (for example `example.host.credentials.get`). This is the line your error banner should reference when something goes wrong.

Contract method errors thrown from your code propagate as JSON-RPC errors with whatever message you threw. The host surfaces them to the UI and writes them to the log.

## User-facing strings

Every user-facing string a plugin or first-party component renders, status labels, button copy, modal headings, error fallbacks, alert category names, lives in a typed key map at the top of the consuming module. The host has no `t(key)` runtime; the pattern is convention, not framework. It exists so a future localization pass can swap copy without touching JSX (IP-NFR-025).

The convention, taken directly from `client/src/components/settings/plugins/ConnectionStatusPill.tsx`:

```ts
const LABELS: Record<ConnectionState, string> = {
  connected: "Connected",
  disconnected: "Not connected",
  "auth-problem": "Sign in again",
  errored: "Error",
  disabled: "Disabled",
};

// ...
<span>{LABELS[state]}</span>
```

Rules of thumb:

- Declare a module-scope constant (`LABELS`, `STRINGS`, `BUTTON_LABELS`, name it for the role). One constant per role keeps the file scannable.
- Type it `Record<KeyUnion, string>` when keys map to an enum (reuse the union from `@roubo/shared` where one exists), or `Record<string, string>` for free-form copy slots.
- For strings that splice in runtime values (plugin name, count, timestamp), expose a small format function on the same constant, mirroring `formatTimestamp` in `ConnectionStatusPill.tsx`. The templating tokens stay inside the constant; the JSX calls the function.
- Treat error-fallback strings (`errorMessage(err, fallback)`) as user-visible. Put the fallback in the same map.
- No em dashes (U+2014) in any user-facing copy. The project lint enforces it. En dashes (`–`) are fine for numeric ranges only.

`npm run lint:string-keys` enforces this rule (IP-TC-155) for the integration-plugin components that its list names. It fails on inline English in JSX text, and in `aria-label`, `title` and the other attributes that the user sees or hears. Add a new component to the list in `scripts/plugin-string-keys-guard.mjs`.

## Trust boundaries

The plugin host model is cooperative, not adversarial. A plugin runs as a Node child process with the same OS permissions as Roubo itself; the SDK helpers enforce the manifest declarations, but a plugin that ignores the SDK and reaches for Node APIs directly is not blocked. A container, where Roubo uses one, limits what it reaches (see [Isolation threat model](#isolation-threat-model-component-plugins)).

What this means in practice:

- The **install-time contract** is the manifest. The user reviews `network.hosts`, `credentials.slots`, and the source URL before enabling the plugin.
- The **runtime enforcement** is at the host RPC boundary. `host.fetch` honours the network allowlist; `host.credentials.*` honours the slot scopes. Denials are logged with the `<pluginId>.<methodName>` identifier so the user can trace what happened.
- The user vets the source. First-party plugins come from Roubo's own catalog; third-party plugins are something the user chose to install from a URL they recognised.

When you build a plugin, treat the manifest as the documented surface area. Anything you do via the SDK is what the user accepted; anything you do behind the SDK's back is on you.

## Isolation threat model (component plugins)

Component plugins run under a two-tier model: an always-on broker floor plus an OS-isolation tier that depends on what the host can run. The OS-isolation tier applies to every kind of plugin. The delivered guarantee is scoped deliberately, so state it precisely rather than over-claim.

- **The broker floor is unconditional.** Every privileged operation (process spawn, compose up/down, port allocation) funnels through the single host broker, which denies any call outside the plugin's declared permission categories and audit-logs it. This contains accidental damage, honest-but-buggy plugins, and casual abuse on every host, with no container engine, VM, or OS sandbox required. It is the floor: it is always present.
- **The broker floor does not resist a determined attacker.** A plugin that ignores the SDK and reaches for native Node APIs (raw sockets, `child_process`, `fs`) directly inside its process bypasses the broker. There is no `host.network.*` broker method, so an undeclared outbound connection cannot be stopped at the broker at all. Closing that gap is the job of the OS-isolation tier, not the floor.
- **The OS-isolation tier is capability-gated.** The design has three runtimes, highest-first: a Virtualization.framework per-plugin VM, then the Apple `container` framework, then a Docker container-per-plugin. Only the Docker one is built. Runtimes are probed, never assumed; a host with none keeps the broker floor, so Docker is never a requirement.
- **When the tier is active, undeclared egress is blocked at the OS layer.** When a plugin declares no `permissions.network.hosts`, the sandbox denies all outbound traffic at the OS boundary (for the Docker rung, `docker run --network none`), so a direct outbound connection the plugin never declared cannot leave the boundary. When hosts are declared, a filter in the container lets only the addresses of those through, and the plugin runs as a user that cannot change the filter.
- **When the tier is active, the container gets only the plugin's own declared environment, never the host's.** A plugin process never reads `process.env`: credentials arrive through `host.credentials.get(slot)` and outbound requests through `host.fetch`, so the only environment the container needs is the two host-set identity variables, `ROUBO_PLUGIN_ID` and `ROUBO_HOST_API_VERSION`. The host's own environment, including whatever credentials the launching shell holds, stays scoped to the `docker` CLI process that needs it to reach the daemon, and is never forwarded into the container.
- **The tier does not audit a blocked attempt yet.** The audit log has a place for one, a `denied` outcome with `source: "sandbox"`, but no runtime writes it. The log holds only the calls that go through the broker, allowed or denied.

**Current status (read this before relying on the tier).** Roubo chooses at each start of a plugin. It runs the plugin in a Docker container when the `docker` command is on its `PATH` and the Docker daemon answers. The user sets nothing for this. A plugin runs without a container, on the broker floor only, in these cases:

- There is no `docker` command on the `PATH` of Roubo, or no daemon answers at `DOCKER_HOST` or at the default socket. Roubo does not read a Docker context.
- The Mac has Apple silicon and the Apple `container` command. Roubo then selects that runtime, which is not built yet, and does not use Docker.
- On macOS, the plugins folder was set to a place under `/Applications`, which Docker Desktop does not share by default. The plugin has a notice that says so.
- The image is not there, and Roubo cannot pull it (`node:24-slim`, for a plugin with no hosts) or build it (`roubo-plugin-egress:node24`, for a plugin that declares hosts). The log of the plugin says so.
- The `docker` command does not start. The log of the plugin says so.
- Roubo runs with `ROUBO_E2E=1`.

A container that starts and then exits is not one of these cases. Roubo takes that exit as a crash of the plugin, and starts it again in a container until its restart budget is used.

In a container, a plugin that declares no hosts has no network. For a plugin that declares hosts, the filter blocks a direct connection to each other address, with IPv4 and with IPv6. It also blocks one to a host that matches only a wildcard, such as `*.example.com` or `**`: reach it through `host.fetch`, which runs in Roubo and not in the container.

A plugin that declares hosts runs as the owner of its folder, or as the user `node` when root owns it. When root owns the folder and `node` cannot read all of it, the plugin runs from a copy in the container. The plugin has no Linux capability, and `HOME` is `/tmp`. Its user can have no name in the image, and `os.userInfo()` then throws. The filter has limits:

- It works on addresses. A host that shares an address with a declared one can be reached too.
- It trusts DNS. The one who controls the name of a declared host chooses the addresses that the filter opens, also private ones.
- The nameserver of the container answers each question, so a name in a question can carry data out.
- When the system refuses to set up the filter, the plugin runs without it.

In one line: **accidental damage, honest plugins, and casual abuse are contained unconditionally at the broker; resistance to a determined attacker is the job of the OS-isolation tier, which is active only for a plugin that runs in a container. For a plugin that declares hosts, its limit on the network has the limits above, and nothing of this is claimed for the broker-only floor.**
