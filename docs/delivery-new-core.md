# The Delivery tab of the new delivery core

A Spec Bench shows one delivery in its **Delivery** tab. The new delivery core writes observation contract 3.0.0, and a delivery of that contract has its own tab: a header, the line **Main session**, a strip of what needs you, a stack board and a rail.

The tab reads one file, the record of the delivery, at `.specifications/<slug>/delivery-observation.json` in the bench workspace. The facts of the delivery come from that file. Events fill only the timeline of a unit and the digest, so a delivery whose events never reached the bench shows the same header, board and rail.

The tab sends controls to the kernel too: it steers the delivery, switches its mode, pauses, resumes and winds it down, and gives the final approval. See [Control the delivery](#control-the-delivery).

## Contract versions

Roubo reads two major versions of the record.

| Record version                                  | What the Delivery tab shows                |
| ----------------------------------------------- | ------------------------------------------ |
| Major 1 (the old contract)                      | The old Delivery tab, unchanged            |
| Major 3 (any `3.x.y`)                           | The tab that this page describes           |
| Any other major, such as `2.0.0` or `4.0.0`     | The [version message](#an-unknown-version) |
| No record file                                  | [The set-up](#a-bench-with-no-delivery)    |
| No readable version, or a file that is not JSON | [The read error](#a-record-with-an-error)  |

A version selector reads the major version that the record names (`contract` in contract 3, `schemaVersion` or the version in `$schema` in the old contract) and picks the reader. Events are selected the same way: Roubo takes events of major 2 (the old contract) and major 3.

A record of a later minor of major 3 reads, and Roubo ignores a key that it does not know. The closed lists of the contract, such as the phases and the states of a layer, stay closed: a new value there is a read error. The wait reasons are the exception, and a new one shows by its name.

The tab reads the record again as it changes, so a later delivery of another contract changes the tab with no reload. The bench card and the TestBench follow the same choice:

- For a record of contract 3, the card shows the phase and the open layers, and offers **Open delivery**.
- For a version that Roubo does not read, the card reads `Contract version <version> is not read here`, and for a record that cannot be read it reads `The delivery record cannot be read`. Both offer **Open bench** only.
- In each of these three cases the TestBench shows the cases read-only, with no gate sitting.

The **Set up Spec Bench** dialog also reads a committed record of contract 3, and shows its phase and its progress.

### An unknown version

For a record of a major that Roubo does not read, the tab shows:

- the heading `This record has contract version <version>`
- `This version of Roubo reads the major versions 1 and 3. It shows no data of this delivery and sends no control to it.`
- `Update Roubo to read it. The delivery itself continues in its session.`
- the path of the record file

It shows no data of the delivery and no control.

### A record with an error

The delivery core can be writing the file as Roubo reads it. A record that cannot be read, or that does not match the contract, keeps the last good view for up to 10 seconds. After that the tab shows **The delivery record cannot be read**, with the problem and the path of the file, and reads the file again on its own. A record path that leads outside the spec folder, such as through a symbolic link, gives the error at once.

## A bench with no delivery

With no record file, the tab shows **No delivery on this bench** above the delivery start-up: the phase of the start-up, the time since the session started, the number of units and gates in the spec, and each start-up step. While the session waits for your answer, **Open the terminal** takes you to it. On a bench that launches its own delivery, **Launch the delivery session** shows when the launch failed or stalled, or when the session ended with no record. A missing record is a wait and not a fault, so the tab shows no read error. The start-up itself still shows as an error a launch that failed or a session that ended with no record.

## The layout of the tab

From the top, the tab holds the header, the line **Main session**, the strip of what needs you, then the stack board with the rail beside it. On a narrow tab the rail moves under the board.

A layer of the board opens the [unit view](#the-unit-view), the button of the rail opens [Cases, time and digest](#cases-time-and-digest), and **Steer** in the header opens [the steer screen](#steer-the-delivery). Each keeps the header and the line **Main session**, and takes the place of the strip, the board and the rail. **Back to the stacks** returns to the board.

While the delivery waits for the final approval, a summary of the delivery takes the place of the board. Once it is complete, the summary stays and the strip goes.

## The header

The header shows:

- the slug of the spec
- the phase of the delivery: planning, awaiting confirmation, running, paused, winding down, wound down, verifying, awaiting approval or complete
- the open layers against the open cap, with the count of the ready ones, such as `4 of 5 open · 2 ready`, and a meter with one segment for each place under the cap
- the mode, `attended` or `auto`
- the controls of the delivery that its phase permits (see [Control the delivery](#control-the-delivery))

## The line "Main session"

The main session is the session of the AI coding agent that runs the delivery. Its line shows the state of that session, its permission mode, the work in progress, what the kernel waits for and the last sign of life of the host.

### States

The line shows one state. The first row that applies wins.

| State                 | When                                                           |
| --------------------- | -------------------------------------------------------------- |
| asks for a permission | The session asks you for a permission                          |
| done                  | The phase is wound down or complete; the line names the phase  |
| stopped               | The last sign of life of the host is more than 120 seconds old |
| waits at its prompt   | The session is idle at its prompt                              |
| running               | None of the above                                              |

A live host gives a sign of life each 30 seconds. The tab counts on each second from the time of the last read, so a stopped host shows with no new record.

Roubo does not yet detect what a session asks of you. On a real bench the line therefore never reads `asks for a permission` or `waits at its prompt`, and the strip lists no permission request. The terminal of the session shows both.

### The permission mode, the work and the waits

- **Permission mode**: the mode that the record names for the host session, as it is written. It is left out when the record names none.
- **Work**: each agent that runs or was lost, by its role and its unit, with the time it has run, such as `coder of WU-007 · 12 min` or `verifier of the gate WU-006`. A lost agent is marked `lost`. With no agent the line reads `no agent runs`.
- **Kernel waits for**: the open yield of the host, then the waits of the layers that are not merged, grouped by reason. With neither it reads `nothing`.

A yield that has been open for more than 60 minutes adds a warning. The warning does not call the host stopped: a host with an old yield can still give a sign of life.

## What needs you

The strip under the line lists each thing that waits for you, the most urgent first:

1. **permission request**: the session asks for a permission
2. **host stopped**: as in the line above
3. **ledger changed**: the ledger changed outside the kernel, and the kernel goes on once you accept the change
4. **can merge**: each layer that can merge, in the order of the record, with a link to its pull request
5. **open decision**: each decision that waits for you, the oldest first
6. **final approval**: the delivery is in the phase awaiting approval. **Give the final approval** sends the approval

Each item names its kind in text, and shows its age where the record gives a start time. With no item, the strip reads `Nothing needs you now`.

The link to a pull request opens only a URL that starts with `https://github.com/`. For any other URL the strip names the pull request with no link.

## The stack board

The board shows each stack of the delivery as a column on the trunk. It scrolls inside its panel and opens at the trunk, and the names of the stacks stay in sight as you scroll.

### Columns

- A column is headed by the id of the stack and its repository, and by the status of the stack when it is not open.
- The layers go up from the trunk in the order of the record, so the first layer stands lowest.
- The stacks that hold a layer that can merge come first. The rest keep the order of the record.
- A merged layer leaves its column. The foot of the column counts the merged layers and names the three newest.
- A column shows its lowest planned layer and folds the planned layers above it under `<count> more planned`. An open fold stays open as the record changes.

### A layer

Each layer shows its unit, its state (planned, open, published, ready or conflict), the title of the unit, and then, where they apply:

- `can merge`, for a ready layer that stands on the trunk
- its [obligation](#the-obligation-of-a-layer)
- its [wait](#wait-reasons), with the age of the wait and what it waits on
- the [layers that must merge first](#layers-that-must-merge-first)

### Wait reasons

| Reason in the record    | Text on the layer                              |
| ----------------------- | ---------------------------------------------- |
| `ledger_change`         | waits for you to accept a change of the ledger |
| `paused`                | waits while the delivery is paused             |
| `fault`                 | waits for a fault to clear                     |
| `operator_confirmation` | waits for you to confirm                       |
| `dependency`            | waits for the units it depends on              |
| `cap`                   | waits for a place under the open cap           |
| `slot`                  | waits for a free place to run its agent        |
| `agent`                 | waits for its agent                            |
| `conflict`              | waits for a conflict to be resolved            |
| `forge`                 | waits for the forge                            |
| `approval`              | waits for an approval                          |
| `operator_merge`        | waits for you to merge it                      |
| `operator_decision`     | waits for your decision                        |

A reason that this list does not hold reads `waits: <reason>`.

### The obligation of a layer

A layer that owes something says what it owes, who discharges it and, from round 1, the round against the round limit of the delivery, such as `owes rework · coder, round 1 of 3`. The operator reads as `you`. The name is left out when no one owes it, or when it only repeats what is owed.

### Layers that must merge first

A ready layer that does not stand on the trunk names each layer under it that has to merge before it can, lowest first, such as `merge WU-001, WU-002 first`. A layer of another stack is named with its stack. When each layer under it merged but the layer still has a base, it reads `each layer under it merged: the kernel must still move it onto the trunk`.

### The unit view

Press a layer to open its unit. The first panel is the timeline: the events of the unit that the bench holds, oldest first, each with its age. The second holds the facts of the unit from the record (what it owes, its layer, its wait, its status, the number of its pull request, its checks, attempt, kind, agent and cost) and its rounds against the round limit, with the result of each round that the timeline names.

## The rail

The rail holds the number of decisions that wait for you with their questions, the part **Cost and time**, and the button **Cases, time and digest**. Beside the board, the rail is no taller than the board and scrolls inside.

### Cost

The cost so far against the soft budget, such as `USD 21.40 of USD 60`, with a meter. Above the budget the rail says by how much, such as `USD 4.60 above the soft budget`. The budget is soft: going over it stops nothing. A delivery with no budget shows the cost alone, with `no soft budget`.

### Run time against the estimate

The run time against the estimate of the plan, such as `3 h 40 min of 9 h 30 min`. The times come from the server, and a time of day is in UTC.

| The run         | What the rail adds                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------ |
| Has not started | Nothing: it reads `The run has not started`                                                      |
| Goes on         | The expected finish, and how far it is behind or ahead of the estimate. A pause does not stop it |
| Has ended       | How far it was over or under the estimate                                                        |
| Was wound down  | Nothing: the run time shows alone, since the delivery stopped before its plan was done           |

While the run goes on, the rail also says when the plan has no estimate or the record has no remaining time. A run that ended with no estimate in the plan shows its run time alone.

### Time split

The time of the units added together, split into **Agent working**, **Checks**, **Waiting on your merge**, **Kernel** and **Other wait**, with a bar and one line for each. Where the record has them, it also shows the share of the run with no agent working and the median time of a unit from its start to its merge.

## Control the delivery

Each control goes to the kernel, which reads it at its next read of the controls. The header offers only the controls that the phase of the delivery permits:

| Control                 | Open in the phases                                                                           |
| ----------------------- | -------------------------------------------------------------------------------------------- |
| **Steer**               | each phase but wound down and complete                                                       |
| **Switch to auto mode** | each phase but wound down and complete; in auto mode the button switches to the attended one |
| **Pause**               | running and verifying                                                                        |
| **Resume**              | paused and wound down                                                                        |
| **Wind down**           | awaiting confirmation, running, paused and verifying                                         |
| final approval          | awaiting approval only, as the action of the item in the strip                               |

A complete delivery takes no more controls.

The last control of the header shows its state under the buttons: **sent** until the kernel handles it, then **applied**, or **refused** with the reason of the kernel. The header then shows the phase and the mode that the kernel wrote. The bench keeps the last 50 controls of the delivery of its record, so a reload of the page shows the same states.

A resume of a paused delivery goes to the host that paused it, and Roubo starts no second host session. A wound-down delivery has no host, so its resume starts one host session first and then sends the resume to it. While a session of the bench is still open, the resume of a wound-down delivery is refused and starts nothing: close that session first. When the agent plugin no longer declares the model or the effort that the bench keeps, the start is refused, and the bench opens the dialog of the model: choose another, and the dialog sends the resume again.

### Steer the delivery

**Steer** opens the steer screen. Write a note, choose the units it is for, and press **Send the note**. With no unit chosen, the note goes to each unit. Each note shows its state and, once the kernel applies it, the directive that the kernel wrote from it. A directive that came from no note of the bench, such as one from the session, shows on its own. The screen also lists each control that the bench sent, the newest first, with its state.

## Cases, time and digest

The button of the rail opens three panels.

- **Since your last visit**: what changed in the delivery since you last looked, grouped into the delivery, units, decisions, gates and drift. The first visit lists nothing. The list is read once each time the screen opens. **Mark seen** marks what the list covers, and the list then holds only what arrived after it was read. A change that arrives while the screen is open stays unseen until a list that holds it is marked. A complete digest with nothing to list marks itself seen. A digest that cannot list each change waits for **Mark seen**.
- **Cases**: each case of the test plan of the workspace with its result, and the count of each result. Retired and superseded cases are left out, and a result for a case that changed since it was judged shows as stale. The view is read-only.
- **Time of each unit**: each unit of the plan with its status, time and cost. **Open** takes you to the unit view.

The digest and the timeline come from the events that the server holds in memory: up to 2,000 for each delivery. When that log no longer holds each event since your last visit, as after a restart of the server, the digest says that it cannot list each change. It then adds from the record each decision and each layer that waits for you.

## Open each screen from a fixture record

For development and tests, each screen of the tab can be opened from a fixture file, with no project, bench or delivery. Start Roubo from source with `ROUBO_E2E=1`:

```bash
env -u ROUBO_PRODUCTION -u ROUBO_PORT ROUBO_E2E=1 npm run dev
```

Then open the fixture bench with the name of a screen in `delivery-state`:

```text
http://localhost:3334/projects/demo/benches/fixture?delivery-state=delivery
```

The fixture files are in [`shared/delivery-v3/fixtures/screens/`](../shared/delivery-v3/fixtures/screens/), one `<screen>.json` for each screen:

| `delivery-state` | The screen                                 |
| ---------------- | ------------------------------------------ |
| `delivery`       | The tab with its board and rail            |
| `session-long`   | The line "Main session" with a lot of work |
| `nothing`        | A delivery where nothing needs you         |
| `unit`           | The unit view                              |
| `digest`         | Cases, time and digest                     |
| `steer`          | The steer screen                           |
| `paused`         | A paused delivery                          |
| `wound-down`     | A wound-down delivery                      |
| `approval`       | The final approval                         |
| `complete`       | A complete delivery                        |
| `no-delivery`    | A bench with no delivery                   |
| `version`        | The version message                        |

A fixture file holds four keys, and may hold a fifth, `history`:

- `record`: a record of contract 3, a record of a major that Roubo does not read, or `null` for no record
- `controls`: the controls of the view that the kernel has not handled
- `history`: the controls that the bench sent, handled or not. Without it, the history is the `controls`
- `session`: the main session, with its state and what it asks of you
- `open`: what the tab opens, or `null` to open nothing. It is an object with `kind` (`"view"`), `name` (such as `"unit"`, `"digest"` or `"steer"`) and `subject`: the unit that the unit view shows, such as `"WU-002"`, or `null` for the digest and the steer screen

The fixture screens draw with the same components as a real bench. Ages count from the time of the record, so they do not change from one run to the next. A name with no file shows `No fixture for <screen>`, and a file that does not pass its check shows **The fixture cannot be read**.

The server holds the project `demo` and its bench `fixture` in memory only. Without `ROUBO_E2E=1` nothing registers them, and the path behaves as for any other bench. `ROUBO_E2E=1` is the switch of the end-to-end harness, so it changes more than this page covers. The server refuses to start when `ROUBO_PRODUCTION` is also set, which is why the command above unsets it. It also unsets `ROUBO_PORT`, which a bench terminal can carry too.
