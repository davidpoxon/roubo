# Architecture

This document describes how Roubo is put together: the concepts you'll see in the UI, how state moves through the system, and the API surface.

## Concepts

Roubo's vocabulary is deliberate; every term carries meaning. See [brand.md](./brand.md) for the full glossary; the essentials are below.

| Term          | What it is                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------- |
| **Project**   | A registered repository with a `roubo.yaml` config.                                         |
| **Bench**     | An isolated dev environment for one project: a git worktree, ports, and running components. |
| **Component** | A running part of a bench, typically a database, backend, and frontend.                     |
| **Tool**      | A quick-open action defined in `roubo.yaml`: open the browser, launch the IDE, run a shell. |
| **Jig**       | AI coding agent instructions injected into a bench's workspace.                             |
| **Workspace** | The git worktree directory on disk for a specific bench.                                    |

A project can have multiple benches. Each bench is fully isolated from the others: its own worktree, its own port range, its own database container, its own running processes. This is the whole point of Roubo: you can run several agents (or several streams of your own work) against the same project, in parallel, with no collisions.

## State storage

Roubo keeps the state of its server under `~/.roubo/`. The desktop app keeps the layout of its windows apart from it (see [Window layout](#window-layout)).

```
~/.roubo/
├── projects.json                  # Registered projects: path → metadata
├── state.json                     # All benches: ports, branches, statuses
├── state-format.json              # The format of the files here, and the build that wrote them
├── state-copy/                    # The files as they were before an update of the format,
│                                   # which Roubo deletes after a good start
├── auth.json                      # Only from an early version: its GitHub token, which Roubo
│                                   # moves to the credential store and then deletes the file
├── terminal-sessions/
│   └── <sessionId>.json           # One bench terminal session: its record, scrollback and,
│                                   # for an agent, why it ended if it did not end normally
├── logs/
│   ├── current.log                # Main-process console.warn/console.error, since the
│   │                               # packaged app has no attached terminal
│   ├── previous.log               # Rotated out once current.log passes 5MB
│   └── updates.log                # Each check for an update and its result, each download
│                                   # and its end or failure, each install, and each return to an older
│                                   # build (packaged app on Apple Silicon only), each step
│                                   # of the state that the desktop app ran, and each failed
│                                   # start of its server, one JSON object for each line
└── workspaces/
    └── <projectName>/
        └── bench-<N>/             # Git worktree for bench N
```

The GitHub token is not in this folder. `server/services/credential-store.ts` keeps it in the credential store of the operating system (the Keychain on macOS, the Secret Service on Linux), in the slot `github-token` of the plugin `github-com`. **Disconnect** in the **Configure** dialog of that plugin deletes the slot, and no file. An uninstall of the plugin keeps the slot. `server/services/migrate.ts` moves the token of an early version out of `auth.json`, see [Integrations](integrations.md#github).

`projects.json` and `state.json` are plain JSON. If you need to inspect or surgically edit the system state, that's where to look. The directory layout is stable.

A project added to, moved in or removed from `projects.json` by hand while Roubo runs takes effect with no relaunch: the project is registered, re-pathed or unregistered, and its `roubo.yaml` and jig watches follow it. A re-path marks the project's benches stale, since each was set up from the old path, and a project with active benches, or with a bench record that the start left out, is not removed. An edit with an entry that is not valid, or with two projects that have the same path, the same name or ports that overlap, changes nothing. When Roubo starts with such a file, it loads the other entries: it leaves out an entry that it cannot read, and the later one of two projects that collide has an invalid config, with the reason.

Roubo opens one chokidar file watcher each for the state directory, the plugins directory and the `.roubo/` directory of each project. These watchers hold about 110 entries in total with 20 projects and 20 plugins, which is the accepted size: CI measured 22 watchers, 104 entries and 0.16 percent of one CPU core over 10 idle minutes. The jig watches are separate and are not in these counts. All these watches are in a process of their own, which Roubo starts with the server and ends with a signal. On macOS the close of a watch blocks its process, for seconds when the system is busy, so in this way it holds up neither a request nor the quit. When the process ends by itself, Roubo starts it again, and a poll of one second finds the changes of the files in between.

A terminal session file outlives the server. After a restart the session comes back as ended, with its scrollback, and keeps the record of how an agent session ended (a launch failure, or an unexpected exit) so a tab opened later still says why.

### The state guard

A build reads the state only in a format that it knows. The **covered state files** are the ones whose shape changes only with a numbered step (`shared/state-steps/`). `shared/state-model/covered-files.ts` lists them, each with its schema: `projects.json`, `state.json`, `settings.json`, `auth.json`, the files of the plugins and of the marketplace sources, the folders `permissions`, `integrations`, `agents` and `gate-overrides`, and `window-layout.json` of the `userData` folder of the desktop app. The state runner (`shared/state-runner.ts`) runs the steps on them, and no service reads them while it does.

The runner keeps two things in each of the two folders, `~/.roubo` and `userData`:

- **`state-format.json`** holds the number of the format of the files (`format`), and the build that last ran the steps up on them (`writtenBy`: its version and build date). With no such file, the format is 0. While a change of the format waits for its end, `transition` holds the direction, the two numbers, and the mode and the SHA-256 digests of each file before and after.
- **`state-copy/`** holds the covered state files as they were before the steps. The runner makes it before it changes a file, and deletes it after a good start. A copy that goes back keeps a file that you edited since the steps beside it, with `.edited` at the end of its name.

The desktop app also keeps **`updates.json`** in the `userData` folder: the release channel, the time of the last good check, the build that is wanted or ready, the build that you chose (`chosen`), which the next start goes on with, one that you chose and that Roubo dropped (`droppedChoice`), the build of the last start (`runningBuild`), the one before it (`previousBuild`), the newest one that you left for an older one (`returnedFrom`), which holds back each later build up to it, a return that did not take place, and why the server of a build did not start. No step covers it, because Roubo reads it before the steps run. A field that a build does not know stays in the file. The notes that Roubo fetched are in `update-notes/` beside it.

#### Start order

The desktop app opens the state itself before it loads the server (`electron/src/start-gate.ts`):

1. In an install that can update itself, the updater records in `updates.json` the build that ran before, and starts a check. It goes first, because the recovery window can offer that build.
2. When `updates.json` holds a failed start of the server of this build, the recovery window opens, and the state stays as it is.
3. The app loads the runner, a file of the server build, and calls `openState` with both folders and the running build:
   1. When a folder has a later format than the build knows, the result is `newer`, and no file changes.
   2. For a build with no build record, the result is `failed` when a step is due on the installed state (`~/.roubo`), and no file changes.
   3. A change of the format that did not end, or an install of an older build that stopped, first gets its safety copy back. When a file changed since that return, the steps run on the files as they are.
   4. The runner copies the files, runs each step that is due in the order of the numbers, writes the files and writes the format number last. The data of each of these files is on the disk before the next one is written, so a loss of power cannot leave a new number with an empty file. When a step or a write fails, the files and the number go back.
4. On `newer` or `failed`, the recovery window opens and the server does not load.
5. On `ready`, the app starts the server, and the server opens its own folder in the same way before a service reads it.
6. When the main window has loaded, the start is good: the runner closes the change and deletes `state-copy/`.

The recovery window says what happened and offers another try, or a build that can use the state, which it downloads and installs. For the state of a newer build, it offers the build that wrote the state. When no feed has that one, it offers the newest build that reads the format, from the release channel or else from the edge feed. When the server does not start, it offers the build that ran before, but not when a one-way step stands between. Before the download, it names what the return to that build loses. When it can name this only after you chose the build, it waits until you choose it again. When a later try succeeds, Roubo forgets the build that you chose in the window. Its page is a file of the app (`electron/src/recovery/`) and needs no server. When the server does not start, Roubo keeps the reason in `updates.json` and starts again in a new process, which shows the window.

A server that runs alone, as in a development run, opens only its own state folder, before any of its services reads it and before it watches the folder. It deletes the safety copy when it has started. When a newer build wrote the state, or a step fails, it prints the reason, and stops with a non-zero exit code. A bench or project record that does not match its schema is left out with a warning in the log, and stays in the file so that you can correct it.

#### Return to an older build

Each quit of the desktop app first stops the server, and then installs a build that is ready (`electron/src/shutdown.ts`). The updater takes only a later build by itself, the newest one whose format of the state is not older. A later build with an older format, such as a stable release from an older commit than your draft build, counts as an older build here. Before the install of an older build, it runs the steps of the state back to the format of that build. When such a step fails, or when the server did not start or does not stop within 20 seconds, the state stays as it was, no build installs and Roubo starts again. When the install itself stops, the next start puts the files of `state-copy/` back. In each of these cases, the update page says that the return did not take place, once Roubo has started. The recovery window says so too, when it opens.

## Project registration

When you register a project by pointing Roubo at its repo path, Roubo:

1. Reads `.roubo/roubo.yaml` from the repo.
2. Validates it against the zod `RouboConfigSchema` in `shared/config-schema.ts`. [`schema/roubo-config.schema.json`](../schema/roubo-config.schema.json) is the JSON Schema mirror for editors.
3. Checks the project's port bases against every other registered project. If a base conflicts, registration fails with a clear error showing the conflict.
4. Writes the project into `~/.roubo/projects.json`.

The repo itself isn't modified. Roubo only reads the config and remembers the path.

## Benches

### Numbering and port allocation

Each project declares a maximum number of benches in `benches.max`. Bench numbers are claimed from `1` to `max` in order; freed numbers are re-used when a bench is cleared.

Each component declares a port `base` in `roubo.yaml`. The port assigned to a given bench is:

```
port = base + (benchNumber − 1)
```

So if `ports.server.base = 4100` and you set up bench 3, the server runs on port `4102`. The arithmetic is intentionally trivial. You can predict exactly which port a bench will use, and ports are stable across restarts.

### Worktree

When a bench is set up, Roubo creates a git worktree at:

```
~/.roubo/workspaces/<projectName>/bench-<N>/
```

This is a real git worktree, not a copy. You can `cd` into it, edit files, run `git status`, push, and pull as normal. Roubo just owns its lifecycle: it creates the worktree on **Set up bench** and removes it on **Clear bench**.

For meta-repos (a parent repo that holds submodules pointing at sub-repos), Roubo also initialises the submodules during setup. The `layout` section of `roubo.yaml` controls this. With **Pull latest** on, Roubo first updates the main checkout's submodules, and stops that update only when a submodule makes no progress for 5 minutes. When you assign an issue to a bench and its branch already exists, Roubo switches the bench to that branch. Roubo then updates the submodules to the commits that the branch pins.

### Setup sequence

When you click **Set up bench**, Roubo runs the following in order:

1. Claim the next bench number.
2. Compute and allocate ports for every component.
3. With **Pull latest** on, fetch the source branch from `origin` and fast-forward the local branch to it. If the main checkout has that branch checked out, it is updated with `git merge --ff-only`. Otherwise only the branch ref moves, so the main checkout keeps its current branch and uncommitted changes. Setup stops with an error if the local branch has diverged from `origin`, or if another worktree has it checked out. For meta-repos, the main checkout's submodules are then updated as described above.
4. Create the git worktree, branched from the local source branch.
5. Initialise submodules (meta-repos only). By default, a bench clones each submodule from its remote. With [`layout.submoduleInit.reuseMainCheckout`](./configuration.md#layoutsubmoduleinit-optional-meta-repo-only), a bench borrows objects from the main checkout's clone of each submodule.
6. Run `benches.setup` if defined (typically `npm ci` or similar workspace-wide setup). The command is executed through the user's login shell, so `&&` chaining, redirection, and pipes all work. On zsh the shell is started interactively as well, so `~/.zshrc` loads and version managers such as `nvm`, `fnm`, and `asdf` resolve. On bash and other shells only the login profile files load (`~/.bash_profile`, `~/.profile`, not `~/.bashrc`), so a version-manager snippet installed into `~/.bashrc` must be moved into the profile file to resolve here.

A quit stops a setup that runs, and the command of `benches.setup` with it. On the next start the bench shows an error that says so. When its workspace was ready, **Start** runs the command again and keeps what is in the workspace. Otherwise **Cleanup & Retry** prepares the workspace again. You can also clear the bench. Once the server has stopped, it writes no state file any more.

When you click **Start**, Roubo starts each component in dependency order (declared via `dependsOn`):

1. **Database components** run `docker compose up` with port overrides, wait for the container to report healthy, then run migrations.
2. **Process components** run their configured command with environment variables resolved from the template (`{{ports.x}}`, `{{urls.y}}`, `{{workspace}}`).

Components are torn down in reverse dependency order on **Stop**.

## Components

Two kinds of component are supported, declared by the `type` field in `roubo.yaml`:

| `type`     | Backed by                               | Used for                                                                       |
| ---------- | --------------------------------------- | ------------------------------------------------------------------------------ |
| `process`  | A long-running process Roubo supervises | Backend servers, frontend dev servers, any `npm`/`node`/`dotnet`/etc. process. |
| `database` | A `docker compose` service              | Postgres, SQL Server, Redis, etc.                                              |

For `process` components, Roubo manages stdout/stderr capture, port-templating of environment variables, restart-on-fail policy, and graceful shutdown.

For `database` components, Roubo overrides the published port on the compose file, waits on the service's healthcheck, and runs the configured `migration.command` once the container is healthy. The actual `docker-compose.yaml` lives in your project repo. Roubo doesn't synthesize it.

See the [Configuration Reference](./configuration.md) for every field.

## Tools

Tools are quick-open actions defined in `roubo.yaml`. Two kinds exist:

- **Browser tools** open a URL in your default browser. The URL can template port and workspace values from the current bench.
- **Shell tools** run an arbitrary command, typically to open the workspace in an editor (`code "{{workspace}}"`).

Tools only appear in the UI when their dependencies are running, or have run to completion. A browser tool that `requires: client` is greyed out until the `client` component is healthy; one that `requires` a one-shot component enables as soon as that component completes.

## Windows and sessions

A terminal session belongs to the server and not to a window. The server holds its process, its output and its waiting state, and each window or browser tab that shows the terminal is only a view of it. Closing a view ends nothing: the session and the components of the bench keep running, and the next view gets the buffered output. A session ends for good when you close it in the bench view or clear the bench. Quitting Roubo ends its process too, and Roubo quits after its last window closes.

### The socket set

Each view attaches to `WS /ws/terminal/:sessionId`, and the server keeps the set of sockets of each session. Each socket gets a replay of the buffered output and then the live output, and any of them can send input. A socket that leaves takes nothing from the others, and each has its own heartbeat. Waiting detection belongs to the session and not to a socket, so its pending check goes on when the last view leaves, and a session that nobody looks at still raises its notification. The server logs one JSON line for each socket that attaches or detaches.

A process has one terminal size, so the views share it. The last resize of any view wins, and the server tells the other views with a `resize-applied` frame, so each one reads the output at the size it is drawn for. The view in use takes the size back: it sends its own when it becomes active, is shown again or takes focus, and when you click or type in it. A view that is too small for the size of another one scrolls until then. A view in a hidden panel or a background page does not take the size from a view in use, and neither does the top card of [the pile](#the-needs-response-pile) until you raise it, or click or type in its terminal. A moment after a view leaves, the server gives the process the size of a remaining one. The card also gets its size when it connects, is shown again or changes size while no visible view has that of the process. The frames are in [api.md](./api.md#terminal-websocket).

### Split, pop out and tear off

- **Split** divides the terminal area of the bench view into panes. A split from the menu of a pane starts a new terminal beside it.
- **Pop out** opens the bench in a window of its own, with no project sidebar and the name of the bench as its title. The sidebar of the main window marks the bench, and a press on it there brings that window to the front.
- **Tear off**, in the menu of a pane, gives one terminal a window of its own. In the bench view a placeholder with **Return** takes its place, and the header of the new window has **Return** too.

Pop out and Tear off are in the desktop app only, and Pop out is in its main window only. The main process of Electron holds each window under a key: `main`, `bench:<projectId>:<benchId>` or `facet:<projectId>:<benchId>:<sessionId>` for one terminal. A request for a window that is open brings it to the front. At most eight bench and terminal windows can be open, the main window not counted: the fourth one opens with a notice, and a ninth does not open. The windows of a bench close when the bench is cleared.

All windows of the app get the same bench notifications. The app shows one desktop notification for each one that needs an action, and none while a window of Roubo has the focus. A `roubo://project/<projectId>/bench/<benchId>` link opens in the window of that bench while there is one, else in the main window. A click on the notification of a terminal goes to that terminal: in its own window while it is torn off, else on the page of its bench, in the window that opens the link. The main window then shows that page in place of [the pile](#the-needs-response-pile). A click on another notification opens the link of its bench.

### Window layout

The desktop app keeps `window-layout.json` in the `userData` folder of Electron (`~/Library/Application Support/Roubo/` on macOS; a development run uses its own folder). It holds the bounds of each open window by its key, and the split of each bench by `<projectId>:<benchId>`, so all windows share one split for a bench. A change is written after a short delay, and a change that still waits is written when Roubo quits.

On the next start, Roubo opens again each bench window and terminal window that was open at quit, at its bounds, or on a display that is there when its own is gone. It drops the window of a bench that no longer exists. A terminal window then shows the last output of its ended session. A layout file that cannot be read is taken as empty. In a plain browser there are no windows to restore, and the split of each bench is in `localStorage`.

## Session notifications

A bench terminal session is either working, waiting on you, or gone. Roubo turns the last two into bench notifications so a tab you are not looking at can still ask for attention: a **waiting** notification while a session sits idle at a prompt, an **exited** notification when its process ends, and an **unexpected-exit** notification when an agent dies on its own (see below). All three are session-scoped: they carry the session id, and the terminal tab strip renders an indicator on any inactive tab with a matching notification. A waiting session is surfaced on the pane as well, where the terminal shows a `Waiting for your input` strip, which covers the session you are looking at (the one the tab indicator deliberately skips).

### Two waiting-detection mechanisms

**Hook-driven.** The agent tells Roubo it is waiting. Roubo exposes a local endpoint, `POST /api/hooks/claude-notification` (a historical path, kept because shipped plugin manifests point at it), and the agent is configured at launch to call it with its own session id. This is immediate and precise: it fires on a permission prompt or a finished turn rather than on a guess about idleness. An AI coding agent launched from a plugin declares this wiring in its launch descriptor (`capabilities.notification`, `kind: "http-hook"`); Roubo executes the declared workspace write that registers the hook, substituting the real session id and port so the plugin never learns either.

**Quiescence.** No hook, so Roubo infers waiting from silence: if a session's PTY produces no output for a debounce window, it is treated as waiting. A plugin tunes its own window with `capabilities.waitingDetection`, either `quiescence-only` with a `debounceMs`, or `hook-driven` with a `quiescenceFallbackMs` used as a safety net behind its hook (an agent TUI redraws while it works, so the fallback window is deliberately long, defaulting to 8000ms). A session declaring nothing gets the generic 2000ms terminal window and a plain `terminal-waiting` notification.

Each waiting notification records its origin: `hook` when the agent reported the wait, and `quiescence` when Roubo inferred it (see [api.md](./api.md#waiting-notifications-and-their-origin)).

The two compose: a hook-driven agent still arms the quiescence timer, because a hook covers the states the agent knows to report and quiescence covers the rest. There are two exceptions. The first is the hook-wired host session of a live delivery of contract 3 whose agent sends the type of its notifications: its quiescence raises no notification, and neither does an idle hook event or the report of the end of a turn, because its hook reports each permission prompt as one and an idle host waits for the kernel, not for the operator. Until the agent sends a type, the host keeps its quiescence alert.

The second is a session that waits for its own background work. An agent can end its turn while a task that it started still runs, such as a watch of the checks of a pull request, or while a wakeup is scheduled: that work wakes the agent, so nothing is asked of you. When the report of the end of a turn lists such work (see [api.md](./api.md#report-that-a-session-is-waiting-agent-hook)), the report raises no notification, and neither does an idle hook event or quiescence after it. A permission request or a question of the agent still raises one at once. The wait ends with the next report of the end of a turn that lists no such work, with your input and with the end of the session.

No report says whether a task ends by itself, so a dev server looks the same as a watch. The wait therefore has a limit of 15 minutes from the report. A session that is quiet when the limit is over raises its notification then, and the work that was in flight holds back none again in that session, so a dev server does not delay each later turn. Until that happens, each report starts the limit again, also after your input. A scheduled wakeup has the same rule, so a loop that wakes the agent every few minutes raises no notification between its runs. The limit also covers a turn that the background work started and that ends with no report, such as one that an API error stops: its notification comes only when the limit is over.

Output of the session or input into it ends the wait and drops the notification. Two kinds of output do not. The first is the repaint of an agent that reported the wait, which comes right after the report and again some seconds later: only output that goes on for three seconds ends such a wait, as [Dismissal](#dismissal) says. The second is a redraw: a program draws its screen again when its terminal gets a new size, and some do so when the user only looks at the terminal: it reports that it gained or lost focus, or that the mouse moved, scrolled or let a button go. Such a report is no input. Neither is a jig that Roubo writes into the prompt without submitting it, because `jigs.autoExecute` is off: the user has yet to read and send it. So the output of the first second after a new size, the last such report or such a jig does not drop the notification, and output after that second does, when it is no repaint either. The strip stays for the same output, in each window that shows the session, also when the look came from another window. A click is input only when the program asks for focus reports, and then not the click that gives the terminal the focus. Without those reports a click starts the same second, so an answer by click ends the wait only when output comes after that second. That output can be the answer, so it does not count as a repaint. That one-second window also has a limit after a dismissal: when all the output of a program falls into it, the quiet after it raises no new wait.

### Correlation

The session id is minted by Roubo before the agent is asked for anything, so the id in the agent's argv, the id written into its hook configuration, and the id on the session record are all the same value. A hook POST is honoured only when that id names a session that is **still live** and whose agent **declared hook wiring**. Both halves matter: for a plugin agent, eligibility is a property of the launch descriptor rather than of the command name, so no plugin is privileged by what its binary is called, and the live check is what expires a correlation token. An exited session, or one restored from disk after a restart, keeps its record so its scrollback survives, but a POST quoting it is rejected and logged rather than raising a notification.

There is no exception. Roubo removed its own built-in agent launch path in #1114, so a launch descriptor is the only thing that can confer hook eligibility and a command name confers nothing.

### Unexpected exits

An agent that launched fine and later dies on its own is not an ordinary end. Roubo calls an exit unexpected when it comes after the early launch window and is either a nonzero exit code or a signal other than a deliberate stop. A wrapper that supervises the agent reports a killed child as exit code 128 plus the signal number, so `137` is read as `SIGKILL`, which is what an out-of-memory kill looks like. `SIGHUP`, `SIGINT` and `SIGTERM` (codes 129, 130 and 143) count as an ordinary end, as does a clean exit.

An exit inside the early window is judged as a launch failure rather than an unexpected exit, and a signal kill there is reported as one with its signal named. Closing a tab, tearing down a bench and quitting the app never count: Roubo marks the session before it kills the process, so the exit that follows is not classified at all and never raises an unexpected-exit notification.

For an unexpected exit Roubo does four things:

- **Records it** on the terminal session (`unexpectedExit`: the exit code, the signal name, how long the session ran, and when it ended), which is persisted with the session.
- **Logs it** as a warning to `logs/current.log`.
- **Raises** an `agent-exited-unexpectedly` notification in place of the plain exited one, so there is one notice, not two. It is raised by the session itself, so an agent launched automatically for an assigned issue is covered as well.
- **Shows it** in three places: an inline notice on the bench view, a panel and a red line in the terminal pane (replayed on reconnect and after a restart), and an alert mark on the session's tab.

### Dismissal

Waiting notifications are transient by design and clear themselves as soon as the premise stops holding: fresh PTY output that is no redraw dismisses them (the session resumed work), as does typing in the session, or a click that counts as input (you engaged with it), the end of its process and a restart of the server. An agent that reported a wait repaints its prompt after the report, so its output dismisses the notification only when it goes on for three seconds, as that of an agent at work does. A look does not end a wait. A window that shows the terminal and has the focus only marks its waiting notification as seen, and the top card of [the pile](#the-needs-response-pile) does not do that. A seen wait asks for no more attention: it has no mark on a tab, a bench or a project, no app badge and no desktop notification. The strip in each terminal of the session and the card of the pile stay until the wait ends, also after a tear off, after a Return and in a second window. **Dismiss** in the pile ends an inferred wait. When the agent reports a seen wait again, it alerts again, and its age in the pile starts again. Exited notifications are sticky and stay until dismissed, because a process does not un-exit. A window that shows the terminal and has the focus dismisses them. The top card of the pile does that only for a terminal that you chose, because the card goes away by itself when its agent exits. You choose one when you raise the card, press the tab of the terminal, go to its pane or launch it. An unexpected-exit notification is the one session-scoped notification that opening its terminal does not clear: it stays until you dismiss it from the bench view.

## The needs-response pile

While a terminal of any registered project waits for you, the main window shows a pile in place of the dashboard: on All Benches, on Projects and on the Benches page of a project with a valid config. A browser tab counts as the main window. There is one card for each bench with a waiting terminal, the longest wait on top. The top card is the live bench view with that terminal active, so you answer in place. A lower card shows only its title bar: the project, the bench, each waiting terminal with `signalled` (origin `hook`) or `inferred` (origin `quiescence`), and the age of the longest wait. A press on it raises the card.

The server stores nothing about the pile: the client builds it from the bench notifications and the terminal lists. The top card stays until its bench waits no more or you raise another one. The first key of an answer already ends the wait on the server, so the card also stays while you type in it, until you pause for three seconds or the focus leaves it. It stays too while a dialog is open or a change is in progress, and until then you cannot raise another card or press **Show benches**, because the card shows the result of the change. A new card takes no focus, and the first one does not replace the dashboard while you are in a text field of it or a dialog is open. **Dismiss**, on a title bar, drops the inferred waits of that bench.

**Show benches** brings the dashboard back and hides the pile. The sidebar then shows **Needs a response** with the number of benches that wait. The pile stays hidden, also when another bench starts to wait, until you press that or reload the page. When a change in the dashboard is still in progress, the pile comes back after it, and **Needs a response** stays until then.

## Terminal keyboard, clipboard and links

A bench terminal is xterm.js, bridged over a WebSocket to a PTY on the server; the byte path between
them does not inspect or filter anything a process writes.

A terminal sends the keys to its program, also `Tab`, `Shift+Tab` and `Escape`. So one key belongs to
Roubo: `Ctrl+Shift+G`, on macOS too, moves the focus from a terminal to the tab of its session. From
there `Tab` goes on to the other tabs, the pane menus and the separators. xterm has no byte sequence
for that key, so no program loses one. The pane shows the key while its terminal has the focus, except
while it reconnects, and a screen reader gets it as the description of the terminal. A terminal in a
window of its own has no tab there, so the key moves the focus to **Return** in the header.

`Enter` or `Space` on the tab moves the focus into the terminal, and so do some items of the pane
menu. The user can still hold that key when the focus arrives. So a terminal gives its program only
the keys that went down in it: the repeats of any other key stop there until the user releases it.
While the terminal is in a window of its own, the focus goes to **Return** in its placeholder.

Two features need the Electron host to honour sequences xterm itself only parses:

An agent copies by writing an `OSC 52` clipboard sequence. Roubo registers a write-only handler for
it, routed through Electron's main process so a write still reaches the clipboard when the window is
in the background (`navigator.clipboard.writeText` otherwise rejects on an unfocused document). A
read query (`OSC 52 ; c ; ?`) is recognised and never answered, so a bench cannot read back whatever
the user last copied on the host; in the browser-served client, where there is no Electron bridge,
writes fall back to `navigator.clipboard` and reads are equally unimplemented.

An agent TUI that enables mouse reporting makes xterm route click-drag to the program instead of
selecting. The modifier that overrides this is Shift off macOS and Option on macOS; once a selection
exists, the platform copy shortcut (`Cmd+C` or the Electron Edit menu) copies it as normal.

Links come from plain text matching a URL pattern and from `OSC 8` hyperlinks (`http` and `https`
only). Both open in the system browser rather than a new Electron window. An `OSC 8` label can differ
from its URL, so hovering over one shows the destination.

## API

Roubo's UI is a React frontend that calls the same REST API any external tool can use. This is intentional: AI coding agents (see [Supported AI coding tools](../README.md#supported-ai-coding-tools)) can self-serve benches by hitting the API directly.

The API is JSON, mounted under `/api/*`, binds to the loopback addresses `127.0.0.1` and `::1` only (port 3333 in the Electron app, 3335 in `npm run dev`), and has no authentication on bench, project, component, or tool routes. Real-time bench and notification events stream over Server-Sent Events at `GET /api/notifications/stream`; terminal sessions use a WebSocket at `WS /ws/terminal/:sessionId`.

All windows of the app share one connection to that event stream. A browser allows six HTTP/1.1 connections to one host, and a stream holds one for as long as it is open, so with a stream for each window the sixth one would leave none for other requests. The window that holds a web lock opens the stream and passes each event to the others. The server does not send an event again, and a page reads its data a moment before the first open of the stream. So on that open each window reads the benches again, and shows the desktop notifications that were raised since its page began to load. When the window with the lock closes, the next window takes the lock, opens the stream and tells each window to read again what the lost events can have changed ([`notification-stream.ts`](../client/src/lib/notification-stream.ts)).

The full endpoint reference, with request and response shapes, error codes, status code matrix, and a worked end-to-end curl example, lives in [docs/api.md](./api.md). The complete route list, including admin-only and UI-helper endpoints, is generated from the source into [docs/routes.md](./routes.md); the handlers themselves live in [`server/routes/`](../server/routes/), and [`client/src/lib/api.ts`](../client/src/lib/api.ts) is the typed client for the surface the UI actually uses.

## Process model

Roubo runs as a single Electron app that bundles three things:

1. **The Express server**, which exposes the API, owns the state, manages worktrees, supervises processes, and talks to Docker.
2. **The static client**, a React SPA served by the same Express process.
3. **Electron**, which shows the above in [desktop windows](#windows-and-sessions) and handles `roubo://` deep links that open a project's bench.

In dev mode the client runs separately on Vite's dev server and proxies API calls to the Express process. In production, the SPA is built once and served directly.

There is no remote server, no telemetry, no account. Everything is local to your machine.

## What Roubo isn't

Roubo isn't a CI system, a deployment tool, or a remote dev environment. It deliberately does one thing: stand up isolated local environments off your existing repo, fast, and let you run more than one at once. Anything past that (building, deploying, running on someone else's machine) is out of scope.
