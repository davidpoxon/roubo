# API Reference

Roubo exposes every bench operation as a JSON REST API. The same routes power the in-app UI, GitHub-bot automation, and any external tool (AI coding agent, script, IDE plugin) that wants to drive a bench programmatically.

This document is the authoritative reference for the integration surface. Routes not listed here exist for internal use and may change without notice.

> **Stability.** Roubo is pre-1.0. Endpoint paths and JSON shapes documented here are stable enough to build against, but expect additions and the occasional breaking rename before 1.0. Watch [releases](https://github.com/davidpoxon/roubo/releases) for migration notes.

## Connection

Roubo runs as a local Electron app or a local Node server. In both modes the API listens on the two loopback addresses, **`127.0.0.1`** and **`::1`**, with the same port (it does not bind a network interface), so it is reachable from the same machine and only the same machine. `localhost` reaches it whichever of the two addresses the name gives first. On a machine with no IPv6 loopback address it listens on `127.0.0.1` alone. When another program holds a fixed port on one of the two addresses, Roubo does not start, and the error names the port and the address.

| Mode             | Base URL                |
| ---------------- | ----------------------- |
| Production / app | `http://localhost:3333` |
| `npm run dev`    | `http://localhost:3335` |

CORS is open (`Access-Control-Allow-Origin: *`); any browser-based tool on the same machine can call the API directly. Request bodies must be JSON with `Content-Type: application/json`. The JSON body limit is **210 KB**, except on `POST /api/hooks/delivery-event`, whose limit is **2 MB** so a full batch of 1,000 delivery events fits.

## Authentication

There is **no authentication on bench, project, component, or tool routes**. The security model is "localhost is trusted." If you are running Roubo on a multi-user machine, treat the API as you would any other unauthenticated local service.

The only endpoints that involve a credential are the integration-backed routes (issues and sources). The integration plugin reads its own credential, for GitHub the token that **Connect GitHub** saves in the OS keychain (see [Integrations](./integrations.md#github)). The host does not read a `GITHUB_TOKEN` environment variable. External callers using `curl` typically do not need to touch these.

## Error model

Errors are JSON. A typical error response looks like:

```json
{
  "error": "Project 'roubo' is already registered",
  "code": "DUPLICATE"
}
```

The `code` field is present for known, classified errors. The status code is set as follows:

| Status | Meaning                                                      | Common `code` values                                                                                              |
| ------ | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `400`  | Validation failure or invalid state for the requested action | `INVALID_CONFIG`, `NO_CONFIG`, untyped errors                                                                     |
| `404`  | Referenced resource does not exist                           | `NOT_FOUND`, `PROJECT_NOT_FOUND`, `CONTAINER_NOT_FOUND`                                                           |
| `409`  | Conflict that the client can resolve                         | `DUPLICATE`, `PORT_CONFLICT`, `HAS_BENCHES`, `HAS_LEFT_OUT_BENCHES`, `NO_BENCHES`, `INVALID_STATE`, `bench-dirty` |
| `500`  | Unhandled server error                                       | (no code)                                                                                                         |

Some endpoints return additional fields alongside `error` and `code`:

- `bench-dirty` (`DELETE /api/projects/:id/benches/:id?removeWorkspace=true` against a worktree with uncommitted work) includes `reasons: DirtyReason[]`. Pass `&force=true` to override.
- `validate-config` returns `{ valid, errors, portConflicts }` with structured `fieldErrors` and `portConflicts` arrays.

## Core types

The full TypeScript definitions live in [`shared/types.ts`](../shared/types.ts) (consumed by both server and client as `@roubo/shared`). The most relevant shapes for an integrator:

### `Bench`

```ts
{
  id: number;                            // 1..benches.max
  projectId: string;                     // the registered project's name
  branch: string;                        // git branch the worktree is pinned to
  workspacePath: string;                 // absolute path to the worktree on disk
  status: "idle" | "preparing" | "active" | "error" | "clearing";
  ports: Record<string, number>;         // component name -> allocated port
  components: Record<string, ComponentStatus>;
  createdAt: string;                     // ISO timestamp
  error?: string;
  provisioningSteps: ProvisioningStep[];
  teardownSteps: ProvisioningStep[];
  // ... optional fields for jig tracking, etc.
}
```

### `ComponentStatus`

```ts
{
  name: string;
  status: "stopped" | "starting" | "running" | "error" | "stopping" | "completed";
  pid?: number;
  containerId?: string;
  error?: string;
  startedAt?: string;
  url?: string;                          // runtime-reported access URL, http(s) only
  setupComplete: boolean;
}
```

### `RegisteredProject`

```ts
{
  id: string;                            // project.name from roubo.yaml
  repoPath: string;                      // absolute path to the project repo
  config?: RouboConfig;                  // parsed and validated roubo.yaml
  configValid: boolean;
  configError?: string;
  settings: ProjectSettings;
}
```

---

## Projects

### List projects

```
GET /api/projects
```

Returns `RegisteredProject[]`.

```bash
curl http://localhost:3333/api/projects
```

### Register a project

```
POST /api/projects
Content-Type: application/json

{ "repoPath": "/absolute/path/to/repo" }
```

Reads `.roubo/roubo.yaml` from `repoPath`, validates it, checks for port conflicts with other registered projects, and adds the project to the registry.

- `201 Created` with `RegisteredProject`
- `400` if `repoPath` is missing or the config is invalid (`code: INVALID_CONFIG` or `NO_CONFIG`)
- `409 DUPLICATE` if a project with the same `project.name` is already registered
- `409 PORT_CONFLICT` if any port base collides with an existing project

```bash
curl -X POST http://localhost:3333/api/projects \
  -H "Content-Type: application/json" \
  -d '{"repoPath": "/Users/me/code/my-app"}'
```

### Unregister a project

```
DELETE /api/projects/:projectId
DELETE /api/projects/:projectId?force=true
```

- `204 No Content` on success
- `404 NOT_FOUND` if no such project
- `409 HAS_BENCHES` if any bench still exists for the project (clear them first). The body carries `benchCount` and `benchIds` for every bench the guard is objecting to: the union of the persisted `state.json` records and the benches still tracked in memory, since a bench that is still being provisioned, or one whose provisioning failed, has no persisted record yet. A client can therefore name what `?force=true` would drop.
- `409 HAS_LEFT_OUT_BENCHES`, also with `?force=true`, if `state.json` has a bench record of the project that is not valid and that the start left out. Roubo cannot tell what such a record holds, so it removes neither the record nor its workspace. The message and the array `leftOut` in the body name each bench. Correct the record, or remove it, and then try again.
- Pass `?force=true` (or `?force=1`) to drop bench state records, and the project's in-memory bench entries (returning their global-cap slots immediately), without clearing benches first. Use this when the project folder is no longer accessible or its `roubo.yaml` can't be loaded, so the normal "clear benches first" flow is unreachable. Before the records are dropped, each bench's workspace and its git admin dir under `.git/worktrees/` are removed, uncommitted changes included, and any in-flight provisioning is stopped first. Bench branches are kept. When the project's repository is missing, the workspaces cannot be removed through git: they stay on disk, the server logs each path, and the unregister still succeeds. Each bench is also stopped before its workspace is removed, as Clear stops it: terminals are closed, the `stop` and `cleanup` hooks of each imperative component plugin called, component processes stopped, and compose projects taken down. When compose down succeeds, the bench's rows leave the resource-ownership ledger. When it fails, the compose project stays in the ledger, so the startup sweep takes it down on the next launch, and only the bench's process rows leave. The sweep does not take down a project whose name a plugin chose: it writes the name and the command that removes it to the server log. Ledger rows carry the project id, so another project's bench with the same id keeps its rows (#1499). These steps are best effort: a failure is logged and does not stop the unregister.

### Get parsed config

```
GET /api/projects/:projectId/config
```

Returns `{ config: RouboConfig, configValid: true }`, or `400` with `{ error, configValid: false }` if the config file failed to parse.

### Inspect a repo without registering

```
POST /api/projects/check-config
{ "repoPath": "..." }
```

Returns a preview object including whether the repo has a `roubo.yaml`, whether it parses, whether it is already registered, and a small `preview` of name/ports/bench cap. Does not modify state. Useful for "is this directory a registerable Roubo project?" UI flows.

### Validate a config object in-memory

```
POST /api/projects/validate-config
{ "config": { ... }, "currentProjectId": "optional-existing-id" }
```

Returns `{ valid, errors, portConflicts }`. Useful for "preview before save" flows.

---

## Benches

### List benches

```
GET /api/benches                                  # across all projects
GET /api/projects/:projectId/benches              # one project only
```

Either accepts an optional `?issue=N` query that filters to benches assigned to GitHub issue `N`.

Returns `Bench[]`.

### Set up a bench

```
POST /api/projects/:projectId/benches
Content-Type: application/json

{
  "branch": "feat/something",            // optional
  "issueNumber": 123,                    // optional, mutually exclusive with branch-only flow
  "branchConflictResolution": "resume"   // optional, "resume" | "new", used with issueNumber
}
```

Claims the next available bench number, allocates ports, creates the git worktree, initialises submodules (for meta-repos), and runs `benches.setup` if defined. **Does not start the bench.**

`branch` is validated against `/^[a-zA-Z0-9][a-zA-Z0-9/_.-]*$/`. Omitting `branch` cuts the worktree from the project's default branch.

A request that creates the bench from an issue starts an agent on it, and may carry `appTheme` (`"light"` or `"dark"`) for that agent's theme hint, exactly as the terminal launch below does. `POST /api/projects/:projectId/benches/:id/assign-issue` accepts the same field.

- `201 Created` with the freshly created `Bench`
- `400` for invalid `branch`
- `404 PROJECT_NOT_FOUND` if `:projectId` is unknown
- `409 NO_BENCHES` if `benches.max` is already reached

```bash
curl -X POST http://localhost:3333/api/projects/my-app/benches \
  -H "Content-Type: application/json" \
  -d '{"branch": "feat/new-thing"}'
```

### Get bench detail

```
GET /api/projects/:projectId/benches/:id
```

Returns the full `Bench`, optionally enriched with GitHub `blockedBy` data if the bench is assigned to an issue and the project has issue-dependency enforcement enabled.

### Clear a bench

```
DELETE /api/projects/:projectId/benches/:id?removeWorkspace=true&force=true
```

- `removeWorkspace=true` (default `false`) deletes the git worktree from disk in addition to freeing the bench number.
- `force=true` overrides the dirty-worktree safety check that otherwise blocks workspace removal when uncommitted work is present.

Returns `202 Accepted` with the `Bench`. The teardown runs after the answer: poll until the bench gives `404`. The `stop` and `cleanup` hooks of an imperative component plugin run first, and a hook that fails or hangs does not hold up the rest. Then Roubo stops the processes and takes down the compose projects that it has on record for the bench. A project whose name a plugin chose stays, with a line in the server log, when Roubo cannot tell that all its containers come from a bench. Its volumes alone stay when one of them is in none of its containers. When a step fails, for example because Docker does not run, the bench stays with `status: "error"` and the reason in `error`. Clear it again to retry.

- `404` if no such bench
- `409 bench-dirty` with `reasons: DirtyReason[]` if the worktree has uncommitted work and `force` was not set

### Start all components

```
POST /api/projects/:projectId/benches/:id/start
```

Starts every component in dependency order. Synchronous: returns once the start sequence is initiated.

Returns the updated `Bench`. Poll the bench (or subscribe to SSE) to observe component status transitions.

- `400 INVALID_STATE` while the workspace of a new bench is still being created: wait until the bench leaves `status: "preparing"`. The start of one component gives the same answer.

### Stop all components

```
POST /api/projects/:projectId/benches/:id/stop
```

Stops every component (reverse dependency order). Awaits clean shutdown. Returns the updated `Bench`.

- `500` with the text of Docker in `error` when a container does not stop, for example because Docker does not run. The other components stop. While Docker does not answer, the status of that component can read `stopped`. Stop it again, or clear the bench, once Docker runs.

---

## Components

### Start one component

```
POST /api/projects/:projectId/benches/:id/components/:name/start
```

Useful when one component crashed and you do not want to restart the whole bench.

### Stop one component

```
POST /api/projects/:projectId/benches/:id/components/:name/stop
```

- `500` as for [Stop all components](#stop-all-components).

### Stream-like logs (polling)

```
GET /api/projects/:projectId/benches/:id/components/:name/logs?tail=N
```

Returns `{ logs: string[] }`. `tail` defaults to **200**. Each entry is a line of captured stdout/stderr. There is no SSE stream for logs today; poll if you need a live feed.

### Audit log

```
GET /api/projects/:projectId/benches/:id/audit-log?pluginId=PLUGIN_ID
```

Returns `AuditEntry[]`: the privileged HostComponentBroker calls recorded for this bench, in chronological order. The optional `pluginId` query narrows the result to a single plugin. Each entry is `{ ts, pluginId, benchId, method, params, outcome }`, where `outcome` is `"allowed"` or `"denied"`. The store is in-memory only (it is not persisted to `state.json`), so a bench's log is empty after a server restart and is dropped when the bench is cleared.

---

## Tools

### List tools for a bench

```
GET /api/projects/:projectId/benches/:id/tools
```

Returns `ResolvedTool[]`, with `url`/`command` already template-substituted for the bench. Each tool has an `enabled` flag: `false` until the tool's `requires` component is running or has completed.

A tool of type `agent` is a launch preset, not a quick-open action. It carries a resolved `preset` instead of a `url` or `command`, and its `enabled` flag is `false` when that preset could not be resolved.

### Execute a tool

```
POST /api/projects/:projectId/benches/:id/tools/:index/execute
Content-Type: application/json

{ "userName": "optional, only required by tools that pick a user" }
```

`:index` is the zero-based index of the tool in the project's `tools` array.

Returns `ToolResult` (`{ success, error?, login? }`). `400` if execution failed (response body is still a `ToolResult`).

Agent tools are refused here with a `400`: they launch through terminal session creation, not through this fire-and-forget path.

### List agent tool presets

```
GET /api/projects/:projectId/agent-presets
```

Returns `{ presets: ResolvedAgentPreset[] }`: the built-in presets Roubo ships, then the app-level presets saved under **Settings > Jigs > Agent tools**, then the project's own `type: agent` entries from `roubo.yaml tools:`.

Each preset is resolved on read, never stored resolved. A preset bound to `default` carries `bindsDefaultAgent: true` and resolves to whichever agent is the current default, so changing the default changes this response with nothing to invalidate. A preset that cannot launch carries `unresolved: { reason, message }`, where `reason` is one of `agent-unavailable` (the bound plugin is not installed, consented, compatible, or running), `no-default-agent`, or `invalid-params` (the preset's `params` are not accepted by the bound agent's `configSchema`). A parameter counts as not accepted whether the schema refuses it outright (a bad value, or an unknown key under `additionalProperties: false`) or simply never declares it, since an agent silently ignores a key its schema omits. The message names the preset and, for a bad parameter, the parameter.

A built-in preset does not report `invalid-params` for a parameter it can drop, because it cannot be edited to fix one: it degrades instead, dropping the rejected keys, so its resolved `params` may omit keys the stored preset sets and is not always a faithful copy of them. A violation that names no parameter at all (a whole-object schema rule) leaves nothing to drop, so such a built-in does still report `invalid-params`.

A parameter the agent's schema never **declares** degrades on a wider rule: any preset carrying `bindsDefaultAgent: true` drops such a key rather than reporting `invalid-params`, whatever its source. That mismatch is produced by changing the default agent, not by the preset's author, so a `roubo.yaml` tool that launches today is not disabled by a default it does not control. A preset pinned to a named agent keeps the hard rejection, and a parameter the schema refuses outright (a bad value, or an unknown key under `additionalProperties: false`) keeps the built-in-only rule above.

A preset that degraded either way carries `degraded: { droppedParams, message }`, so a client can detect the drop from the response rather than by diffing the resolved `params` against the stored preset. `droppedParams` lists the dropped keys; `message` names the preset, the resolved agent, and those keys. The field is advisory and separate from `unresolved`: a degraded preset is still launchable, so it never makes a tool `enabled: false`, and the two fields are mutually exclusive.

### List agent tool presets without a project

```
GET /api/agents/presets
```

The app-scoped sibling of the route above, for app-level Settings, which has no project in scope. Same `{ presets: ResolvedAgentPreset[] }` envelope and the same resolution, minus the project layer: built-ins then app-level presets, never a `source: "project"` entry. It exists so an app-level surface can read `degraded` and `unresolved` from the server's resolution instead of re-deriving either.

---

## Jigs

Jigs are sets of agent instructions Roubo can write into the bench workspace. The consumer is whichever AI coding agent the launch resolves to; the format is generic Markdown so any tool can read it.

### List jigs available to a project

```
GET /api/projects/:projectId/jigs
```

Each jig in the payload may carry an `agentPluginId`: the `agent`-kind plugin that jig launches with. It is optional, and absent means the jig follows the application-level default agent (`jigs.defaultAgentPluginId` on `PUT /api/settings`). Jig create and update accept the same field, and an update may send `agentPluginId: null` to clear the binding. It is stored in the jig's Markdown frontmatter, so both app-level and repo-level jigs carry it.

At launch, `POST /api/projects/:projectId/benches/:id/terminals` resolves the agent in that order: an explicit `agentPluginId` in the request first, then the driving jig's binding, then the default agent, and finally the single configured agent when exactly one is available. Every layer is availability-gated, so a binding or a default whose plugin is no longer resolvable falls through to the next layer rather than failing the launch. When no layer names an agent that resolves, the launch is refused with a `409` naming the way out (install an agent plugin from Settings, then AI Agents): there is no built-in agent behind the plugin runtime to fall back to, and no silent downgrade to a plain shell.

A request counts as an agent launch when it carries any of `agentPluginId`, `jigId`, or `command`. The legacy `command` field is retained only as that carrier: it no longer selects a binary, so a request sending it resolves an agent through the order above and is refused with the same `409` when none resolves, rather than opening the shell it used to. Only a request carrying none of the three opens a plain login shell.

The request may also carry `appTheme`, `"light"` or `"dark"`: the theme the client is showing, with a `system` preference already resolved. The host gives the session's environment a `COLORFGBG` hint for it (`0;15` light, `15;0` dark) and, for an agent, passes it to the plugin as the launch context's `appTheme`. Any other value is ignored. Without it the host uses the stored theme when that is `light` or `dark`, and gives no hint when it is `system`. The hint is a snapshot taken at spawn.

How the jig then reaches that agent is the agent's own declared capability (`initialPrompt` on its launch descriptor), not something the host assumes. With `jigs.autoExecute` on, the resolved jig is passed as the agent's initial prompt so it submits on start and the response carries `jigInjected: true`; with it off the jig is written into the session 1500ms after launch without submitting, and the response carries `jigScheduled: true`. An agent that declares no injection capability gets neither: it launches normally, nothing is injected, no post-startup write is scheduled, and the response reports neither flag. `sizeWarning` is about the jig rather than the agent, so it is still reported either way.

The 201 also carries `compatibility` when the pre-launch version probe had something to say: the detected CLI version, the declared window, and a `status` of `above-tested-ceiling` or `probe-failed`. An in-range launch is silent, so the field is absent in the normal case. A launch below the declared floor never reaches a 201 at all: it is refused with a `409` whose body carries a `launchFailure` describing the detected version, the required floor, and the recovery actions. When the agent plugin declares how to update its CLI (the manifest's `agentInstallGuidance`), the failure's `guidance` names that step and `remedy` carries it as `{ command?, url? }`, and a `missing-binary` failure does the same with the declared install step.

A session in the terminal list carries `unexpectedExit` when its agent launched fine and later died on its own, by a nonzero exit or a signal rather than a deliberate stop: `{ exitCode, signal, timeToExitMs, endedAt }`, where `exitCode` is `null` for a child killed directly by a signal. It is absent for every other session.

### Inject a jig into a bench's workspace

```
POST /api/projects/:projectId/benches/:benchId/inject-jig
Content-Type: application/json

{ "jigId": "standard", "sessionId": "optional-agent-session" }
```

Resolves template variables (`{{ports.*}}`, `{{workspace}}`, etc.) against the bench, optionally hydrates an `IssueContext` if the bench is assigned to a GitHub issue, and writes the resolved Markdown into the workspace so the AI coding tool picks it up on its next read.

- `400` if `jigId` is missing or invalid
- `404` if project, bench, or jig is not found

---

## Agent permissions

One per-project permissions model, shared by every AI coding agent. It has two axes:

- **Posture**: how much the agent may do on its own. One universal vocabulary (`read-only`, `guarded`, `auto-edit`, `full-auto`) that each agent plugin maps to its own native mechanism.
- **Rules**: fine-grained `allow` / `ask` / `deny` pattern strings. Roubo stores, unions, and injects them, and never parses their vocabulary; only an agent that declares the rules capability carries them anywhere.

Both are per project, not per bench, and are applied to a bench workspace when a session starts. Rule injection is **additive**: a rule removed from the project is never removed from an existing bench, and only stops applying when that bench is cleared.

The permissions are in `~/.roubo/permissions/<projectId>.json`. When that file cannot be read or is not valid, Roubo does not treat the project as one with no rules: each agent launch of the project fails, and a read or a re-sync answers `500`. The `error` names the file and the reason. Correct the file, or delete it to start with no rules. `PUT` still replaces it.

### Read the stored permissions

```
GET /api/projects/:projectId/permissions
```

```json
{
  "allow": ["Bash(npm run *)", "Read(**)"],
  "ask": ["WebFetch"],
  "deny": ["Bash(rm -rf *)"],
  "posture": "auto-edit"
}
```

`posture` is optional and absent means the agent keeps whatever its own configuration selected. `ask` is optional for state files written before ask support existed.

### Replace the stored permissions

```
PUT /api/projects/:projectId/permissions
Content-Type: application/json

{ "allow": ["Bash(npm run *)"], "ask": [], "deny": [], "posture": "guarded" }
```

Replaces the whole set (there is no PATCH). Omitted arrays default to `[]`; an omitted `posture` clears it.

- `400` when `allow`, `deny`, or `ask` is not an array of strings, exceeds 100 entries, or contains an entry longer than 512 characters
- `400` when `posture` is not one of the four values
- `400` when an `allow` or `ask` rule names a path outside the bench workspace. The check is deliberately vocabulary-free: a rule is rejected when it contains a `..` path segment or an absolute / home-rooted path root, whatever agent syntax surrounds it. It covers the access-granting groups only, since a `deny` rule naming an outside path forbids reach rather than granting it, so `deny` is stored as written. The response body carries the offending pattern:

  ```json
  {
    "error": "Permission rule \"Read(../../etc/**)\" in \"allow\" was rejected because it contains a \"..\" path segment, which can reach outside the bench workspace.",
    "rule": "Read(../../etc/**)"
  }
  ```

- `404` when the project is not registered

### Ask what the project's agent honours

```
GET /api/projects/:projectId/permissions/capabilities
```

```json
{
  "agentPluginId": "claude-code",
  "agentName": "Claude Code",
  "postures": ["read-only", "guarded", "auto-edit", "full-auto"],
  "rules": true,
  "ruleTiers": ["allow", "ask", "deny"],
  "resync": true
}
```

Resolves the project's agent plugin and reads the `capabilities.permissions` its launch descriptor declares, so a client can hide the axes that agent ignores (an agent declaring no `rules` capability gets no rules editor and no re-sync control). `ruleTiers` comes from the plugin's manifest rather than its descriptor and narrows the rules axis one level further: it names the rule tiers that agent's own rules format carries, so a client can stop offering a tier the write would drop. An agent whose manifest declares none reports all three. Nothing is written. When no agent plugin resolves, or the probe fails, there is no carrier at all: `agentPluginId: null`, no postures, `rules: true` with every tier in `ruleTiers` (the model is Roubo's own and stays editable, ready for whichever agent plugin gets installed) and `resync: false` (there is nothing to re-inject through yet).

### Re-sync existing benches

```
POST /api/projects/:projectId/permissions/resync
```

```json
{ "resynced": 2, "skipped": 1, "errors": [{ "benchId": 4, "message": "..." }] }
```

Re-injects the project's rules into every live bench workspace by dispatching through the agent plugin's declared carrier. A bench with no workspace path, one mid-teardown (`clearing`), one whose agent declares no rules capability (or declares rules that opt out of re-sync with `resync: false`), or any bench at all when no agent plugin is installed, is counted in `skipped` rather than raising an error. A per-bench failure lands in `errors` and never fails the request.

- `404` when the project is not registered

---

## System

### Read the server's boot-time status

```
GET /api/system/status
```

Reports server-level conditions that are settled before the server listens and hold until it restarts. Read it once per client.

```jsonc
{
  "loginShellImport": {
    "state": "failed", // "not-run" | "ok" | "failed"
    "reason": "timeout", // "timeout" | "error"; present only when failed
    "shell": "/bin/zsh",
    "timeoutMs": 15000,
    "detail": "spawnSync /bin/zsh ETIMEDOUT",
  },
}
```

`loginShellImport` is the outcome of importing the login-shell environment at boot. The server runs `env -0` through the login shell, with a 15 s timeout per attempt and one retry after a timeout. `reason` is `timeout` when both attempts timed out, and `error` when the shell could not be run or exited non-zero. When `state` is `failed`, terminals and agent sessions run with the launch environment's PATH until Roubo restarts. Roubo still adds the fallback directories that exist on disk: `~/.local/bin`, and on macOS the Homebrew prefixes (`/opt/homebrew/bin`, `/usr/local/bin`) and the VS Code CLI directory. The app shows a banner that names the cause. `ok` and `not-run` carry no other fields.

---

## Notifications

### Subscribe to real-time bench events (SSE)

```
GET /api/notifications/stream
Accept: text/event-stream
```

Opens a Server-Sent Events stream. Each `data:` line is a JSON object with a `type` discriminator:

```jsonc
// type: "bench-status": emitted on every bench status transition
{ "type": "bench-status", "projectId": "my-app", "benchId": 1, "status": "active" }

// type: "notifications": emitted when a bench's notification list changes
{
  "type": "notifications",
  "projectId": "my-app",
  "benchId": 1,
  "notifications": [
    { "id": "...", "type": "bench-ready", "message": "...", ... }
  ]
}

// type: "input-changed": emitted once for each applied, rejected or refused
// change of a watched input (a project's roubo.yaml, a plugin, the app settings,
// a bench, GitHub, an environment)
{
  "type": "input-changed",
  "surface": "project-config",
  "outcome": "rejected",
  "projectId": "my-app",
  "benchIds": [1, 2],
  "summary": "Project config rejected",
  "error": { "path": "roubo.yaml", "first": "benches.max: expected a number" }
}
```

`input-changed` fields:

| Field       | Type                                                                               | Notes                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `surface`   | `project-config` \| `plugin` \| `settings` \| `bench` \| `github` \| `environment` | The input that changed                                                                                                                                                                                                                                                                                                                                                                                    |
| `outcome`   | `applied` \| `rejected` \| `refused`                                               | `rejected` keeps the last good configuration in effect. `refused` turns down a change that cannot apply now, such as a plugin removal or swap that benches block, and leaves what runs in effect                                                                                                                                                                                                          |
| `input`     | string, optional                                                                   | On a change of a state file, its name, such as `projects.json` or `plugins-consent.json`. It tells apart the inputs of one surface: `project-config` is fed by `projects.json` and by each roubo.yaml, and `plugin` by `plugins-consent.json`, `plugins-state.json` and each plugin folder. A client clears a rejected notice only on an `applied` event of the same surface, `input`, project and plugin |
| `projectId` | string, optional                                                                   | The project the change belongs to                                                                                                                                                                                                                                                                                                                                                                         |
| `pluginId`  | string, optional                                                                   | The plugin the change belongs to                                                                                                                                                                                                                                                                                                                                                                          |
| `benchIds`  | number[], optional                                                                 | The benches the change reached. A `plugin` event names others: on a `refused` removal, the benches that use the plugin; on a `refused` swap of a plugin that keeps its component state in its process, the benches to stop before the update can apply; on an `applied` update whose new process did not start or lost its link, the benches that lost their link                                         |
| `summary`   | string                                                                             | One line that starts with the surface's thing, such as `Project`                                                                                                                                                                                                                                                                                                                                          |
| `error`     | `{ path, first }`, optional                                                        | On a rejection or a refusal: the input path, relative to its project root or the state dir, and its first validation error, or a generic reason when there is none                                                                                                                                                                                                                                        |

The event never carries file content. A change whose content matches what is already applied (deduped) and a write Roubo made itself (self-write) are logged on the server only and never sent, with these exceptions. A write Roubo makes to a state file whose last hand edit was rejected leaves the file valid, so it sends an `applied` event with that file's `input`, which clears the rejected notice. A write to `projects.json` keeps the entries that the file has, so the notice stays while one of them is still not valid. A write Roubo makes while a hand edit of the file is not yet applied is reported as that hand edit. A save through `PUT /api/settings` that changes a setting sends one `settings` event, `applied`, with the `input` `settings.json`, whose summary names each setting it changed, such as `Settings applied: theme.` It does not name the default agent or the agent tools, since their editors confirm the save themselves, and a save that changes only those sends no such event. When the last hand edit of `settings.json` was rejected, that event clears the rejected notice, and the save's write sends no second `applied` event; with no such event, the save's write clears it. A hand edit of `~/.roubo/settings.json` sends the same notice, naming the default agent and the agent tools too, and none when it changed no setting. A GitHub token put in `~/.roubo/auth.json` by hand sends `GitHub credentials applied.` A hand edit of `~/.roubo/projects.json` that adds, moves or removes a project sends one `project-config` event with the `input` `projects.json`, with a sentence for each project, such as `Project lantern-2 registered from ~/Developer/lantern-2.`, `Project lantern now at ~/Developer/lantern-moved.` or `Project lantern unregistered.` When an added or moved project has no valid `roubo.yaml` at its path, the event is still `applied`, and a second sentence says why, such as `Its config is not valid: .roubo/roubo.yaml was not found.` A removal of a project with active benches is `refused`, names the benches, and is written back to the file. A file with an entry that has no `repoPath`, a relative `repoPath`, a duplicate id, or the `repoPath`, the name or the ports of another project is `rejected` whole, and no project changes. The `id` of an entry can differ from the `project.name` in its `roubo.yaml`. A save of `~/.roubo/.env` sends one `environment` event, `applied`, that counts the keys it changed, such as `Environment file applied: 1 key changed.`, and sends none when it changed no key. Seven keys are read once, at boot, and a save never applies them: `ROUBO_PORT`, `ROUBO_PRODUCTION`, `ROUBO_E2E`, `ROUBO_USER_PLUGINS_DIR`, `ROUBO_BUNDLED_PLUGINS_DIR`, `ROUBO_APP_LOG_DIR` and `NODE_ENV`. A save that changes the line of one of them, to a value a relaunch would apply, names it in the same `applied` event and says a relaunch is needed, such as `Environment file: ROUBO_APP_LOG_DIR needs a relaunch to apply.`, or `Environment file applied: 1 key changed. ROUBO_APP_LOG_DIR needs a relaunch to apply.` when the save also changed a key that applies at once. A key set in the environment the server was started with is not named, since its `.env` line would not apply after a relaunch either, and a later save that leaves the line as it was does not name it again.

A `plugin` event names the plugin by id. A swap or a marketplace update that applies sends `applied` with `Plugin <id> updated.`, or for a marketplace update `Plugin <id> updated to <version>.` and the count of benches that kept their components, such as `1 bench kept its components.` An update whose new process did not start, or lost its link to the benches, is still `applied`, and its summary names the benches to restart, such as `Plugin database updated, but bench 2 lost its link to it. The components still run. Restart bench 2 to reconnect.`, or with no bench `Plugin <id> updated, but it did not start cleanly. Restart it to retry.` A swap of a plugin that keeps its component state in its process is `refused` while a bench uses it, and the old process keeps running: `Plugin my-plugin not updated live. It keeps component state. Stop benches 2 and 5, then update it.` With no bench that uses it, the swap applies. A plugin directory that is a symlink out of every allowed root, or whose manifest or entry file is one, is `refused`, and the watch starts nothing from it. When the directory becomes one after the old process stopped, the plugin stays stopped and the summary reads `Plugin <id> stopped and not updated: <reason>.` A swap refused for another reason, such as a change of kind, reads `Plugin <id> not updated: <reason>.`

Reconnect on close; the server does not currently send `retry:` or `id:` directives.

### Waiting notifications and their origin

An `agent-waiting` or `terminal-waiting` notification says that a terminal session, its `sourceSessionId`, waits for the user. Each one carries `metadata.origin` (`NotificationOrigin` in [`shared/types.ts`](../shared/types.ts)), in `Bench.notifications` as in the `notifications` event:

| `origin`     | Meaning                                                                                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hook`       | The agent reported the wait, through [its hook](#report-that-a-session-is-waiting-agent-hook) or [its notifier](#report-a-turn-complete-agent-notifier). Signalled. |
| `quiescence` | Roubo inferred the wait from a quiet terminal. Inferred.                                                                                                            |

Read a notification with no `origin` as `quiescence`. A report of the agent also holds for a later wait that Roubo infers, until the session gets input or ends: when the agent works again, its output drops the notification, and a later quiet raises it again with `hook`, because what the agent reported can still be open. A repeat never turns a `hook` record into `quiescence`. A notification that Roubo inferred also carries `metadata.label`, the label of the session.

### Dismiss notifications

```
DELETE /api/projects/:projectId/benches/:id/notifications
DELETE /api/projects/:projectId/benches/:id/notifications/:notificationId
```

The first clears all bench-level notifications; the second dismisses one. Both return the remaining `BenchNotification[]`.

### Mark a wait as seen

```
POST /api/projects/:projectId/benches/:id/notifications/:notificationId/seen
```

Notes that the user saw a waiting notification (`agent-waiting`, `terminal-waiting`) in its terminal, and returns the `BenchNotification[]` of the bench. The notification gets `seenAt`, the time of the first look (ISO 8601), and stays, because the session still waits. A client then shows no mark, badge or desktop notification for it, but it still shows the waiting strip of the terminal and the card of [the pile](architecture.md#the-needs-response-pile). When the agent reports the wait again, `seenAt` goes and the notification gets a new `id` and `createdAt`, so that it alerts again. An id of no waiting notification changes nothing.

### Report that a session is waiting (agent hook)

```
POST /api/hooks/claude-notification
Content-Type: application/json

{ "session_id": "550e8400-e29b-41d4-a716-446655440000" }
```

The endpoint an AI coding agent calls to say it is waiting on the user, raising a waiting notification with the [origin](#waiting-notifications-and-their-origin) `hook` on the bench that owns the session. It is meant to be called by the agent process, not by an integrator: Roubo configures the agent to call it at launch, substituting the real session id and its own bound port. The body is the event of the agent. Its `notification_type` sets what the session asks of the operator, from one table in the terminal service: `permission_prompt`, `elicitation_dialog`, `elicitation_url_dialog` and `agent_needs_input` give "asks", and `idle_prompt` and `agent_completed` give idle. Each other type, and no type, gives neither. Each call raises the waiting notification, with two exceptions. The first is an idle one from the host session of a live delivery of contract 3: an idle host waits for the kernel, and the Delivery tab shows what waits for the operator. Once the agent of a host with hook wiring has sent a type of that table, the end of a turn is idle too. Roubo knows it by no type and a list of work, as the next paragraph says. The list can be empty, but one with entries of which none has an `id` does not count. The second is a session that waits for its own background work, as the next paragraph says. Other fields (`message`, `title`) are accepted and ignored.

An event with no `notification_type` can list the work that wakes the agent again: `background_tasks`, the tasks in flight, and `session_crons`, the scheduled wakeups. Roubo reads only the `id` of each entry, and an entry with no `id` does not count. While the session has such work, the call raises no notification, and neither does a later idle call or a quiet terminal. That ends with the next call that is not idle, with input and with the end of the session, and 15 minutes after the call that listed the work. A notification that is raised after those 15 minutes also spends the ids: a later call that lists only spent ids raises the notification as before. A call that lists work while the session has an open "asks" raises the notification, and the "asks" stays.

`session_id` is the correlation key and must be the id Roubo minted for the session. It is honoured only when that session is still live and its agent declared hook wiring in its launch descriptor. Everything else is rejected and logged, raising no notification: an id for a session that never existed, one whose session has since exited or was restored after a server restart (its token is spent), and one for a session with no hook wiring. The endpoint keeps its historical path because shipped plugin manifests already point at it; nothing about the handler is agent-specific.

Returns `{ "status": "ok" }`. Repeat calls for one session are safe: they collapse into a single waiting notification. A call for a wait that the user [has seen](#mark-a-wait-as-seen) alerts again.

| Status | Reason                                                                          |
| ------ | ------------------------------------------------------------------------------- |
| `200`  | Notification raised (or already present), or none for one of the two exceptions |
| `400`  | `session_id` missing or not a string; or the session is not live hook-wired     |
| `404`  | No such session, or its bench no longer exists                                  |

Waiting notifications clear themselves when the session produces fresh output, receives input or ends, and when the server restarts, so there is no matching "no longer waiting" call. After a call that raised one, an agent repaints its prompt, at once and again some seconds later. So output is fresh then only when it has gone on for three seconds with no pause of more than 1.5 seconds. For the host session of a live delivery whose agent sends the type, this holds only after a call that gives "asks". The end of a turn that raises no notification also clears that of an earlier wait. A look at the terminal is no input: a focus report, and a report that the mouse moved, scrolled or let a button go. A click is input only when the agent asks for focus reports, and then not the click that gives the terminal the focus. Without those reports the two cannot be told apart, so a click that was an answer ends the wait only when output comes one second or more after it. A reply of the terminal to a query is no input either, and neither is a jig that Roubo writes without submitting it (`jigs.autoExecute` off). The redraw that follows a resize, a look or such a jig is no fresh output. Neither such a redraw nor a repaint raises a wait again that was dismissed.

### Report a turn complete (agent notifier)

```
POST /api/hooks/agent-notification
Content-Type: application/json

{ "token": "550e8400-e29b-41d4-a716-446655440000" }
```

The other half of the same idea, for an agent that cannot POST anywhere itself. Such an agent spawns a configured program when its turn ends, so Roubo installs one (`~/.roubo/bin/roubo-notify`), tells the agent to spawn it with a correlation token, and this is where that program reports in. Like the endpoint above it is meant for the agent's own machinery, not for an integrator. A `payload` field carries the event JSON the agent appended. Its `notification_type`, `background_tasks` and `session_crons`, when it has them, are read as the endpoint above reads them, with the same exceptions, and its other fields are ignored.

`token` is the correlation key, and it is whatever the agent plugin's launch descriptor declared as its `correlation.template` resolved to at launch: usually the session id, but it need not be. Roubo registers the token against the session at launch and trades it back here, so the same rules apply as above: the token is honoured only while its session is live, and an unregistered or expired token raises nothing. A token is registered to one session at a time, so a plugin that declares a constant rather than a session-derived template gets one owner and not two: the second session to claim a token a live session already holds is refused it at launch and falls back on quiescence, and any call quoting that token, including one from the refused session's own notifier, is attributed to the session that owns it.

Returns `{ "status": "ok" }`, and repeat calls collapse into one notification.

| Status | Reason                                                                                |
| ------ | ------------------------------------------------------------------------------------- |
| `200`  | Notification raised (or already present), or none for one of the two exceptions above |
| `400`  | `token` missing or not a string; or its session is no longer live                     |
| `404`  | No session registered for the token, or its bench no longer exists                    |

---

## Terminal (WebSocket)

```
WS /ws/terminal/:sessionId
```

A view of one terminal session of a bench. It is outside the scope of typical AI-coding-tool integrations: the frames serve the Roubo client. Several sockets can attach to one session, each gets the output and any of them can send input, and one that closes leaves the session and the others as they are (see [Windows and sessions](./architecture.md#windows-and-sessions)). An unknown session id gets `404` on the upgrade. Each frame is a JSON object with a `type`.

### Frames from the server

| `type`           | Fields                                                                                      | Sent                                         |
| ---------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `replay`         | `lines`, `exitCode?`, `launchFailure?`, `unexpectedExit?`, `cols?`, `rows?`, `sizedByView?` | First, to each socket that attaches          |
| `output`         | `data`, `redraw?`                                                                           | For each piece of output of the process      |
| `exit`           | `code`, `launchFailure?`, `unexpectedExit?`                                                 | When the process ends. The socket stays open |
| `resize-applied` | `cols`, `rows`, `restored?`                                                                 | In the three cases below                     |
| `ping`           |                                                                                             | Every 30 seconds                             |

- `replay`: `lines` is the buffered output, in order. `cols` and `rows` are the size of the process; a session restored after a restart has none. `sizedByView` is `true` when an attached view has given a size, in a `resize` or a `view`, and is left out otherwise. A view that can fit its container in a background page, or in a card that [the pile](architecture.md#the-needs-response-pile) shows by itself, sends its own size on connect only when the field is absent, so that it does not take the size from a view in use.
- `output`: `redraw: true` marks output that is only a redraw, so a view does not take it as a sign that the session went on. The server sets it on each output after the report of an agent that raised a waiting notification, until input or [output that counts as fresh](#report-that-a-session-is-waiting-agent-hook) ends the wait. It also sets it when all of these hold: the output comes within one second after a new size, a report of a look or a jig that Roubo wrote without submitting it, the session reported a wait that neither input nor other output has ended, and a view can lack the cause: several views share the session, now or at the time of that size or report, or the cause is a jig.
- `resize-applied`: the view sets its terminal to `cols` by `rows` and sends no `resize` for it. The server sends it in three cases:
  1. Another view resized: each view but the sender receives it.
  2. The resize of a view crossed such a frame that was still on its way to it (see `resizesSeen`): the sender receives it too.
  3. A view left, or gave its size in a `view`, and the process has the size of none of the views that count. Those are the visible views that gave a size, or all that gave one when none is visible. Two seconds later, the process gets the size that one of them sent last in a `resize`, or one that a view only gave in a `view` when there is none, and each view receives the frame with `restored: true`. A `resize` in those two seconds cancels this.

### Messages from the client

| `type`   | Fields                         | Effect                                                                     |
| -------- | ------------------------------ | -------------------------------------------------------------------------- |
| `input`  | `data`                         | Written to the process                                                     |
| `resize` | `cols`, `rows`, `resizesSeen?` | The process takes the size. With several views, the last one wins          |
| `view`   | `hidden`, `cols?`, `rows?`     | Says whether the user can see the view. It resizes nothing at once         |
| `pong`   |                                | The answer to `ping`. With none in 10 seconds, the server drops the socket |

- `input`: a report of a look (the terminal gained or lost focus, or the mouse moved, scrolled or let a button go) and a reply to a terminal query go to the process, but do not count as input of the user.
- `resize`: `resizesSeen` is the number of `resize-applied` frames that this socket has received, counted from zero on each new connection. Leave it out while it is zero. The server reads a missing value, or one that is not a number, as zero.
- `view`: a view is visible until it says `hidden: true`, such as in a hidden panel or a background page. A view that has the size of another view gives the size that fits its own container in `cols` and `rows` when the process has just that size, and always in a card that the pile shows by itself.

### Close codes

| Code   | Reason                                                                                                |
| ------ | ----------------------------------------------------------------------------------------------------- |
| `4004` | Session not found                                                                                     |
| `4410` | The session has no process, because it was restored after a restart. Sent after `replay`; stay closed |

When Roubo ends a session or quits, it closes each socket with no code of its own.

---

## A worked end-to-end example

Spin up a bench, let your AI coding tool work in it, tear it down. Assumes Roubo is running locally on port 3333 and a project repo at `/Users/me/code/my-app` already contains a valid `.roubo/roubo.yaml`.

```bash
BASE=http://localhost:3333

# 1. Register the project (first time only)
curl -s -X POST $BASE/api/projects \
  -H "Content-Type: application/json" \
  -d '{"repoPath": "/Users/me/code/my-app"}'
# -> { "id": "my-app", "repoPath": "...", "config": {...}, "configValid": true, ... }

# 2. Set up bench 1 from a feature branch
BENCH=$(curl -s -X POST $BASE/api/projects/my-app/benches \
  -H "Content-Type: application/json" \
  -d '{"branch": "feat/new-thing"}')
ID=$(echo "$BENCH" | jq -r .id)
echo "Bench $ID created at $(echo "$BENCH" | jq -r .workspacePath)"

# 3. Wait for the workspace, then start all components and wait until status is "active"
while [ "$(curl -s $BASE/api/projects/my-app/benches/$ID | jq -r .status)" = "preparing" ]; do
  sleep 1
done
curl -s -X POST $BASE/api/projects/my-app/benches/$ID/start > /dev/null
while [ "$(curl -s $BASE/api/projects/my-app/benches/$ID | jq -r .status)" != "active" ]; do
  sleep 1
done

# 4. Have your AI coding tool work in the worktree
# The path is $(echo "$BENCH" | jq -r .workspacePath)

# 5. Clear the bench (and remove the worktree)
curl -s -X DELETE "$BASE/api/projects/my-app/benches/$ID?removeWorkspace=true" > /dev/null
```

The same flow expressed as SSE-driven instead of polling: open `GET /api/notifications/stream`, set up the bench, and react to `bench-status` events.

---

## Reading the source

This document covers the integration surface. The full set of routes, including admin-only and UI-helper endpoints, is listed in [docs/routes.md](./routes.md), generated from the router mount table in [`server/index.ts`](../server/index.ts) and the handlers under [`server/routes/`](../server/routes/) and gated against drift in CI. When in doubt about a request body or response shape, the route handler is the authoritative source; the TypeScript request interfaces in [`shared/types.ts`](../shared/types.ts) are the contract.
