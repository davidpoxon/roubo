# The Delivery tab of the new delivery core

A Spec Bench shows one delivery in its **Delivery** tab. The new delivery core writes observation contract 3, which Roubo reads in the versions 3.0.0, 3.1.0, 3.2.0, 3.3.0 and 3.4.0, and a delivery of that contract has its own tab: a header, the line **Main session**, a strip of what needs you, a stack board and a rail.

The tab reads one file, the record of the delivery, at `.specifications/<slug>/delivery-observation.json` in the bench workspace. The facts of the delivery come from that file. The card of a visual case also shows two images, which the kernel keeps in the folder of the delivery (see [The decision card](#the-decision-card)). Events fill only the timeline of a unit and the digest, so a delivery whose events never reached the bench shows the same header, board and rail.

The tab sends controls to the kernel too. It confirms the plan and a plan that a change of the spec proposes later, answers the decisions, steers the delivery, adds a bug, promotes or leaves a finding, withdraws a directive, changes its open cap and its round limit, switches its mode, pauses, resumes and winds it down, accepts a changed ledger, and gives the final approval. See [Confirm the plan](#confirm-the-plan), [Decisions](#decisions), [Control the delivery](#control-the-delivery) and [Accept a changed ledger](#accept-a-changed-ledger).

The page follows a delivery in order: [set up the delivery](#set-up-a-delivery), [confirm the plan](#confirm-the-plan), watch and [answer](#decisions) while it runs, [merge each layer on the forge](#merge-on-the-forge), [steer and control](#control-the-delivery) it, and [give the final approval](#the-final-approval). [A first delivery, step by step](#a-first-delivery-step-by-step) puts the same steps in one list.

## What you do and what Roubo does

- **You merge each layer on the forge.** Roubo starts no merge command and has no merge route. The button **Merge on GitHub** opens the pull request of a layer in your browser, and you merge it there, one layer at a time. See [Merge on the forge](#merge-on-the-forge).
- **The kernel moves the work.** It reads the controls that the tab writes, and it writes the record that the tab reads. A control that the tab sent shows as [sent, applied or refused](#the-state-of-a-control).
- **The Roubo API has no authentication.** The bench, project, component and tool routes, and the routes of the bench that write a delivery control, trust the machine: the server listens on the loopback addresses `127.0.0.1` and `::1` only, and each program on that machine can call a route, also one that writes a control. Do not expose the port of Roubo to a network that you do not trust. See [Authentication](./api.md#authentication).

## Set up a delivery

The **Set up Spec Bench** dialog starts a delivery in the mode **Launch a delivery**. Each delivery runs with the skill `/product-dev:deliver-spec`, the one delivery skill. The launch prompt starts with that skill: `Use the skill /product-dev:deliver-spec to deliver the spec <slug>.`. A resume names the delivery too: `Use the skill /product-dev:deliver-spec to resume the delivery <id> of the spec <slug>.`.

The dialog offers the **Model** and the **Effort** of the main session. Each shows only when the delivery agent declares it in its configuration schema, and its menu holds the values that the agent declares. A line under them says `For the main session only. This bench keeps the choice for each relaunch.`, and it adds that the models of the units come from the plan, and that you set them at the plan confirmation. The first entry of each menu keeps the setting of the project or of Roubo, and names it, such as `Project setting · <value>`, `Roubo setting · <value>` or `Agent default`. A choice reaches the agent as a setting of that launch, above the settings of the project and of Roubo. With no choice, the bench stores no key for the field. The bench keeps the choice, so a later relaunch starts with it. A value that the delivery agent does not declare is refused with `INVALID_AGENT_PARAMS` (status 400), and no bench is created.

## Contract versions

Roubo reads one major version of the record.

| Record version                                  | What the Delivery tab shows                |
| ----------------------------------------------- | ------------------------------------------ |
| Major 3 (any `3.x.y`)                           | The tab that this page describes           |
| Any other major, such as `2.0.0` or `4.0.0`     | The [version message](#an-unknown-version) |
| No record file, or a record of major 1          | [The set-up](#a-bench-with-no-delivery)    |
| No readable version, or a file that is not JSON | [The read error](#a-record-with-an-error)  |

Contract 3.1.0 adds the [adjustments](#adjustments) to the record, and three controls: `fix.add` (**Add a bug**), `finding.promote` (**Promote**) and `steering.withdraw` (**Withdraw**). A delivery whose record has contract 3.0.0 shows no adjustments and takes none of these three controls. Its header has no link **Adjustments**, its steer screen has no button **Withdraw**, and its strip has no item **A new plan waits for you**.

Contract 3.4.0 adds the mark of a finding that needs a person, and the control `finding.leave` (**Leave it**). A record of an older contract has neither one.

A version selector reads the major version that the record names. Roubo takes only events of major 3.

A record of a later minor of major 3 reads, and Roubo ignores a key that it does not know. The closed lists of the contract, such as the phases and the states of a layer, stay closed: a new value there is a read error. The wait reasons, and the kind, the source and the effect of an adjustment, are the exceptions: a new one shows by its name.

The tab reads the record again as it changes, so a later delivery changes the tab with no reload. The bench card and the TestBench follow the same choice:

- For a record of contract 3, the card shows the phase and the open layers, and offers **Open delivery**.
- For a version that Roubo does not read, the card reads `Contract version <version> is not read here`, and for a record that cannot be read it reads `The delivery record cannot be read`. Both offer **Open bench** only.
- In each of these cases the TestBench shows the cases read-only.

The **Set up Spec Bench** dialog also reads a committed record of contract 3, and shows its phase and its progress.

### An unknown version

For a record of a major that Roubo does not read, the tab shows:

- the heading `This record has contract version <version>`
- `This version of Roubo reads the major version 3. It shows no data of this delivery and sends no control to it.`
- `Update Roubo to read it. The delivery itself continues in its session.`
- the path of the record file

It shows no data of the delivery and no control.

### A record with an error

The delivery core can be writing the file as Roubo reads it. A record that cannot be read, or that does not match the contract, keeps the last good view for up to 10 seconds. After that the tab shows **The delivery record cannot be read**, with the problem and the path of the file, and reads the file again on its own. A record path that leads outside the spec folder, such as through a symbolic link, gives the error at once.

## A bench with no delivery

With no record file, or with a record of major 1, the tab shows **No delivery on this bench** above the delivery start-up: the phase of the start-up, the time since the session started, the number of units and gates in the spec, and each start-up step. While the session waits for your answer, **Open the terminal** takes you to it. On a bench that launches its own delivery, **Launch the delivery session** shows when the launch failed or stalled, or when the session ended with no record. A missing record is a wait and not a fault, so the tab shows no read error. The start-up itself still shows as an error a launch that failed or a session that ended with no record.

## The layout of the tab

From the top, the tab holds the header, the line **Main session**, the strip of what needs you, the panel [**Agents**](#the-agents), then the stack board with the rail beside it. On a narrow tab the rail moves under the board.

The title of a layer of the board opens the [unit view](#the-unit-view). The header has these links: **Dependencies** opens [the dependency map](#the-dependency-map), **Cases, time and digest** opens [that screen](#cases-time-and-digest), **Adjustments** opens [the adjustments](#adjustments), and **Steer and control** opens [the steer screen](#steer-the-delivery). The link of the open view is marked as the current one. Each keeps the header and the line **Main session**, and takes the place of the strip, the agents, the board and the rail. **Back to the board** returns to the board.

While the delivery waits for the final approval, a summary of the delivery takes the place of the board, and the rail holds **Cost and time**, under **Decided for you** while a decision is left to review and **Findings to review** while a finding waits. Once it is complete, the summary stays, and the strip goes.

## Confirm the plan

A record in the phase awaiting confirmation shows the plan view in place of the strip, the board and the rail. The header and the line **Main session** stay. The plan fills the tab, with the confirmation beside it. The delivery does not start until you confirm.

The plan view has two columns. A notice of a changed or refused plan stands above both (see [A changed plan](#a-changed-plan)).

The first column shows:

- **Roles**: each role with what it does, its model and its effort, and **Change role**
- **Plan**: the number of the units, the stacks and the gates, with the hash of the plan in the head. Under it is a table with a group of rows for each stack, and a group for the gates. A row of a unit has its id, its title, its kind and size, its model, its effort, where these two come from, its cost and its time. The cost and the time are each a range, and a plan of contract 3.0.0 or 3.1.0 has one value for each. **From** reads `table` for a pair of the staffing table, `you` for a pair that you changed, and `not known` when the plan does not say, as in a plan of contract 3.0.0 or 3.1.0. The text above the table says how many past deliveries the ranges come from. With the mode auto chosen, a plan from contract 3.4.0 on also names there the stacks that the delivery builds in parallel and then puts on each other, and the unit that needs them. A unit with no size reads `no size` and counts as medium. The head of a stack names its repository.

The second column holds the parts below, from the top:

- **Settings**, read-only, with their source `from the options of init`: the open cap, the round limit, the branch prefix, the tracker, and a line that says whether an API key is allowed. With the mode auto chosen, the open cap reads `none in auto mode`, with the cap of attended mode beside it. The plan has no input for a setting. After the start, the open cap and the round limit change through their own control in the screen **Steer and control** (see [Change the settings of a running delivery](#change-the-settings-of-a-running-delivery)). The other settings stay as init set them.
- **Permission mode**: the mode that the record names for the agents of the delivery, as a badge beside **Each agent**, with its source when the record names one, such as `from the option of init`. The modes `manual` and `dontAsk` deny each call that needs an approval, so for them the panel warns `Each call that needs an approval is denied`, and the text under it names the mode. An agent that is denied a call cannot do the work that needs it, so read the warning before you confirm.
  - From contract 3.3.0, the panel has a choice of the mode. It starts with the mode of the record, and **Confirm the plan** sends your choice with the plan. The choice has `bypassPermissions` only when the record already has it.
  - For an older record the mode is read-only, and the confirmation sends none.
- **Estimates**: the **Cost**, the **Agent time** and the **Active run time**, each as a rough range such as `USD 31 to 68`. The group **Not in the estimates** has a range for **Fix units** and one for **Wait for you**, which come from the past deliveries alone. An estimate that the kernel cannot give reads `not known`. That is each one when the project has no past delivery of the new core, and the panel says so. A note names each model that has no price: its units have no cost, and the cost range leaves them out. A plan of contract 3.0.0 or 3.1.0 shows one value for each estimate, and has no group **Not in the estimates**.
- **Confirm**: the limit **At a time**, with who chose it when the record says so: `3 units, chosen from the plan`, or `3 units, fixed when the delivery started`. Then **Your changes**, which names each change of a model or an effort that you made. Then **Soft budget in USD** and **Mode** (`attended` or `auto`), which the confirmation sends with the plan, and **Confirm the plan**. The line under the button says what the confirmation does, or why it is not available.

### Change the plan

- **Change role** sets the model and the effort of a role. It goes to the kernel at once as a plan edit, and the confirmation waits until the kernel writes the plan of the edit. It then opens again with the new plan, and the new plan needs no second look when your own role edits are its only change.
- The model and the effort of a unit change in the plan view, and the confirmation sends each such change as an override. A unit that is marked `your change` has one. A unit whose plan names no model or no effort takes the value of its role, and a field that the plan does not name shows **Not set** until you set it. Set both fields of a unit that the plan leaves open before you confirm: the bench never sends a value that you did not choose.

### A changed plan

The kernel can write another plan while you read the first one. The tab keeps the plan that you saw first. When the record holds another plan, it:

- shows the notice **The plan changed after you saw it** above both columns. The notice names the new plan and each change, such as `Plan a2 has 3 changes: WU-005 changed, WU-009 is new, and WU-004 now needs WU-009.`, and each unit that left the plan
- marks each changed unit with a **changed** badge, and each unit that the new plan adds with **new**. Under the title of the unit, a line says what changed, such as the units that it needs now and the cost that it had. A unit whose only change is the units that it waits for has no badge: the notice names it. The figures of the panel **Estimates** carry no badge, as they follow from the units
- shows **Use the new plan** in place of **Confirm the plan**. Your budget, your mode and your changes of a model or an effort stay. The confirmation opens one second after you press it, so a double click does not confirm the new plan

The confirmation names the hash of the plan that you saw. When the record holds another hash, the bench answers 409 `PLAN_CHANGED` and writes no control, so the kernel never receives a confirmation of a plan that you have not seen. A confirmation that the kernel itself refuses shows in the same notice, with the title **The kernel refused your confirmation**, the reason of the kernel and the line `The delivery did not start.`

Once you confirm, the control shows as [sent or refused](#the-state-of-a-control). The delivery starts when the kernel applies it, and the tab shows the board in its place.

### A new plan during the run

A change of the spec can give a new plan while the delivery runs, in a delivery of contract 3.1.0. The strip then shows the item **A new plan waits for you**, and the board keeps the stacks of the confirmed plan. The confirmed plan runs on, and the units of the change wait until you confirm the new plan. A plan that the kernel refused gives no item.

**Review the new plan** opens a dialog with the text of the plan, its hash and the reason of the kernel, when it gives one. **Confirm plan** with the start of the hash, such as **Confirm plan b81d07c**, confirms exactly that plan. The confirmation changes the plan only: it has no change of a model or an effort, and the soft budget and the mode stay as the record has them. **Not now** closes the dialog and sends nothing, and the item stays in the strip. The dialog closes when the record has no open proposal, such as after the kernel applied your confirmation or withdrew the plan.

- When the plan changes while the dialog is open, the dialog shows the new text under the notice **The plan changed while you read it**, with **Use the new plan** in place of **Confirm plan**. Read the new text and press it, and the confirmation opens again one second later. The bench answers 409 `PLAN_CHANGED` to a confirmation of the earlier plan and writes no control.
- The confirmation is open in the phases running and paused. In another phase the dialog has no **Confirm plan**, and says so.
- The record has no field for the hash of a new plan. Roubo reads the hash from the text that the kernel wrote: the end of the title of the adjustment, or its reason once the confirmed plan changed after the proposal. When that text has no full hash, the dialog has no **Confirm plan**: confirm the plan in the main session with `plan.confirm`. The bench answers 409 `PLAN_HASH_UNREAD` to a confirmation of such a plan.
- After you switched the mode, the confirmation waits until the kernel has applied the switch, because it would set the old mode back. The bench answers 409 `MODE_PENDING` to a confirmation before that.

## The header

The header is one line. It shows:

- the slug of the spec
- the phase of the delivery, with a dot: planning, awaiting confirmation, running, paused, winding down, wound down, verifying, awaiting approval or complete. While the host gives no sign of life, it reads `host stopped` in place of the phase
- the open layers against the open cap, with the count of the ready ones, such as `4 of 5 open · 2 ready`, and a meter with one segment for each place under the cap. The count and the meter are left out before the plan is confirmed and once the delivery is complete
- the mode, `attended` or `auto`
- the count of the changes of the ledger that you accepted, such as `2 repairs accepted`. It is left out when there is none
- the links **Dependencies**, **Cases, time and digest**, **Adjustments** and **Steer and control**. **Cases, time and digest** is left out before the plan is confirmed, **Adjustments** for a delivery of a contract before 3.1.0, and **Steer and control** when the phase takes no control (see [Control the delivery](#control-the-delivery))

## The line "Main session"

The main session is the session of the AI coding agent that runs the delivery. Its line shows the state of that session, its permission mode, the work in progress and the last sign of life of the host. What a layer waits for shows on the [layer](#wait-reasons).

### States

The line is one row. It shows one state as a sentence, with a dot. The first row that applies wins.

| State                                 | When                                                              |
| ------------------------------------- | ----------------------------------------------------------------- |
| Asks for a permission in the terminal | The session asks you for a permission                             |
| Ended after the wind-down             | The phase is wound down                                           |
| The delivery is complete              | The phase is complete                                             |
| Stopped                               | The last sign of life of the host is more than 120 seconds old    |
| Waits for you to accept the ledger    | The ledger changed outside the kernel                             |
| Waits for you to correct the ledger   | The kernel cannot read the changed ledger                         |
| Paused                                | The phase is paused                                               |
| Waits for your final approval         | The phase is awaiting approval                                    |
| Waits for you to confirm the plan     | The phase is awaiting confirmation                                |
| Waits at its prompt                   | The session is idle at its prompt                                 |
| Waits for `<what>`                    | Each agent waits, see [An agent that waits](#an-agent-that-waits) |
| Same work for `<time>`                | An agent has run the same work for more than 60 minutes           |
| Same yield for `<time>`               | A yield has been open for more than 60 minutes, not in auto mode  |
| Runs `<count>` pieces of work         | An agent runs                                                     |
| No agent runs                         | None of the above                                                 |

A live host gives a sign of life each 30 seconds. The tab counts on each second from the time of the last read, so a stopped host shows with no new record.

#### Asks and idle

The line tells a permission request from an idle session by the type of the notification that the AI coding agent sends through its hook:

- A permission request, a question that the agent puts to you and a call for input give the state **Asks for a permission in the terminal**. The dot pulses, since the host can do no new work until you answer. The strip puts the item **The main session asks for a permission** first, with the text `It can do no new work until you answer in the terminal.` and the button **Open the terminal**. Input in the terminal, a later notification or the end of the session ends the state. The end of a turn beside [background work](./architecture.md#two-waiting-detection-mechanisms) does not, because that work can be what asks.
- An idle prompt gives the state **Waits at its prompt**. An idle host waits for the kernel and not for you, so it raises no alert and no item in the strip.
- Each other notification with no type, and a host that has sent no typed notification, give neither state, and the host keeps the alert of a quiet terminal.

A permission request raises one alert. An idle host of a delivery of contract 3 raises none, from its hook or from the quiet of its terminal, once its agent has sent the type of its notifications. This holds for a host whose agent reports through the hook. A host wired another way keeps the alert of a quiet terminal. The end of a turn of such a host raises none either, and while [its own background work](./architecture.md#two-waiting-detection-mechanisms) runs, neither does the limit of 15 minutes that other sessions have. The list of types, with the idle prompt and the completed agent as the idle ones, is in [the API reference](./api.md#report-that-a-session-is-waiting-agent-hook). The host of an old delivery keeps the alerts that it had.

### The host session

The line says where the host runs, and what the bench offers for it:

| The host                                                      | The line                                        | Offered                                                                    |
| ------------------------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------- |
| Gives signs of life, from the session that the bench launched | The state of the session                        | **Open the terminal**                                                      |
| Gives signs of life, and the bench has no session of it       | `runs outside Roubo`                            | Nothing                                                                    |
| Gives signs of life, and the session of the bench ended       | `the session in Roubo ended`                    | Nothing                                                                    |
| Gives no sign of life for more than 120 seconds               | `Stopped`, and the age of its last sign of life | **Start the host again**                                                   |
| The phase is wound down or complete                           | The state of the phase, and when it ended       | **Open the terminal** while the session of the bench is live, else nothing |

A host outside Roubo is a plain terminal that hosts the delivery. Roubo cannot open its terminal, and a relaunch would start a second host, so the bench offers neither. A host whose session in Roubo ended offers neither while its signs of life are fresh, since they can be the last ones of that session or come from a host outside Roubo, and the bench cannot tell which. Once they are old, the host counts as stopped.

**Start the host again** is a resume of the delivery, from the line and from the item **The host session stopped** in the strip. The item also has **Change model**, which opens the dialog of the model and the effort before the start. The bench runs one host session:

- While the session of the bench is still live in Roubo, the button opens **A session of this delivery is still open** and starts nothing. The session can wait for a permission or show an error. **Open the terminal** takes you to it, and the delivery continues from its record once you end that session there.
- Otherwise the host starts again, with the model and the effort that the bench keeps. When the agent plugin no longer declares the kept model or effort, the start is refused, and the bench opens **Start the host again** with the model and the effort menus. Choose a value, and the bench keeps it and starts the host.
- An error of the start shows in the strip, or in the line while the strip is not on the tab.

### The permission mode, the work and the sign of life

- **Permission mode**: the mode that the record names for the host session, as it is written. It is left out when the record names none.
- **Work**: each agent that runs or was lost, as a chip with its unit, its role and the time it has run, such as `WU-007 coder 12 min` or `gate WU-006 verifier 3 min`. A lost agent is marked `lost`, and one that [waits](#an-agent-that-waits) is marked `waits`.
- **The open cap**: while the strip shows the item of the open cap, a host that runs and has no other state names the units that the cap holds, such as `The open cap holds WU-008` (see [The open cap](#the-open-cap)).
- **The last sign of life**: `alive <time> ago` for a live host, `last sign of life <time> ago` for a stopped one, and `ended at <time> UTC` once the delivery is wound down or complete.

The row cuts a text that is too long for it, and the full text is its tooltip.

For a host that runs and has no other state, work or a yield that is more than 60 minutes old gives the state `Same work for <time>` or `Same yield for <time>`, with the note `More than 60 min. This can be a long run or a stall.` The note does not call the host stopped: a host with old work can still give a sign of life. In another state of a live host, such as `Paused`, a yield that is more than 60 minutes old shows a warning of its own under the row. In auto mode the kernel goes on past a yield, so from contract 3.3.0 an old yield gives no state and no warning there.

## What needs you

The strip under the line lists each thing that waits for you, the most urgent first. Each item has a number, a title and its text. The first item has the one primary button of the tab:

1. **The main session asks for a permission**: **Open the terminal** takes you to the session
2. **The host session stopped**: as in the line above, with **Start the host again** and **Change model**
3. **The login of the agents expired**: an agent waits until you log in again. **Open the terminal** takes you to a live session of Roubo. For another host, log in where it runs (see [An agent that waits](#an-agent-that-waits))
4. **The ledger changed outside the kernel**: the kernel goes on once you accept the change, or once the file is corrected or restored when the kernel cannot read it. **Review the change** shows it (see [Accept a changed ledger](#accept-a-changed-ledger))
5. **The delivery is paused**: **Resume** sends the resume
6. **The delivery is wound down**: **Resume and start the host** sends the resume and starts the host session, and **Change model** opens the dialog of the model first
7. **The open cap is reached**: the open layers fill the open cap, so no new layer opens until a layer merges (see [The open cap](#the-open-cap))
8. **`<count>` layers can merge now**: one item for the layers that can merge, in the order of the record, with the note to merge one layer at a time. Its button, such as **Merge WU-002 on GitHub**, opens the lowest one (see [Merge on the forge](#merge-on-the-forge)). A layer whose pull request URL fails its check has no button: the item names it and says that the record gives no valid URL. A layer that the item of the open cap names is not counted again
9. **A new plan waits for you**: a change of the spec gives a new plan during the run. **Review the new plan** shows it (see [A new plan during the run](#a-new-plan-during-the-run))
10. **`<count>` decisions wait for you**: one item for the decisions that wait for you, the oldest first. It shows one decision in full, with a button for each option (see [Decisions](#decisions))
11. **The delivery waits for your final approval**: the delivery is in the phase awaiting approval. **Give the final approval** sends the approval

With no item, the strip reads `Nothing needs you`, with what the delivery does, such as `2 agents work, 2 layers wait for checks`.

When the strip is high, such as for a decision with a long text, the strip, the agents and the board scroll together.

### The open cap

When the open layers fill the open cap, the strip shows the item `The open cap is reached: 5 of 5 layers are open`, and the header shows `5 of 5 open · 2 ready`. The item says `No new unit starts until a layer merges.`, and names each unit that waits for a place under the cap. It has one button for each ready layer of the record (`open.ready_units`), from the lowest layer up: the first one reads **Merge WU-002 on GitHub**, and each later one is the id of its unit. A ready layer that does not stand on the trunk has no button, and the item names the layers that must merge first. A ready layer whose pull request URL fails its check has no button either, and the item names it with the text that the record gives no valid pull request URL.

- A record that holds `open.prompt`, from a minor after 3.1.0, shows the item when it is true. A record of contract 3.0.0 or 3.1.0 has no such key, so the item shows while the open layers reach the open cap and a ready layer is not merged.
- An open cap of 0 is no cap: the strip shows no item, and the header shows the open layers with no cap, such as `8 open · 0 ready`.
- From contract 3.3.0, a delivery in auto mode has no cap, whatever the setting says: nobody is there to merge. The cap counts again after a switch to attended mode.
- After a merge on the forge, the kernel writes the record. With fewer open layers than the cap, the item goes, and the header shows `4 of 5 open`.

## Decisions

A decision needs you when it is raised, and when an agent or the judge took a **Met** that holds up its gate. In auto mode the judge answers a raised decision, so from contract 3.3.0 the record says who each one waits for, and the strip leaves out the ones for the judge. A decision that the judge could not answer comes back to you, and the strip then shows it. The item of the strip counts these and shows one of them in full, the oldest first. **Previous** and **Next** step through the others, and `1 of 8` between them says where you are. An answer brings up the next decision at once. The strip says how many answers wait for the kernel, and a refused answer brings its decision back with the reason of the kernel.

An agent or the judge can take a decision too, and the work goes on with it. These are not in the strip. The rail lists them under **Decided for you** (see [Decided for you](#decided-for-you)).

**Open each decision** in the rail opens the decisions screen on the oldest open card with no answer on its way. **Review** of a decision in the rail opens it on that card. The card that the screen opens on holds its one primary button: the recommended option, **Send the answer** or **Accept the review**. A decision with options and no recommended one has no primary button. The panel **Decisions** shows the decisions that need you, the oldest first, with their count in its head, then the ones that the judge answers, then the closed ones. Beside it, the panel **Decided for you** shows each decision that an agent or the judge took, with **Accept all**, while one waits for your review.

### The decision card

A card shows these parts, each where the record has it:

- the mark of its state (`waits for you`, `the judge decides` or `decided by the judge`), its kind when it is not a choice, its id and its unit. Up to two affected units are named there. More are a count, such as `affects 12 units`, and a press on it lists them
- the title, then the question and its context
- the options, one in each row, with what each one does. The recommended option stands first, with the mark **Recommended** and the reason
- the rationale and the evidence. A gate case, a taken decision and a closed one show them before the actions

A closed card shows the answer and its author. The title, the context, the recommended option and what each option does come from contract 3.3.0. A record of an older contract shows its question as the title, and its default as the recommended option. A decision with no recommended option marks none: a gate case is yours to judge.

What you can do follows the status:

| Status                          | What the card offers                                                                                                                                  |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| raised                          | One small button for each option, the recommended one of the opened card as the primary. With no option, the field **Answer** and **Send the answer** |
| raised, and the judge decides   | The same, with no primary: you can answer before the judge, and need not                                                                              |
| taken by the agent or the judge | **Accept the review**, or **Overturn**                                                                                                                |
| answered, overturned, withdrawn | Nothing: the card shows the answer and its author                                                                                                     |

An empty answer sends no control. **Overturn** opens a button **Overturn to: <option>** for each other option, with a field for the reason.

A decision of the kind `gate_case` is the verdict on one case of a gate. The card names the case, and shows its title and its steps, each with what it expects. Its answers are **Met** and **Not met**. **Not met** needs a reason, in an answer and in an overturn, and sends no control without one. A `gate_case` decision can have no case, such as one that asks for the verdict on a bug: its card shows the question and the evidence, with no steps.

A `gate_case` decision of the class `visual` compares the built screen with its prototype. Its card has the badge `visual` and two frames, **Built** and **Prototype**, each with the name of its file. Press a frame to open the image at full size. The dialog has a tab for each side, and the tabs change the image in one place, so a difference shows. An answered card keeps its frames, at a smaller size. A side with no image reads **No image** and opens nothing. An image that cannot be read says so in its place, and Roubo reads it again 5 seconds later. When the case has no image at all, the note **No image** gives the reason, and you can still answer.

The kernel keeps the images in `.specifications/<slug>/delivery/<delivery id>/images/` in the bench workspace, and the record names each one by its path from the folder `<delivery id>`, such as `images/<dispatch id>/<case>-built.png`. Roubo serves only a PNG, JPEG, GIF or WebP file of that folder.

A decision of the kind `fix_rounds` is raised when a unit has used its fix rounds and its checks still fail, such as `WU-005 used 3 of 3 fix rounds and its checks still fail. Give it more rounds, or skip it?`. The card shows the failing check as its evidence and the units that the answer affects. Its buttons say what each option does, such as **More rounds, 3 more** and **Skip WU-005 and WU-008**, and a line under them names the units that a skip takes with it. A `fix_rounds` decision can also be about a bug of a gate, with the options **one more round** and **accept the bug**: its buttons show the options as the kernel wrote them, with no line about a skip. The kinds `choice` and `fault` show their options as the kernel wrote them.

### The state of an answer

The last control of a card shows as sent, applied or refused (see [the state of a control](#the-state-of-a-control)). A card waits while its control is sent, so one press writes one control. A refused control leaves the answer of the record as it was, and the card shows the reason. The tab keeps the controls that a card sent, so a refusal still shows after the screen changes.

## The stack board

The board shows each stack of the delivery as a column on the trunk. It scrolls inside its panel and opens at the trunk, and the names of the stacks stay in sight as you scroll.

### Columns

- A column is headed by the id of the stack and its repository, and by the status of the stack when it is not open.
- The layers go up from the trunk in the order of the record, so the first layer stands lowest.
- The stacks that hold a layer that can merge come first. The rest keep the order of the record.
- A merged layer leaves its column. One trunk closes the board: it counts the merged units of the delivery and names the last eight in the order of the record, which holds no time of a merge. The hint of the line names each one.
- A column shows its lowest planned layer and folds the planned layers above it under `+<count> planned`. An open fold stays open as the record changes.

### A layer

Each layer shows its unit, its state (planned, open, published, ready or conflict), the title of the unit, and then, where they apply:

- the model and the effort of the plan, for a layer with no pull request yet and no agent that runs
- the facts of its pull request on the forge: its number, its merge state, the count of the required checks that passed and its head, then each required check by its name
- `can merge`, for a ready layer that stands on the trunk, with the button **Merge on GitHub** and `Waits for the merge` with the age of the wait (see [Merge on the forge](#merge-on-the-forge))
- what its agent does, while one runs for the unit: the same lines as on the card of [the agent](#what-an-agent-does)
- its [obligation](#the-obligation-of-a-layer). While an agent runs for the unit, only what you owe shows
- its [wait](#wait-reasons), with the age of the wait and what it waits on. A layer that can merge shows `Waits for the merge` in place of the wait `operator_merge`, and a layer with an agent shows no wait for that agent or for the conflict that it resolves
- the [layers that must merge first](#layers-that-must-merge-first)

A layer whose agent works has an accent edge, and the dot of the agent pulses. An agent that [waits](#an-agent-that-waits) or whose host stopped gives neither.

### Wait reasons

| Reason in the record    | Text on the layer                                               |
| ----------------------- | --------------------------------------------------------------- |
| `ledger_change`         | waits for you to accept a change of the ledger                  |
| `paused`                | waits while the delivery is paused                              |
| `fault`                 | waits for a fault to clear                                      |
| `operator_confirmation` | waits for you to confirm                                        |
| `dependency`            | waits for the units it depends on                               |
| `cap`                   | waits for a place under the open cap                            |
| `slot`                  | waits for a free place to run its agent                         |
| `agent`                 | waits for its agent                                             |
| `conflict`              | waits for a conflict to be resolved                             |
| `forge`                 | waits for the forge                                             |
| `approval`              | waits for an approval                                           |
| `operator_merge`        | waits for you to merge it                                       |
| `operator_decision`     | waits for your decision, or `waits for the answer of the judge` |

A reason that this list does not hold reads `waits: <reason>`.

### The obligation of a layer

A layer that owes something says what it owes, who discharges it and, from round 1, the round against the round limit of the delivery, such as `owes rework · coder, round 1 of 3`. The operator reads as `you`. The name is left out when no one owes it, or when it only repeats what is owed. While an agent runs for the unit, the layer shows [what the agent does](#what-an-agent-does) in its place, unless you owe it.

### Layers that must merge first

A ready layer that does not stand on the trunk names each layer under it that has to merge before it can, lowest first, such as `WU-001, WU-002 must merge first`. A layer of another stack is named with its stack. When each layer under it merged but the layer still has a base, it reads `each layer under it merged: the kernel must still move it onto the trunk`.

### The unit view

Press the title of a layer to open its unit. A layer that can merge opens [its merge](#merge-on-the-forge) instead, and **Timeline of the unit** there opens the unit view. The back button and the id and title of the unit stand above two columns. The first column is the timeline: the events of the unit that the bench holds, newest first, each with its local time, a word for its kind and a sentence. The second column has three panels:

- **Unit**: the facts of the unit from the record. They are State, Waits for, Owes, Stack, Agent, Cost, Needs and Needed by, in this order. Agent is the model and the effort of the unit, such as `model-a, medium`. Cost is the cost so far and the estimate of the plan, as the rough range that the [plan confirmation](#confirm-the-plan) shows, such as `USD 3.10 of USD 5 to 14`. A plan of contract 3.0.0 or 3.1.0 has one value, such as `USD 0.80 of 2.50`. When the plan does not know the estimate, the cost stands alone.
- **Rounds**: the rounds of the unit against the round limit, with the result of each round that the timeline names.
- **Layer**: the layer of the unit, the layers that must merge first, its attempt, its checks and the forge facts of its layer. For a layer that can merge, the panel also shows the wait for the merge, the note to merge one layer at a time and the button **Merge on GitHub**.

### Merge on the forge

Roubo runs no merge command and has no merge route. You merge a layer on the forge. For a layer that can merge, the button **Merge on GitHub** opens its pull request in your browser. A press writes no control and starts no process. The button shows on the layer of the board, in the strip, in the merge view of the layer, in its unit view and in the bar under the [dependency map](#the-dependency-map). Its accessible name starts with its text and names the unit, such as `Merge on GitHub: WU-002, opens in the browser`. The button of a strip item names its unit in its text, such as **Merge WU-002 on GitHub**.

- The button shows only for a layer that can merge: it is `ready` and stands on the trunk. A stopped host, a wound-down delivery and a changed ledger keep it. The layer then says `You can merge now. The kernel moves the layers above when a host runs again.`, or `when you accept the ledger` for a changed ledger.
- The forge origin of the project comes from `project.repo` of `.roubo/roubo.yaml`, not from the record: `https://<host>` of a full URL such as `https://ghe.example.com/acme/app`, and `https://github.com` for `owner/name` or no repo (see [configuration](configuration.md)). The button opens the `pr.url` of the layer only when it has the form `<forge origin>/<owner>/<name>/pull/<number>` and its number is the `pr.number` of the layer. For any other URL, also one of another host, the bench shows `The record gives no valid pull request URL` and no button. The link is built from `https://`, the host of the forge origin and the owner, the name and the number of the URL: no text of the record gives its scheme or its host.
- The merge view shows the facts of the forge from the record: the pull request, the merge state, the draft flag, the head and each required check with its result.
- The note `Merge one layer at a time. The kernel moves each layer above.` shows in full in the strip, the merge view and the unit view. On the board it is the tooltip of the button.
- The layer shows `Waits for the merge` with the age of its wait until the record shows the unit as merged. A merge queue or an automatic merge on the forge can delay the merge. When the record shows the unit as merged, the layer shows no `can merge`, and an open merge view says `The record shows <unit> as merged.`

### The dependency map

The map shows why a unit waits. **Dependencies** in the header opens it in place of the strip, the board and the rail, or in place of the plan before you confirm it. It has one lane for each stack, in the order of the record, and a last lane `no stack` for a unit with no stack. The work goes from left to right: a unit stands to the right of each unit that it needs. A line joins a unit to each unit that it needs.

- A run of two or more planned units in a row of one lane, with no unit of another lane that they need or that needs them, is one node, such as `WU-024 to WU-027` with `4 planned units`. Press it to show its units, and **Fold** beside the name of the lane to fold them again.
- Select a unit to mark its path: each unit that it needs and each unit that needs it, at any depth. The path is drawn on the map, and it has a text form in the bar under the map, so you need no color or line to read it. The bar names the unit, its state and its title, then **Needs** (the open units that it needs, or `nothing that is open`) and **Needed by** (each unit that needs it, at any depth, with the count of those in other stacks, such as `12 units, 5 in other stacks`, or `no unit`). A screen reader hears the same as one line, such as `WU-003 needs WU-002. Needed by 2 units, all in s1.` Select the unit again, or press the empty ground of the map, to clear the selection. With no unit selected, the bar reads `Select a unit to see what it needs and what needs it.`
- For a unit whose layer can merge, the bar under the map shows the button **Merge on GitHub** with the note to merge one layer at a time. For any other unit, it says why the unit cannot merge now, such as `WU-003 cannot merge now: WU-002 must merge first.`
- Tab goes to the map, and the arrow keys move between the nodes and select the node that they reach. Home and End go to the first and the last node. Enter or Space selects a node, clears the selection of the selected one, or opens a fold. Escape clears the selection. With no unit selected, Escape closes the map, as **Back to the board** (**Back to the plan** before you confirm the plan) does at any time, and the focus goes back to **Dependencies**.

## The agents

The panel **Agents** shows how many agents can work at once and what each one does. Its head has the places in use, such as `2 of 5 in use`, and the progress of the delivery, such as `6 of 26 units merged, 1 of 3 gates passed`. The panel shows while the delivery runs, verifies, is paused or winds down.

- The card of an agent has its unit with the title and [what the agent does](#what-an-agent-does). Press the title to open the [unit view](#the-unit-view).
- An agent that ended has no card: the kernel has read its result, and its place is free. The record gives no time for a verifier or a judge, and no model for a helper.
- A place with no agent reads `Free`. When no work can start, the head says why, such as `The open cap is reached: no new unit starts until a layer merges.`

The limit comes from the plan, or was fixed when the delivery started. It does not change from the tab.

### What an agent does

The card of an agent and the layer of its unit on the board show the same lines:

- its role with the model and the effort, and how long it has run
- what it does, such as `Fixes the findings, round 2 of 3`. The dot before it pulses while the agent works, and is still while the agent waits or once the host stopped. With a stopped host, the line reads `Host stopped. Last known: fixes the findings, round 2 of 3`
- what it does right now, with a time that counts up, such as `Runs the tests · 40 s`. When the agent gave the work a name, the line shows that name
- the start of the last message of the agent, at most two lines. The full text of the start is its tooltip

The last two lines come from the kernel and not from the record. The kernel looks at each agent every 2 seconds and keeps what it sees in `activity.jsonl`, in the folder of the delivery in the bench workspace, and the tab reads it every 2 seconds. The file holds no command and no path of a tool call. The two lines are left out when the kernel writes no such file, as an older kernel does, or when it has not written it for 45 seconds.

### An agent that waits

In auto mode, an agent whose session ended at a usage limit, with an expired login or in an outage of its provider is not lost. It waits, keeps its place, and the kernel starts its session again at intervals until the work goes on. The record names the wait from contract 3.3.0:

- The card of the agent says what it waits for and when the kernel tries again, such as `Waits for the end of a usage limit. Tries again at 14:20 UTC.` While the host is stopped, it gives no time, because nothing tries again. The time of such an agent is no long work.
- The line **Main session** has the state `Waits for the end of a usage limit`, `Waits for you to log in again` or `Waits for the end of an outage` while no other agent works. While another one works, it counts the agents that wait.
- Only an expired login needs you. The strip then shows **The login of the agents expired**.

## The rail

The rail holds the panels **Decided for you** and **Cost and time**, and **Findings to review** between them while a finding waits. To talk with the agent, use the terminal of the host session. Beside the board, the rail is no taller than the board and scrolls inside.

### Decided for you

The panel lists the decisions that an agent or the judge took, with their number in the head. Each one shows its title, the answer, its unit and who took it. **Review** opens its card, where you can accept it or overturn it. **Accept all** accepts each of them: it sends one control for each decision, one after the other, and stops at the first one that the bench does not take, or when you open another screen. When the kernel refuses one, its entry says why. The panel shows the first three, and **Show all** shows the rest.

**Open each decision** opens the decisions screen. With no decision to review, the panel reads `No decision of an agent waits for your review.`

### Findings to review

A finding is something that an agent saw and that is not part of its work. The kernel raises no decision for one of severity `medium` or `low`, so nothing stops for it. **Findings to review** lists each one that is still a notice, with the count of them in its head. The panel is not there when none waits, or once the delivery is complete.

Each line shows the severity, the place and the title. Press a line to read the whole text. The list shows three lines, and **Show all** shows the rest.

A finding that needs a person stands first, with the action that the agent recommends and the reason for it. An agent gives this mark from contract 3.4.0, for example when a release must wait for a later layer. Then `medium` stands before `low`, and the newest one first.

- **Promote** asks the kernel for a decision about the finding (see [After a bug or a promoted finding](#after-a-bug-or-a-promoted-finding)).
- **Leave it** says that you read the finding and that it needs no action. It shows from contract 3.4.0.

Each line shows the state of its last control. Both of its buttons are off until the kernel applies or refuses the control, and an applied control takes the finding out of the list. A wound-down delivery shows the findings with no buttons.

### Cost

The cost so far as the large figure, with the soft budget beside it, such as `USD 21.40` and `of USD 60 soft budget`, and a meter. Above the budget the rail says by how much, such as `USD 4.60 above the soft budget`. The budget is soft: going over it stops nothing. A delivery with no budget shows the cost alone, with `no soft budget`.

From contract 3.2.0 two rows stand below the cost. **Forecast, in total** is the cost so far plus what the kernel expects of the rest, such as `USD 33 to 52`. The kernel corrects it when a unit ends, and it reads `not known` before the first one. **At the confirmation** is the range of the plan that you confirmed. A complete delivery has no forecast, and a wound-down delivery has neither row.

### Active run time

From contract 3.2.0 the second figure is the active run time: the time in which one agent or more works, such as `1 h 50 min`. It has the same two rows as the cost, and **Earliest finish**, which is the time of now plus the low value of the active time that is left. It has no meter and no word on how far the run is behind, because a range has no one target. Once the run has ended, the row **Finished** takes the place of the forecast and of the finish.

**Not in the run time** shows the waits, which no input of the plan predicts:

- **Wait for you**: the time in which the delivery waited for you and no agent worked. When the record does not give it, the rail shows an estimate from the waits for a merge, such as `about 1 h 12 min`. The estimate adds units that waited at the same time, and has no wait for a decision or for an approval.
- **Other waits**: the rest of the time in which no agent worked
- **Since the start**: the time since the run started. The active run time and the two waits split it up to the last record.

The active run time comes from the idle share of the record. While the record has none, it reads `not known`.

### Run time against the estimate

A delivery of contract 3.0.0 or 3.1.0 has one value for its run-time estimate. The rail shows the run time as the large figure, with the estimate of the plan beside it, such as `3 h 40 min` and `of 9 h 30 min run time`, and a meter of the share of the estimate that has run. The times come from the server, and a time of day is in UTC.

| The run         | What the rail adds                                                                                                   |
| --------------- | -------------------------------------------------------------------------------------------------------------------- |
| Has not started | Nothing: it reads `The run has not started`                                                                          |
| Goes on         | The row **Expected finish**, such as `18:30 UTC, 20 min behind`. A pause does not stop the run                       |
| Has ended       | The row **Finished**, such as `09:40 UTC, 30 min under`. With no end time, how far it was over or under the estimate |
| Was wound down  | Nothing: the run time shows alone, since the delivery stopped before its plan was done                               |

While the run goes on, the rail also says when the plan has no estimate or the record has no remaining time. A run that ended with no estimate in the plan shows its run time alone.

Where the record has them, two more rows show **Median to merged**, the median time of a unit from its start to its merge, and **Idle share**, the share of the run with no agent working. The time split of the units is on the screen [Cases, time and digest](#cases-time-and-digest).

## Control the delivery

Each control goes to the kernel, which reads it at its next read of the controls. **Steer and control** in the header opens the steer screen, whose panel **Delivery control** offers only the controls that the phase of the delivery permits:

| Control                 | Open in the phases                                                                           |
| ----------------------- | -------------------------------------------------------------------------------------------- |
| steering note           | each phase but wound down and complete                                                       |
| **Change the settings** | awaiting confirmation, running and paused                                                    |
| **Switch to auto**      | each phase but wound down and complete; in auto mode the button reads **Switch to attended** |
| **Pause**               | running and verifying                                                                        |
| **Resume**              | paused and wound down, in the panel and as the action of the item in the strip               |
| **Wind down**           | awaiting confirmation, running, paused and verifying                                         |
| final approval          | awaiting approval only, as the action of the item in the strip                               |

A complete delivery takes no more controls, and its header has no link **Steer and control**.

A delivery of contract 3.4.0 also has **Leave it**, on a [finding to review](#findings-to-review), in each phase but wound down and complete. A delivery of contract 3.1.0 has three more controls, each open in each phase but wound down and complete: **Add a bug** and **Promote** on the screen [Adjustments](#adjustments), and **Withdraw** on the [steer screen](#steer-the-delivery).

### The state of a control

Each control that the bench sends shows its state in text, so it reads the same with each color set to gray:

| State       | Meaning                                                         |
| ----------- | --------------------------------------------------------------- |
| **sent**    | The bench stored the control, and the kernel has not handled it |
| **applied** | The kernel handled it and wrote the result to the record        |
| **refused** | The kernel handled it and refused it, with its reason beside it |

The state comes from the record and the controls of the view, so a reload of the page shows the same state. The bench keeps the last 50 controls of the delivery of its record. A control of a kind that the phase does not permit is not sent: the bench answers 409 and gives it no number. The same holds for a kind that the contract of the delivery does not have, such as `fix.add` for a delivery of contract 3.0.0. The panel **Delivery control** shows only the controls that the phase permits, and the decision cards, the steer screen and the plan confirmation disable theirs and say why.

The last control of the panel **Delivery control** shows its state under the buttons, and the header then shows the phase and the mode that the kernel wrote. A decision card shows the state of its last control, and the plan confirmation shows the state of the confirmation. A button of the panel, a decision card, the plan confirmation and the final approval wait while the last control of their kind is sent, so one press writes one control. The resume of a wound-down delivery does not wait. An applied plan confirmation or final approval shows as the next phase of the tab, and in the list of the steer screen. The panel **Controls that you sent** of the steer screen lists each control that the bench sent, the newest first: its number, what it asks in words, such as `Steering note to WU-007` or `Settings: open cap 6`, and its state at the right. A refused control shows the reason of the kernel under its title. The head of the panel names the number of the last control that the kernel handled.

A resume of a paused delivery goes to the host that paused it, and Roubo starts no second host session. A wound-down delivery has no host, so its resume starts one host session first and then sends the resume to it. While a session of the bench is still open, the resume of a wound-down delivery is refused and starts nothing: close that session first. When the agent plugin no longer declares the model or the effort that the bench keeps, the start is refused, and the bench opens the dialog of the model: choose another, and the dialog sends the resume again.

While a delivery is paused, its layers wait with the reason `paused`. **Wind down** stops the delivery before its plan is done, and its phase becomes wound down. **Switch to auto**, and the **Switch to attended** that replaces it, change the mode of the delivery, and the kernel writes the new mode to the record.

### After a bug or a promoted finding

Once the kernel applies **Add a bug**, the bug shows in [the adjustments](#adjustments) with the effect fix unit. The kernel adds a fix unit for it to the verify gate. A delivery that waits for your final approval runs again. The bug brings up to two kinds of [decision](#the-decision-card):

- **Is the bug fixed?** It comes once the fix unit has published its layer and no required check of the layer failed or waits, or once the unit is merged. It is a `gate_case` decision with no case. **Met** ends the bug, and **Not met**, with a reason, starts another round.
- **One more round, or accept the bug?** It comes when the bug is not fixed at the round limit, or when its fix unit is skipped or retired. It is a `fix_rounds` decision with the options **one more round** and **accept the bug**.

Once the kernel applies **Promote**, it raises a `choice` decision about the finding, with these options:

- **add a fix unit**: the finding becomes a bug of a verify gate, as above. The option shows only when a gate covers the unit of the finding, or a verifier of a gate returned it.
- **file an issue**: the kernel files an issue for the finding, and writes its reference to the adjustment. The option shows only when the repository has a tracker.
- **dismiss**: nothing follows.

### Steer the delivery

**Steer and control** opens the steer screen. **Back to the board** stands above its panels, which are in two columns: **Steering note**, **Delivery control** and **Settings**, then **Controls that you sent**.

In **Steering note**, choose the units that the note is for, write the note, and press **Send the note**. The row **Units** has **Each unit** first, then a box for each unit that a note can reach: a unit that is merged, skipped or retired has none. **Each unit** is on while no unit is chosen, and a press on it drops the chosen units. An empty note sends no control. Each note that you sent shows under the form, the newest first. Once the kernel applies a note, the note shows the directive that the kernel wrote from it, with where it came from, such as `from your note of 09:20, WU-003`. The time is local, and a note of another day shows the day too, such as `16 Dec, 09:20`. Before that it shows its state, and a refused note shows the reason of the kernel. A directive that came from no note of the bench, such as one from the session, shows on its own.

A delivery of contract 3.1.0 or later lets you withdraw a directive. Each live directive has the button **Withdraw**, which sends one `steering.withdraw`, and shows the state of that control. A withdrawn directive moves to the list **Withdrawn** under the others, with the time of its withdrawal, and with its note when it came from one. It has no button. In a phase that takes no control, the button is off and the screen says why.

### Change the settings of a running delivery

The screen **Steer and control** holds a panel **Settings** with two fields, and with no field for another setting:

| Field           | What it sets                             | Limit                     |
| --------------- | ---------------------------------------- | ------------------------- |
| **Open cap**    | The layers open at one time. 0 is no cap | A whole number, 0 or more |
| **Round limit** | The rounds of review of a layer          | A whole number, 1 or more |

Each field shows the value of the record, and the line under the button names both values, such as `Now: open cap 5, round limit 3`. In auto mode it says that the open cap is not used. Type a new value and press **Change the settings**. The bench sends one control with only the settings that differ from the record, so a change of the open cap to 6 sends the open cap and leaves the round limit alone. The state of the control shows under the button: **sent**, then **applied** or **refused** with the reason of the kernel. Once the kernel applies it, the fields show the values of the record, and the header shows the new open cap.

- A field with a value that is not allowed shows its error in place of the hint under it, such as `Open cap: 0 or more. At 0 the cap is off.` or `Round limit: 1 or more. Roubo sends no change with 0.`, and the button is disabled. A value that is not a whole number, such as 2.5, reads `Open cap: a whole number`.
- The button is disabled while no field differs from the record, and while the last change of the settings is sent and the kernel has not read it, so one press writes one control.
- The panel is open in the phases awaiting confirmation, running and paused. In another phase it is disabled and says why.
- The tab sends the new value, and the kernel decides what it does with the layers. See [The open cap](#the-open-cap) for what the tab shows while the cap is reached.
- The bench refuses a change that breaks a limit with 400 `INVALID_CONTROL` and the same words as the field, and writes no control. The route has no authentication (see [What you do and what Roubo does](#what-you-do-and-what-roubo-does)).

### The final approval

When each gate has passed, the phase becomes awaiting approval. The panel **What the delivery made** takes the place of the board. Its head counts the units, the gates and the stacks, such as `6 units, 1 gate, 2 stacks`, and it has one row for each fact:

- **Merged**: the units that merged, such as `6 of 6 units`, with the count of the skipped or retired ones
- **Gate** with the unit of the gate, one row for each gate: its cases, such as `4 of 4 cases met, 1 by your answer`, with the count of the cases that are not met or not decided
- **Decisions**: who took them, such as `2 by you, 1 by the judge and reviewed`, with the ones that are still open
- **Spec changes**: `none`, the one change in words, or their count

The rail beside it holds **Cost and time**. While a decision that an agent or the judge took is left to review, **Decided for you** stands above it, and so does **Findings to review** while a finding waits. The strip shows the item **The delivery waits for your final approval**, and **Give the final approval** is the one primary action of the tab. It shows its state as sent, or refused with the reason of the kernel. Once the kernel applies it, the tab shows the next phase. When another item stands before it, such as a stopped host with its relaunch, that first item holds the one primary button and the approval is a secondary one. Once the kernel applies the approval, the phase is complete, the summary stays, the strip goes, and the bench offers no more controls. The rail then holds **Cost and time** only, with when the run finished.

The summary of a complete delivery of contract 3.2.0 also has the panel **Actual values**, with the cost, the active run time and the wait for you. Each one stands beside its forecast when two thirds of the units had ended and beside the range of the confirmation, and reads `inside`, or how far it is out, such as `8 min over the range`. The wait has no forecast, and its range comes from the past deliveries. A value that the record does not give reads `not known`, and so does the result of a wait that is only an estimate.

### Accept a changed ledger

When the ledger changes outside the kernel, nothing starts or moves until you accept the change. **Review the change** on the item of the strip opens the dialog **The ledger changed outside the kernel** over the delivery. Its head shows the digest of the change and when the bench saw it, in your local time, such as `digest b81d07c, seen at 09:37`. A change that the bench saw on another day shows the day too, such as `seen at 16 Dec, 09:37`. A table shows each changed path with its value before and its value after. Each value shows as its JSON text, so a string keeps its quotes. Markup shows as text, and a character that you cannot see, such as a terminal escape or a mark that turns the direction of the text, shows as its escape, such as `\u001b`.

The dialog says what the accept does: the kernel checked the changed ledger against its schema and its transition table, the accept records a repair with the source bench, and the delivery continues from the changed state. To refuse the change, restore the file: the delivery then continues from the state that the kernel wrote. **Not now** closes the dialog and changes nothing.

**Accept ledger** with the digest, such as **Accept ledger b81d07c**, sends the accept with the digest that the dialog shows. The server refuses the accept and sends nothing to the kernel when the ledger changed again after the dialog showed it, or when the record holds no change. When the ledger changes again, the dialog closes, and **Review the change** shows the new change. A wound-down or complete delivery offers no accept, and the dialog says why. The accept then shows its state: **sent** until the kernel reads it, then **applied**, or **refused** with the reason of the kernel. Once the kernel applies it, the item leaves the strip, the dialog closes, and the header counts one more repair.

When the kernel cannot accept the changed ledger, the dialog has the title **The changed ledger has an error**. It shows the error of the kernel under **The kernel cannot accept this ledger**, above the table of the change, and offers no accept: its one button is **Close**. Correct or restore the file: nothing starts or moves until then.

## Cases, time and digest

**Cases, time and digest** in the header opens three panels in two columns, under the button **Back to the board**.

- **Since you left**: what changed in the delivery since you last looked, one line for each change: the delivery, a unit, a gate, a decision or a change of the spec. The line of a decision names the decision by its id, such as `The agent raised decision D-4 on WU-005`. The header counts the events since then. The first visit lists nothing. The list is read once each time the screen opens. **Mark seen** marks what the list covers, and the list then holds only what arrived after it was read. A change that arrives while the screen is open stays unseen until a list that holds it is marked. A complete digest with nothing to list marks itself seen. A digest that cannot list each change waits for **Mark seen**. The id of a unit in a line is a small button that opens its unit view. A line of a decision with no unit shows the id and the question of the decision.
- **Time split**: the time of the units added together, with the total, a bar and four rows: **Agents and review**, **Checks**, **Your merges**, and **Kernel and other waits**. Each row shows its time and its share of the total. From contract 3.2.0 it splits the time of the run up to the last record in place of the time of the units, with the rows **Active run time**, **Wait for you** and **Other waits**, as in [the rail](#active-run-time).
- **Cases**: each case of the test plan of the workspace with its id, its title and its result, and the count of the cases that passed, failed, are blocked or are in progress. Retired and superseded cases are left out, and a result for a case that changed since it was judged shows as stale. The view is read-only.

The digest and the timeline come from the events that the server holds in memory: up to 2,000 for each delivery. When that log no longer holds each event since your last visit, as after a restart of the server, the digest says that it cannot list each change. It then adds from the record each decision and each layer that waits for you.

## Adjustments

**Adjustments** in the header lists each change of the delivery that did not come from the plan: each bug, finding, changed unit, changed case and proposed plan. The link shows one count: the open ones and the [findings that wait for a review](#findings-to-review). **Back to the board** returns to the board.

Each line shows the kind, the effect, the severity of a finding, the author, the time and the first line of the title, the newest first. An adjustment with no author shows **no author**. Press a line to open it: it shows the whole title and each other fact that the record has, such as its unit, its place, its text and its reason.

The filter **State** starts on **Open**, and each of its choices shows its count:

| Filter      | Holds                                                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------------------------------ |
| **Open**    | a plan `proposed` or `refused`, an adjustment `asked`, a bug `fix_unit`, and a finding `issue` while it has no reference |
| **Notices** | each adjustment `notice`                                                                                                 |
| **Closed**  | each other adjustment, also one with an effect that a later version of the contract adds                                 |
| **All**     | each adjustment                                                                                                          |

The filter **Kind** narrows the list to one kind. An open line stays in the list when the delivery changes its effect, also after you then close it, until you change a filter.

With no open adjustment, the filter **Open** says so, and names the filter **Notices** when that one holds some.

The screen has three controls for the kernel. It offers none of them in the phases wound down and complete.

- **Add a bug** shows while the delivery has a verify gate. It opens a form with the **Verify gate**, the **Issue**, the **Title** and the **Text**. Fill in each field: the title and the text have at most 4,000 characters each. **Send the bug** sends one `fix.add`, and the form stays open with what you wrote.
- **Promote** shows in an opened finding that is a notice. It sends one `finding.promote`, which asks the kernel to take up the finding.
- **Leave it** shows beside it from contract 3.4.0. It sends one `finding.leave`: you read the finding, and it needs no action. The finding then has the effect `left`, and you can still promote it.

The form and the finding each show the control as sent, then as applied, or as refused with the reason of the kernel, such as `bug_open` or `finding_decided`.

## A first delivery, step by step

With this page alone, you can run a delivery from set-up to its end. Each step names the part of the page that holds the details.

1. **Set up the bench.** Open **Set up Spec Bench**, choose the mode **Launch a delivery** and choose the **Specification**. Press **Confirm**. See [Set up a delivery](#set-up-a-delivery).
2. **Confirm the plan.** Once the record reaches the phase awaiting confirmation, press **Open delivery** on the card of the bench. The tab shows the plan. Read the estimates, the units and the permission mode, set the model and the effort of each unit that the plan leaves open, and press **Confirm the plan**. When the notice **The plan changed after you saw it** shows, read the new plan and press **Use the new plan** first. See [Confirm the plan](#confirm-the-plan).
3. **Watch the delivery run.** The board shows each stack and the strip shows what needs you. Answer a decision in the strip, where one shows at a time. See [What needs you](#what-needs-you) and [Decisions](#decisions).
4. **Find why a unit waits.** Press **Dependencies** in the header, select the unit, and read **Needs** and **Needed by** in the bar. See [The dependency map](#the-dependency-map).
5. **Merge a layer on the forge.** When a layer shows `can merge`, press **Merge on GitHub**. Your browser opens its pull request. Merge it there, one layer at a time, from the lowest. Roubo merges nothing. The layer shows `Waits for the merge` until the kernel writes the merge to the record. At the open cap, the item **The open cap is reached** has a button for each layer to merge. See [Merge on the forge](#merge-on-the-forge) and [The open cap](#the-open-cap).
6. **Change the open cap or the round limit** in the panel **Settings** of **Steer and control**, when the delivery needs more or fewer layers open, or more or fewer rounds. See [Change the settings of a running delivery](#change-the-settings-of-a-running-delivery).
7. **Accept a changed ledger.** When the strip shows the item **The ledger changed outside the kernel**, press **Review the change**, read each changed path with its value before and after, and press **Accept ledger** with its digest. The header then counts one more repair, such as `1 repair accepted`. When the dialog shows an error instead, correct or restore the ledger file: the dialog offers no accept until the kernel can read it. See [Accept a changed ledger](#accept-a-changed-ledger).
8. **Start the host again.** When the line **Main session** reads `Stopped` and the strip shows the item **The host session stopped**, press **Start the host again**. When the dialog says **A session of this delivery is still open**, open its terminal and end that session first, with the **X** that shows when you point at the tab of the session. Then press the button again. The delivery continues from its record. See [The host session](#the-host-session).
9. **Give the final approval.** Repeat step 5 until each layer is merged. When each gate has passed, press **Give the final approval**. See [The final approval](#the-final-approval).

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

| `delivery-state`      | The screen                                               |
| --------------------- | -------------------------------------------------------- |
| `delivery`            | The tab with its board and rail                          |
| `run-time`            | The tab with a forecast, with 41 units                   |
| `session-long`        | The line "Main session" with a lot of work               |
| `nothing`             | A delivery where nothing needs you                       |
| `unit`                | The unit view                                            |
| `map`                 | The dependency map, with 42 units                        |
| `merge-ready`         | The merge view of a layer that can merge                 |
| `merge-no-url`        | The merge view of a layer with no valid pull request URL |
| `ready-cap`           | The prompt at the open cap                               |
| `digest`              | Cases, time and digest                                   |
| `time`                | Cases, time and digest, with the active run time         |
| `steer`               | The steer screen                                         |
| `setup`               | The **Set up Spec Bench** dialog                         |
| `plan`                | The plan confirmation, with 26 units                     |
| `plan-first`          | A plan with no past delivery                             |
| `plan-unpriced`       | A plan with a model that has no price                    |
| `plan-changed`        | A plan that changed after you saw it                     |
| `decisions`           | The decision cards                                       |
| `decision-queue`      | A strip with three decisions, and four in the rail       |
| `findings`            | Four findings to review in the rail                      |
| `decision-visual`     | The card of a visual case with its two images            |
| `decision-image-open` | The two images of a visual case at full size             |
| `decision-no-image`   | The card of a visual case with no image                  |
| `session-asks`        | A host that asks for a permission                        |
| `host-stopped`        | A stopped host                                           |
| `session-outside`     | A host that runs outside Roubo                           |
| `relaunch`            | The dialog of a session that is still open               |
| `relaunch-model`      | The dialog that changes the model                        |
| `ledger-home`         | A delivery held by a changed ledger                      |
| `ledger-changed`      | The change of the ledger, with its accept                |
| `ledger-error`        | A changed ledger with an error                           |
| `paused`              | A paused delivery                                        |
| `wound-down`          | A wound-down delivery                                    |
| `approval`            | The final approval                                       |
| `complete`            | A complete delivery, with its actual values              |
| `no-delivery`         | A bench with no delivery                                 |
| `version`             | The version message                                      |

A fixture file holds four keys, and may hold `history` and `spec`:

- `record`: a record of contract 3, a record of a major that Roubo does not read, or `null` for no record
- `controls`: the controls of the view that the kernel has not handled
- `history`: the controls that the bench sent, handled or not. Without it, the history is the `controls`
- `spec`: the specification that the **Set up Spec Bench** dialog offers for the project `demo`, with its `slug` and its counts of `cases`, `units` and `gates`. Only the file `setup.json` is read for it
- `session`: the main session, with its state and what it asks of you
- `open`: what the tab opens, or `null` to open nothing. It is an object with `kind` (`"view"` or `"dialog"`), `name` (a view such as `"unit"`, `"digest"`, `"decisions"`, `"steer"`, `"merge"` or `"map"`, or a dialog: `"setup"`, `"images"`, `"relaunch"`, `"relaunch-model"` or `"ledger"`) and `subject`: the unit that the unit view or the merge view shows, such as `"WU-002"`, the unit that the map selects, the decision that the decisions screen or the `images` dialog opens on, or `null` for the rest

A dialog of a delivery (`relaunch`, `relaunch-model` and `ledger`) opens over the Delivery tab of its record, as on a real bench. The `setup` dialog opens over a bench with no delivery. The `images` dialog opens with no view behind it, and shows the images of the decision that `subject` names. The images of the fixture files are in the folder `images` beside them. The model and the effort of the `setup` and `relaunch-model` dialogs come from the agent plugin that is installed, not from the file.

The fixture screens draw with the same components as a real bench. Ages count from the time of the record, so they do not change from one run to the next. A name with no file shows `No fixture for <screen>`, and a file that does not pass its check shows **The fixture cannot be read**.

The server holds the project `demo` and its bench `fixture` in memory only. Without `ROUBO_E2E=1` nothing registers them, and the path behaves as for any other bench. `ROUBO_E2E=1` is the switch of the end-to-end harness, so it changes more than this page covers. The server refuses to start when `ROUBO_PRODUCTION` is also set, which is why the command above unsets it. It also unsets `ROUBO_PORT`, which a bench terminal can carry too.
