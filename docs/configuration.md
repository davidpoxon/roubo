# Configuration Reference

Every project Roubo manages ships a `roubo.yaml` at `.roubo/roubo.yaml`. This document is the authoritative reference for what each section does. Roubo validates it against its built-in schema at registration time, and applies a saved change while it runs (see [Live apply](#live-apply)). The machine-readable JSON Schema at [`schema/roubo-config.schema.json`](../schema/roubo-config.schema.json) mirrors that schema for editor validation.

The full working example used to develop Roubo itself is checked in at [`.roubo/roubo.yaml`](../.roubo/roubo.yaml).

## File structure at a glance

```yaml
project: # Identity: name, displayName, type, repo, GitHub integration
layout: # Repo shape: single-repo, monorepo, or meta-repo
components: # The processes and containers a bench runs
ports: # Port allocation bases per component
tools: # Quick-open actions in the UI (browser, shell) and agent launch presets
benches: # Bench cap, root setup command and shell, issue-dependency gate
jigs: # Optional: default AI coding agent jig and issue-type mappings
users: # Optional: non-sensitive seed users
```

`project`, `layout`, and `benches` are **required**. Everything else is optional, including `components` and `ports` (omit them for a project with no long-running services).

---

## `project` (required)

Identifies the project and links it to its repo on GitHub.

```yaml
project:
  name: my-app # kebab-case, [a-z0-9-]+ only
  displayName: My App # shown in the UI
  repo: my-org/my-app # owner/repo on GitHub
  github:
    project: 1 # optional, GitHub Project (v2) number
```

| Field            | Required | Type    | Notes                                                                                       |
| ---------------- | -------- | ------- | ------------------------------------------------------------------------------------------- |
| `name`           | yes      | string  | Must match `^[a-z0-9-]+$`. Used as the workspace folder name.                               |
| `displayName`    | yes      | string  | Human-readable title.                                                                       |
| `repo`           | yes      | string  | `owner/repo`, or the full URL `https://<host>/<owner>/<repo>`. Used for GitHub integration. |
| `github.project` | no       | integer | GitHub Projects v2 number. Used for issue assignment.                                       |

`repo` takes one of two forms:

- `owner/repo` names a repository on `https://github.com`.
- `https://<host>/<owner>/<repo>` names a repository on another forge host, such as a GitHub Enterprise host: `repo: https://ghe.example.com/acme/app`. The URL can also be longer:
  - Subgroups are part of the name of the repository. `https://gitlab.example.com/group/subgroup/app` names `group/subgroup/app`.
  - The path of a page of the repository is dropped. `https://github.com/acme/app/tree/main` names `acme/app`.

On `github.com` (also with `www.` or a port) the repository is always the first two parts of the path. On any other host it ends before `/-/`, or after the first two parts when the third part is one of these page names: `actions`, `activity`, `archive`, `blame`, `blob`, `branches`, `commit`, `commits`, `compare`, `deployments`, `discussions`, `edit`, `find`, `forks`, `graphs`, `issues`, `labels`, `milestone`, `milestones`, `network`, `new`, `packages`, `projects`, `pull`, `pulls`, `pulse`, `raw`, `releases`, `security`, `settings`, `stargazers`, `tags`, `tree`, `upload`, `watchers`, `wiki`. If neither applies, the whole path is the repository. If the third part is a subgroup or a repository with one of these names, put `/-/` and the path of a page after the repository: `https://gitlab.example.com/group/subgroup/wiki/-/tree/main` names `group/subgroup/wiki`.

A value that starts with `https://` and names no repository in this way fails validation, and the error names `project.repo` and the accepted forms. These values fail, and before the full URL form was added they loaded:

| Value that fails                                                             | Change it to                                                           |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| No repository: `https://github.com/acme`                                     | Add the repository, `https://github.com/acme/app`, or remove `repo`.   |
| A user: `https://me@github.com/acme/app`                                     | Remove the user and the `@`.                                           |
| A query or a fragment: `.../acme/app?tab=readme`                             | Remove the text from the `?` or the `#`.                               |
| An empty part, or a part of dots only                                        | Write the URL of the repository with no `//`, `.` or `..` in its path. |
| A host, a port or a name that is not valid: `https://github.com/acme/my app` | Correct it. A name has letters, digits, `.`, `_` and `-` only.         |

The forge origin of the project is `https://<host>` of a full URL, and `https://github.com` for `owner/repo` or no `repo`. The Delivery tab opens the pull request of a layer only on that origin. Each reader that needs `owner/repo`, such as the derived issue sources, takes the repository from the path of a full URL.

---

## `layout` (required)

How the project's repository is structured.

```yaml
layout:
  type: single-repo
```

| `type`        | Use when                                             |
| ------------- | ---------------------------------------------------- |
| `single-repo` | A single repo holds all the code.                    |
| `monorepo`    | A single repo with multiple workspaces/packages.     |
| `meta-repo`   | A parent repo that pins sub-repos as git submodules. |

For `meta-repo`, declare the submodules so Roubo can initialise them. Each key is the submodule's section name in `.gitmodules`, and each value is its path in the repository. Roubo checks both against `.gitmodules` when it creates a bench, and stops on a mismatch.

```yaml
layout:
  type: meta-repo
  submodules:
    backend: services/backend
    frontend: services/frontend
```

### `layout.submoduleInit` (optional, `meta-repo` only)

Each bench is a git worktree, and git gives each worktree its own submodule clones. By default, a bench clones every submodule again from its remote. For a large submodule, this download makes bench creation slow.

```yaml
layout:
  type: meta-repo
  submodules:
    backend: services/backend
  submoduleInit:
    reuseMainCheckout: true
    jobs: 4
```

| Field               | Required | Type    | Description                                                                                                                                  |
| ------------------- | -------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `reuseMainCheckout` | no       | boolean | When `true`, a bench borrows objects from the main checkout's clone of each submodule (`git submodule update --reference`). Default `false`. |
| `jobs`              | no       | integer | Submodules a bench clones in parallel (`--jobs`), 1 to 16. When unset, git uses `submodule.fetchJobs` (1 unless configured).                 |

With `reuseMainCheckout`, a bench downloads no objects that the main checkout already has. Git still asks each remote for its list of refs, so the remotes must be reachable. A submodule that the main checkout has not cloned, and every nested submodule, is cloned from its remote as before. With **Pull latest** on (the default), Roubo updates the main checkout's submodules before it creates a bench. The bench then usually finds the commits it needs there. Roubo stops that update only when a submodule makes no progress for 5 minutes, and the error names the submodule, so a large first clone runs for as long as it needs.

These settings also apply when you assign an issue to a bench whose branch already exists. Roubo switches the bench to that branch, and then updates its submodules in the same way, because that branch can pin different submodule commits.

Borrowed objects stay in the main checkout. A bench reads them from there for as long as the bench exists:

- Do not delete or clone again the main checkout, or its submodule git dirs (usually under `.git/modules/`), while benches exist. Their submodules break.
- Commits and fetches made in a bench go into the bench's own clone. A normal `git gc` in the main checkout is therefore safe for benches that live for a short time. A `git gc --prune=now` after a force-push can remove objects that an older bench still needs.

---

## `components` (optional)

The processes and containers that make up a bench. Each key is the component name; the value describes how to run it. Omit this section (or leave it empty) for a project with no long-running services; a bench can still provide a workspace, jigs, and tools.

```yaml
components:
  database:
    plugin:
      id: database
    config:
      composeFile: docker/db.yml
      service: mssql
      portEnvVar: MSSQL_PORT
      connection:
        template: "Server=localhost,{{ports.database}};Database=app;User=sa;Password=..."
      migration:
        command: dotnet ef database update --project src/Migrations
  backend:
    plugin:
      id: process
    config:
      command: dotnet run --project src/Api/Api.csproj
      setup: dotnet restore
      env:
        ASPNETCORE_URLS: "http://localhost:{{ports.backend}}"
        ConnectionStrings__Default: "{{components.database.connection}}"
    dependsOn: [database]
  frontend:
    plugin:
      id: process
    config:
      command: npm run dev
      directory: client
      env:
        VITE_PORT: "{{ports.frontend}}"
        VITE_API_URL: "http://localhost:{{ports.backend}}"
    dependsOn: [backend]
```

### Component binding fields

Each component binds to a component plugin and hands it an opaque config block.

| Field           | Required | Notes                                                                                                                                                                                  |
| --------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plugin.id`     | yes      | The component plugin's manifest id (for example `process` or `database`).                                                                                                              |
| `plugin.source` | no       | Where the plugin is loaded from (a git URL or path). Omit to use a bundled or already-installed plugin.                                                                                |
| `config`        | no       | A plugin-owned config block. Its shape is defined and validated by the bound plugin's own `configSchema`; Roubo treats it as opaque and passes it through unchanged. Defaults to `{}`. |
| `dependsOn`     | no       | Component names that must be running before this one starts. It lives on the binding, not inside `config`, so start and stop ordering is independent of the plugin.                    |

The contents of `config` depend entirely on the bound plugin: a `process` plugin reads `command` / `setup` / `env` / `directory`, a `database` plugin reads `composeFile` / `service` / `migration` / `connection`, and so on. Roubo validates that `plugin.id` resolves to a loaded component plugin and that `config` satisfies that plugin's `configSchema`. A binding to an unknown plugin, or a `config` block the plugin rejects, fails validation with a clear, path-keyed error.

### Component commands are argv by default

Every command line a component declares (`command`, `setup`, and a database `migration.command`) is **tokenized into argv and spawned directly**, not handed to a shell. The first token is the executable and the rest are its arguments, so `&&`, `;`, `|`, redirection, globs, `$VAR` and `~` are passed through as literal arguments rather than interpreted, and a shell function such as `nvm` is invisible because no shell ever ran. `command: nvm use && npm run dev` therefore tries to spawn a binary called `nvm` and fails with `spawn nvm ENOENT`.

The optional `shell` key on those components is the opt-in that changes it. It takes either form:

```yaml
components:
  frontend:
    plugin:
      id: process
    config:
      # boolean: run through `/bin/sh -c`. Operators, redirection, globs and $VAR work.
      command: cd web && npm run dev
      shell: true
  backend:
    plugin:
      id: process
    config:
      # string: the shell invocation the command is appended to as `-c`,
      # so this runs `zsh -i -c "nvm use && npm run dev"`.
      command: nvm use && npm run dev
      shell: zsh -i
```

| `shell`  | What Roubo spawns               | What it fixes                                                                                               |
| -------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| omitted  | `<argv[0]> <argv[1:]>`          | Nothing changes. This is today's behaviour and stays the default.                                           |
| `true`   | `/bin/sh -c "<command>"`        | Operators (`&&`, `;`, `\|`), redirection, globs and `$VAR`.                                                 |
| a string | `<shell tokens> -c "<command>"` | Everything `true` fixes, plus whatever the named shell's flags reach. Only this form can pass `-i` or `-l`. |

Read the third column carefully: **`shell: true` will not make `nvm use` work.** Node runs `/bin/sh -c`, which is neither an interactive nor a login shell, so it sources no `~/.zshrc` or `~/.bashrc`, and a version manager installed as a shell function (nvm, and anything else defined as `foo()` in an rc file) never gets defined. Only the string form reaches an interactive shell: `shell: zsh -i` runs `zsh -i -c "<command>"`, `~/.zshrc` loads, and `nvm use` resolves and honours `.nvmrc`.

Two costs come with an interactive shell, so reach for it only when a plain `shell: true` is not enough:

- The shell sources the user's whole rc file on every component start. A heavy prompt framework (powerlevel10k, oh-my-zsh) adds startup latency to the component, and any rc line that writes to stdout lands verbatim in that component's logs.
- rc files that assume a TTY can misbehave under piped stdio.

`shell` accepts an absolute path (`/bin/zsh -ilc`) or a bare command name resolved through `PATH` (`zsh -i`); anything else is rejected at start. On a `process` component the same `shell` applies to both `command` and `setup`, since they are the same kind of command line. On a `database` component it lives on `migration`, where it also changes how `migration.args` are applied: in argv mode they extend the parsed argv, and in shell mode they are appended to the command line the shell interprets.

When an argv-mode spawn fails and the command contains shell syntax, Roubo names the metacharacter it found and points at `shell` rather than leaving you with a bare `ENOENT` against the wrong binary.

### Template substitution

Any string value inside a component's `config` block, and in tool URLs, may reference:

- `{{ports.<componentName>}}`: the resolved port for a component on the current bench.
- `{{components.<componentName>.connection}}`: the resolved connection string for a database component.
- `{{urls.<componentName>}}`: the component's access URL. A URL the component reported at runtime (pushed through `host.component.reportStatus` as `ComponentStatus.url`) wins; otherwise Roubo derives `http://localhost:<port>` from the component's allocated port. A component with no `ports` entry can only resolve this by reporting a URL, and until it does the placeholder is left verbatim rather than erroring. Only `http` and `https` URLs are accepted, and a reported URL must carry no whitespace or shell-significant characters (``; & | ` $ ( ) { } < > \ ' "``), because the same resolved value can be substituted into a shell tool's command. That rules out multi-parameter query strings; a URL carrying any of them is dropped with a warning and the previously reported value is kept. Either plugin shape can report one: an imperative plugin pushes it through `host.component.reportStatus`, and a declarative (`translate`-based) plugin declares it on the `ProvisionDescriptor` it returns, as `url.template` (a static or `{{port}}`-templated URL) or `url.fromOutput` (a regular expression Roubo runs over the command's own captured output, taking capture group 1 when the pattern defines one and the whole match otherwise). Set exactly one of the two. `url.fromOutput` is available on `docker` and `oneshot` descriptors, whose commands have finished by the time the component's status settles; a `process` descriptor takes `url.template` only, because a long-running process is still running when its status is reported. A reported URL is overlaid only where the host resolves live bench state: tool URLs and commands, jig text, and terminal launches. A component's own `config` block is resolved while that component is being provisioned, before anything has been reported, so only the port-derived form is available there.
- `{{workspace}}`: the absolute path of the bench's git worktree.

---

## `ports` (optional)

Port bases per component, usually paired one-to-one with `components`. Roubo computes a bench's actual port as `base + (benchNumber − 1)`. Omit this section when a project has no components.

```yaml
ports:
  database:
    base: 1500
  backend:
    base: 5100
  frontend:
    base: 5200
    https: true # optional, Roubo treats this component as serving https
```

| Field   | Required | Type    | Range   | Notes                                   |
| ------- | -------- | ------- | ------- | --------------------------------------- |
| `base`  | yes      | integer | 1–65535 | The port assigned to bench 1.           |
| `https` | no       | boolean | n/a     | Used when generating `{{urls.<name>}}`. |

Roubo refuses to register a project whose `base` values would collide with any already-registered project's port range. Pick bases that leave a comfortable gap (e.g. 4100, 4200, 4300, never 4100, 4101).

---

## `tools`

Quick-open actions for a bench. Tools appear in the bench panel once their `requires` component is running, or has run to completion.

```yaml
tools:
  - name: Web App
    icon: globe
    type: browser
    url: "{{urls.frontend}}"
    requires: frontend
  - name: VS Code
    icon: code
    type: shell
    command: code "{{workspace}}"
```

| Field      | Required | Type   | Notes                                                                          |
| ---------- | -------- | ------ | ------------------------------------------------------------------------------ |
| `name`     | yes      | string | Label shown in the UI.                                                         |
| `icon`     | yes²     | string | A [Lucide](https://lucide.dev) icon name (e.g. `globe`, `code`).               |
| `type`     | yes      | enum   | `browser`, `shell`, or `agent`.                                                |
| `url`      | yes¹     | string | For `browser` tools.                                                           |
| `command`  | yes¹     | string | For `shell` tools.                                                             |
| `requires` | no       | string | Component name that must be running, or completed, for the tool to be enabled. |
| `login`    | no       | object | Browser tools only; automated login steps. See below.                          |
| `agent`    | yes³     | string | Agent tools only; a plugin id or `default`. See **Agent tools**.               |
| `params`   | no       | object | Agent tools only; parameter overrides for the bound agent.                     |
| `jig`      | no       | string | Agent tools only; a jig id or an `__inherit__` / `__none__` value.             |

¹ `url` is required for `browser` tools; `command` for `shell` tools.
² `icon` is required for `browser` and `shell` tools; agent tools default to a bot icon.
³ `agent` is required for `agent` tools, and is not accepted on the other two.

### Agent tools

An `agent` tool is a named launch preset for an AI coding agent: it binds an agent, a bag of parameter overrides, and jig behavior, and it appears in the bench Terminal tab rather than the tools bar. Declaring one in `roubo.yaml` shares it with everyone working on the project; the equivalent app-level presets are created under **Settings > Jigs > Agent tools** and stay local to your machine. Both kinds sit side by side in the launch list.

```yaml
tools:
  - name: Repo triage
    type: agent
    agent: default
    params:
      mode: plan
    jig: issue-triage
  - name: Deep work
    type: agent
    agent: claude-code
    params:
      model: opus
      effort: high
```

| `agent` value | Launches with                                                                |
| ------------- | ---------------------------------------------------------------------------- |
| `default`     | Whichever agent is the app-level default agent, re-resolved on every launch. |
| A plugin id   | That agent plugin, whatever the default is.                                  |

Roubo also ships three built-in presets, **Agent**, **Agent (Plan)** and **Agent (Auto)**. All three bind the default agent, so changing the default under **Settings > Jigs** re-points them (and every `agent: default` preset) without editing anything.

`params` are per-agent: they are validated against the bound agent plugin's own configuration schema and layered over that agent's app-level and project-level configuration. A preset whose params the agent rejects is flagged with the offending parameter named, and is never launched. So is a preset bound to a plugin that is not installed. The three built-in presets are the exception, because you cannot edit or delete them to fix such a rejection: they degrade instead, dropping the rejected parameter and launching with what is left, so against an agent that does not accept `mode`, **Agent (Plan)** and **Agent (Auto)** behave as plain **Agent**.

A parameter the bound agent's schema never _declares_ is treated the same way for any preset that follows the default agent (`agent: default`), whatever it is: the parameter is dropped, the tool still launches, and a notice names what was dropped. That mismatch comes from changing the default agent rather than from the tool's author, so `Repo triage` above keeps working after you switch the default to an agent with no `mode` field, and tells you `mode` stopped applying. A preset pinned to a plugin id, and any parameter the schema refuses outright, keep the hard rejection described above.

A launch resolves four layers, lowest first, and a later layer wins field by field: the agent's application defaults, the project's agent overrides, this preset's `params`, and finally any per-launch overrides chosen in the launch dialog. Only the last of those four is transient; see [Launching with per-launch overrides](getting-started.md#launching-with-per-launch-overrides).

`jig` accepts a jig id, `__inherit__` (use the effective default jig, the same as omitting the field), or `__none__` (launch with no jig).

### `login.steps`

For browser tools that need to auto-fill a login form, declare a sequence of `fill` and `click` steps. Each step's `selector` is a CSS selector. `fill` steps require a `value`.

```yaml
tools:
  - name: Admin Console
    icon: shield
    type: browser
    url: "{{urls.backend}}/admin"
    requires: backend
    login:
      steps:
        - selector: "#username"
          action: fill
          value: admin@example.com
        - selector: "#password"
          action: fill
          value: changeme
        - selector: "button[type=submit]"
          action: click
```

`shell` tools cannot declare `login`.

---

## `benches` (required)

Bench cap and shared lifecycle settings.

```yaml
benches:
  max: 6
  setup: npm ci
  enforceIssueDependencies: true
```

| Field                      | Required | Type              | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------- | -------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `max`                      | yes      | integer           | 1–99. Hard cap on concurrent benches for this project.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `setup`                    | no       | string            | Command run once after worktree creation, before components start. Typically `npm ci` or workspace bootstrapping. Runs through your login shell, so shell syntax works: `&&` chaining, redirection, and pipes. On zsh the shell is also interactive so `~/.zshrc` loads, which is what makes version managers such as `nvm`, `fnm`, and `asdf` resolve. On bash and other shells only the login profile files load (`~/.bash_profile`, `~/.profile`, not `~/.bashrc`), so a version-manager snippet installed into `~/.bashrc` must be moved into the profile file to resolve here.                                                                                   |
| `shell`                    | no       | boolean \| string | Overrides the shell `setup` runs through. Omitted (the recommended default), `setup` keeps the login shell described above. `true` runs it through `/bin/sh -c` instead, which sources no rc file and therefore cannot see `nvm`. A string is the shell invocation `setup` is appended to as `-c`, for example `bash -lc` or `zsh -i`, for a project whose version manager lives somewhere the default does not reach. `false` opts out of a shell entirely and runs `setup` as argv, so shell syntax in it becomes literal arguments again. Unlike a component's `command`, `setup` already runs through a shell by default, so this key is a correction, not a fix. |
| `enforceIssueDependencies` | no       | boolean           | When `true`, Roubo refuses to create a bench for an issue, or assign an issue to a bench, while the integration reports unresolved issues blocking it. If the blocking state cannot be read, the start is refused. Sets this project's value of the application-level setting; omitted, that setting applies, which is off by default.                                                                                                                                                                                                                                                                                                                                |

---

## `jigs`

Optional AI coding agent configuration. The jig reaches whichever [agent plugin](../README.md#supported-ai-coding-tools) the launch resolves to, and any tool that can read Markdown files from a workspace can consume the resolved content; the [API Reference](./api.md#jigs) covers the inject endpoint.

```yaml
jigs:
  defaultJig: standard
  issueTypeMappings:
    Bug: bug-fix
    Feature: feature
```

| Field               | Notes                                                   |
| ------------------- | ------------------------------------------------------- |
| `defaultJig`        | The jig name to use when no issue-type mapping matches. |
| `issueTypeMappings` | Map of GitHub issue type name → jig name.               |

Jigs themselves are managed through the Roubo UI under **Jigs**. The `roubo.yaml` only declares which jig to inject for a given bench.

---

## `users`

Optional list of seed users to provision into the bench's environment (e.g. inserted into a database for local testing). Only non-sensitive fields belong here. Use environment variable references for anything secret.

```yaml
users:
  - name: alice
    properties:
      role: admin
      email: alice@example.com
  - name: bob
    properties:
      role: member
      email: bob@example.com
```

| Field        | Required | Notes                               |
| ------------ | -------- | ----------------------------------- |
| `name`       | yes      | Unique identifier.                  |
| `properties` | yes      | Map of arbitrary string properties. |

> **Do not** commit passwords, API keys, or other secrets here. Roubo does not encrypt this file.

---

## Validation

Roubo validates `roubo.yaml` against its built-in schema when you register a project, and again on each save while it runs (see [Live apply](#live-apply)). Validation errors are reported inline in the UI with the path to the offending field. [`schema/roubo-config.schema.json`](../schema/roubo-config.schema.json) is a JSON Schema mirror of that schema, and it can be wired into your editor (VS Code, IntelliJ) for live validation: point your YAML language server at the schema URL.

---

## Live apply

Roubo watches the `roubo.yaml` of every registered project while it runs, so a saved change applies with no relaunch. Each save is re-parsed through the same validation as registration: the schema, the port-conflict check against every other project, and the component bindings. Saving the same content again changes nothing.

- **A valid change** replaces the project's config in one step, so a bench set up from then on uses the new definitions. A one-line notice confirms it: `Project <id>: roubo.yaml applied.`, followed by the count of stale benches when there are any, such as `2 benches are stale.`
- **An invalid change** is not applied, and the last good config stays live. The notice names the path and the first error, such as `Project <id>: roubo.yaml not applied. .roubo/roubo.yaml: <error>. Last good config is still live.`, and it stays until you dismiss it or a later valid save clears it.

### Stale benches

A bench that is already set up keeps the component definitions it was set up with, so a live apply never stops or rewires a running component. When an applied change alters those definitions, the bench card shows the marker **stale · Set up with an older roubo.yaml** beside the status label. The bench goes on working under them until you choose **Restart with new config** on its card. That action stops every component of the bench, applies the current `roubo.yaml`, runs `benches.setup` or a component's setup command again if it changed, allocates the ports again, and starts the components under the new definitions. The workspace stays as it is. A stale bench with an error offers **Cleanup & Retry** in place of that action.

Two other causes mark a bench stale, each with its own label:

- **stale · A plugin swap left it unbound**: a plugin the bench uses was replaced and a resource did not re-bind to the new plugin process. The resources still run. Restarting the bench, or the plugin, binds them again.
- **stale · Set up before the project moved**: the project's path changed after the bench was set up. A restart keeps the workspace, so it cannot undo the move: clear the bench and set it up again.

---

## Full example

This is the real `roubo.yaml` from the Roubo repo, kept up to date with the schema as it evolves:

```yaml
project:
  name: roubo
  displayName: Roubo
  repo: davidpoxon/roubo
  github:
    project: 1
layout:
  type: single-repo
components:
  server:
    plugin:
      id: process
    config:
      command: npx tsx watch server/index.ts
      env:
        ROUBO_PORT: "{{ports.server}}"
  client:
    plugin:
      id: process
    config:
      command: npm run dev
      directory: client
      env:
        DEV_PORT: "{{ports.client}}"
        DEV_API_PORT: "{{ports.server}}"
    dependsOn:
      - server
ports:
  server:
    base: 4100
  client:
    base: 4200
tools:
  - name: Web App
    icon: globe
    type: browser
    url: "{{urls.client}}"
    requires: client
  - name: VS Code
    icon: code
    type: shell
    command: code "{{workspace}}"
benches:
  max: 6
  setup: npm ci
```
