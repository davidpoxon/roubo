import { expect, test, type Locator, type Page } from "@playwright/test";
import { screenFixturePath } from "./_support/scripted-kernel.js";

// The check of each built view of the Delivery tab against its prototype
// screen, in the BUILT app: DCB-TC-142 (the plan confirmation), DCB-TC-143
// (the plan that changed before the confirmation), DCB-TC-144 (the dependency
// map), DCB-TC-145 (the decisions and the gate cases), DCB-TC-146 (the steer
// screen), DCB-TC-147 (the unit view) and DCB-TC-150 (the cases, the time and
// the digest). Each test opens the screen from its
// fixture file at 1440 by 900, as the recipe of the screen says, and compares
// two things with the prototype screen:
//
//   - the placement map: each region, its column and its place in the column;
//   - the parts inside the regions: the control that goes back to the board
//     above the view, and the panels of the view with their headers and
//     their rows.
//
// The server of the harness runs with ROUBO_E2E=1, so the path
// /projects/demo/benches/fixture?delivery-state=<screen> shows the screen. No
// reset is needed: the fixture bench is not in the state that a reset wipes.

const VISUAL = "the check against the prototype screen";

// The bench shows the time of an event and of a note in the zone of the
// reader. The zone is set here, so each case reads the same time on any machine.
test.use({ viewport: { width: 1440, height: 900 }, timezoneId: "UTC" });

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.first().boundingBox();
  if (box === null) throw new Error("the element has no box");
  return box;
}

function region(page: Page, name: string): Locator {
  return page.locator(`[data-region="${name}"]`).first();
}

/** Opens `screen` and waits for the region `shows` of its view. */
async function openView(page: Page, screen: string, shows: string): Promise<void> {
  const res = await page.goto(screenFixturePath(screen));
  expect(res?.status(), `${VISUAL}: the path of ${screen} loads`).toBe(200);
  await expect(region(page, shows), `${VISUAL}: ${screen} shows`).toBeVisible({ timeout: 20_000 });
}

/** The regions of the built screen, in the order of the document. */
async function regionsOf(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll("[data-region]")].map(
      (element) => element.getAttribute("data-region") ?? "",
    ),
  );
}

/** Each region of `names` starts at or under the end of the one before it. */
async function expectDown(page: Page, screen: string, names: string[]): Promise<void> {
  for (let index = 1; index < names.length; index += 1) {
    const above = await boxOf(region(page, names[index - 1] ?? ""));
    const below = await boxOf(region(page, names[index] ?? ""));
    expect(below.y, `${VISUAL}: ${names[index]} of ${screen}`).toBeGreaterThanOrEqual(
      above.y + above.height - 0.5,
    );
  }
}

/** The texts of the header of each panel (a section with a header) under `root`. */
async function panelHeads(root: Locator): Promise<string[]> {
  return root.locator("section > header h3").allTextContents();
}

test("DCB-TC-147 dcb_tc_147 the built unit screen has the placement map and the parts of its prototype screen", async ({
  page,
}) => {
  await openView(page, "unit", "timeline");
  expect(await regionsOf(page), `${VISUAL}: the regions of unit`).toEqual([
    "sidebar",
    "header",
    "main-session",
    "timeline",
    "unit-facts",
  ]);
  await expectDown(page, "unit", ["header", "main-session", "timeline"]);
  const timeline = await boxOf(region(page, "timeline"));
  const column = await boxOf(region(page, "unit-facts"));
  expect(column.x, `${VISUAL}: the facts are column 2`).toBeGreaterThanOrEqual(
    timeline.x + timeline.width,
  );

  // The control that goes back to the board and the title (the id and the
  // title of the unit) stand above the two columns.
  const back = await boxOf(page.getByRole("button", { name: "Back to the board" }));
  const title = page.getByTestId("unit-title");
  await expect(title, VISUAL).toHaveText(/^WU-005\s*Show the rail$/);
  const titleBox = await boxOf(title);
  expect(back.y + back.height, VISUAL).toBeLessThanOrEqual(titleBox.y + 0.5);
  expect(titleBox.y + titleBox.height, VISUAL).toBeLessThanOrEqual(timeline.y + 0.5);
  expect(titleBox.y + titleBox.height, VISUAL).toBeLessThanOrEqual(column.y + 0.5);

  // Column 2 has the panel UNIT, the panel ROUNDS, then the panel of the
  // layer, each with its header and as high as its content.
  const panels = region(page, "unit-facts").locator(":scope > section");
  await expect(panels, VISUAL).toHaveCount(3);
  await expect(panels.nth(0).getByRole("heading", { level: 3 }), VISUAL).toHaveText("Unit");
  await expect(panels.nth(1).getByRole("heading", { level: 3 }), VISUAL).toHaveText(/^Rounds/);
  await expect(panels.nth(2).getByRole("heading", { level: 3 }), VISUAL).toHaveText("Layer");
  for (const index of [0, 1, 2]) {
    const fits = await panels.nth(index).evaluate((element) => {
      const content = [...element.children].reduce(
        (sum, child) => sum + child.getBoundingClientRect().height,
        0,
      );
      // The border of the panel is all that is not content.
      return Math.abs(element.getBoundingClientRect().height - content) <= 4;
    });
    expect(fits, `${VISUAL}: panel ${index} is as high as its content`).toBe(true);
  }
  // The panels UNIT and ROUNDS show with no scroll at this viewport.
  const rounds = await boxOf(page.getByTestId("unit-rounds"));
  expect(rounds.y + rounds.height, `${VISUAL}: the rounds show with no scroll`).toBeLessThanOrEqual(
    900,
  );

  // The panel UNIT holds the eight facts of the prototype, in its order.
  expect(
    await page.getByTestId("unit-facts").locator("dt").allTextContents(),
    `${VISUAL}: the facts of the unit`,
  ).toEqual(["State", "Waits for", "Owes", "Stack", "Agent", "Cost", "Needs", "Needed by"]);
  // The agent of the unit is its model and its effort.
  await expect(page.getByTestId("unit-agent"), VISUAL).toContainText("model-a, medium");

  // The timeline lists the events of the fixture, the newest first, each
  // with a word for its kind and a sentence.
  await expect(page.getByRole("heading", { name: "Timeline of WU-005" }), VISUAL).toBeVisible();
  await expect(region(page, "timeline"), VISUAL).toContainText("newest first");
  const rows = page.getByTestId("unit-timeline").getByRole("listitem");
  await expect(rows, VISUAL).toHaveCount(6);
  await expect(rows.first(), VISUAL).toContainText("09:28");
  await expect(rows.last(), VISUAL).toContainText("09:05");
  expect(
    await page.getByTestId("unit-timeline-label").allTextContents(),
    `${VISUAL}: the word for the kind of each event`,
  ).toEqual(["start", "owes", "checks", "session", "start", "owes"]);

  // The rounds of the fixture show, one row for each round.
  const round = page.getByTestId("unit-rounds").locator("[data-round]");
  await expect(round, VISUAL).toHaveCount(2);
  await expect(round.nth(0), VISUAL).toContainText("checks failed");
  await expect(round.nth(1), VISUAL).toContainText("in progress");
});

test("DCB-TC-150 dcb_tc_150 the built digest screen has the placement map and the parts of its prototype screen", async ({
  page,
}) => {
  await openView(page, "digest", "digest");
  expect(await regionsOf(page), `${VISUAL}: the regions of digest`).toEqual([
    "sidebar",
    "header",
    "main-session",
    "digest",
  ]);
  await expectDown(page, "digest", ["header", "main-session", "digest"]);

  // The control that goes back to the board stands above the panels.
  const view = region(page, "digest");
  const back = await boxOf(view.getByRole("button", { name: "Back to the board" }));
  const since = page.getByTestId("v3-digest");
  const split = page.getByTestId("v3-time-split");
  const cases = page.getByTestId("v3-cases");
  await expect(cases.getByRole("listitem").first(), VISUAL).toBeVisible();
  const [sinceBox, splitBox, casesBox] = [
    await boxOf(since),
    await boxOf(split),
    await boxOf(cases),
  ];
  expect(back.y + back.height, VISUAL).toBeLessThanOrEqual(sinceBox.y + 0.5);

  // Three panels in two columns: "Since you left" above "Time split", then
  // "Cases" beside them. The view has no other panel.
  expect(await panelHeads(view), `${VISUAL}: the panels of digest`).toEqual([
    "Since you left",
    "Time split",
    "Cases",
  ]);
  expect(splitBox.y, VISUAL).toBeGreaterThanOrEqual(sinceBox.y + sinceBox.height - 0.5);
  expect(Math.abs(splitBox.x - sinceBox.x), VISUAL).toBeLessThanOrEqual(0.5);
  expect(casesBox.x, VISUAL).toBeGreaterThanOrEqual(sinceBox.x + sinceBox.width);
  expect(Math.abs(casesBox.y - sinceBox.y), VISUAL).toBeLessThanOrEqual(0.5);

  // "Since you left": the count of the events, then one line for each thing
  // that changed, as a sentence with a dot.
  await expect(page.getByTestId("v3-digest-events"), VISUAL).toHaveText("4 events");
  const lines = since.getByRole("listitem");
  expect(await lines.allTextContents(), `${VISUAL}: the lines of the digest`).toEqual([
    "WU-010 is merged",
    "WU-014 is done",
    "The agent raised decision D-1 on WU-015",
    "Spec change: One requirement amended",
  ]);

  // The id of a unit in a line is a small button that opens the unit.
  await expect(since.getByRole("button", { name: "Open unit WU-014" }), VISUAL).toHaveAttribute(
    "data-variant",
    "secondary",
  );

  // "Time split": a bar and four rows, each with its share.
  const rows = split.locator("dl > div");
  await expect(rows, VISUAL).toHaveCount(4);
  expect(await split.locator("dt").allTextContents(), `${VISUAL}: the rows of the split`).toEqual([
    "Agents and review",
    "Checks",
    "Your merges",
    "Kernel and other waits",
  ]);
  for (const share of await split.getByTestId("v3-time-split-share").allTextContents()) {
    expect(share, `${VISUAL}: a share of the time`).toMatch(/^\d+%$/);
  }

  // "Cases": the count of the cases that passed, then a row for each case
  // with its dot, its id, its title and its result.
  await expect(page.getByTestId("v3-cases-counts"), VISUAL).toHaveText(
    "12 of 28 passed · 1 failed · 1 in progress",
  );
  const first = cases.getByRole("listitem").first();
  await expect(first, VISUAL).toHaveText(/^TC-001\s*Reads a record of contract 3\.0\.0\s*passed$/);
  await expect(cases.getByRole("listitem").last(), VISUAL).toContainText("not run");
});

test("DCB-TC-145 dcb_tc_145 the built decisions screen has the placement map and the parts of its prototype screen", async ({
  page,
}) => {
  await openView(page, "decisions", "decisions");
  expect(await regionsOf(page), `${VISUAL}: the regions of decisions`).toEqual([
    "sidebar",
    "header",
    "main-session",
    "decisions",
  ]);
  await expectDown(page, "decisions", ["header", "main-session", "decisions"]);

  // The control that goes back to the board stands above two columns: the
  // panel "Decisions", then "For your review" above the talk.
  const view = region(page, "decisions");
  const list = page.getByTestId("v3-decisions");
  const review = page.getByTestId("v3-decisions-review");
  const talk = view.getByTestId("v3-talk");
  const back = await boxOf(view.getByRole("button", { name: "Back to the board" }));
  const [listBox, reviewBox, talkBox] = [await boxOf(list), await boxOf(review), await boxOf(talk)];
  expect(back.y + back.height, VISUAL).toBeLessThanOrEqual(listBox.y + 0.5);
  expect(await panelHeads(view), `${VISUAL}: the panels of decisions`).toEqual([
    "Decisions",
    "For your review",
    "Talk with the host session",
  ]);
  expect(reviewBox.x, VISUAL).toBeGreaterThanOrEqual(listBox.x + listBox.width);
  expect(Math.abs(reviewBox.y - listBox.y), VISUAL).toBeLessThanOrEqual(0.5);
  expect(talkBox.y, VISUAL).toBeGreaterThanOrEqual(reviewBox.y + reviewBox.height - 0.5);
  expect(Math.abs(talkBox.x - reviewBox.x), VISUAL).toBeLessThanOrEqual(0.5);

  // The head of the panel counts the decisions that wait for an answer. The
  // panel lists them, the oldest first, then the answered one.
  await expect(page.getByTestId("v3-decisions-count"), VISUAL).toHaveText(/4$/);
  const cards = list.getByTestId("decision-card");
  expect(
    await cards.evaluateAll((items) => items.map((item) => item.getAttribute("data-decision"))),
    `${VISUAL}: the decisions of the panel`,
  ).toEqual(["D-1", "D-3", "D-5", "D-2", "D-6"]);
  const card = (id: string) => view.locator(`[data-testid="decision-card"][data-decision="${id}"]`);

  // A decision with options: its mark, its unit and the units it affects,
  // the question, the rationale and the evidence as prose, one small button
  // for each option, and the link to the talk.
  const choice = card("D-1");
  await expect(choice.getByTestId("decision-status"), VISUAL).toHaveText("waits for you");
  await expect(choice.getByTestId("decision-affected"), VISUAL).toHaveText(
    "D-1 · WU-005, affects WU-005 and WU-006",
  );
  await expect(choice.getByRole("heading", { level: 4 }), VISUAL).toHaveText(
    "Where does the bench show the reason of a refused control?",
  );
  await expect(choice.getByTestId("decision-rationale"), VISUAL).toHaveText(/^Rationale: /);
  await expect(choice.getByTestId("decision-evidence"), VISUAL).toHaveText(/^Evidence: /);
  await expect(choice.getByTestId("decision-answer-option"), VISUAL).toHaveText([
    "On the control",
    "In the talk",
    "In a notice",
  ]);
  await expect(choice.getByTestId("decision-ask"), VISUAL).toHaveText("Ask about this decision");
  // The kind shows as a badge for a decision that is no choice.
  await expect(choice.getByTestId("decision-kind"), VISUAL).toHaveCount(0);

  // The fix rounds: the buttons say what each option does, and the note
  // says what a skip takes with it.
  const rounds = card("D-2");
  await expect(rounds.getByTestId("decision-kind"), VISUAL).toHaveText("fix rounds");
  await expect(rounds.getByTestId("decision-answer-option"), VISUAL).toHaveText([
    /^More rounds, \d+ more$/,
    "Skip WU-005 and WU-008",
  ]);
  await expect(rounds.getByTestId("decision-skip-note"), VISUAL).toContainText(
    "A skip also skips WU-008, which needs WU-005 and has not merged.",
  );

  // A decision with no option takes the answer as text.
  const text = card("D-3");
  await expect(text, VISUAL).toContainText("This decision has no option. Write the answer.");
  await expect(text.getByLabel("Answer", { exact: true }), VISUAL).toBeVisible();
  await expect(text.getByRole("button", { name: "Send the answer" }), VISUAL).toBeVisible();

  // A gate case: the case, the evidence, the field for the reason of a Not
  // met, then Met and Not met.
  const gate = card("D-5");
  await expect(gate.getByTestId("decision-kind"), VISUAL).toHaveText("gate case");
  await expect(gate.getByTestId("decision-affected"), VISUAL).toHaveText(
    "D-5 · WU-007, case TC-013",
  );
  // The case shows with its title, its step and what the step expects.
  await expect(gate.getByTestId("decision-case-title"), VISUAL).toHaveText(
    "Sends a changed model for one unit",
  );
  await expect(gate.getByTestId("decision-case-steps"), VISUAL).toContainText(
    "Expected: The kernel reads one confirmation that changes WU-003 only.",
  );
  await expect(gate.getByTestId("decision-evidence"), VISUAL).toHaveText(
    "Evidence, a screenshot: screenshots/tc-013-plan.png",
  );
  // A gate case and a decision with no option have no "Ask about this decision".
  await expect(gate.getByTestId("decision-ask"), VISUAL).toHaveCount(0);
  await expect(text.getByTestId("decision-ask"), VISUAL).toHaveCount(0);
  await expect(gate.getByLabel("Reason, needed for Not met"), VISUAL).toBeVisible();
  await expect(gate.getByTestId("decision-answer-option"), VISUAL).toHaveText(["Met", "Not met"]);

  // "For your review": the decision that an agent took, with its answer, and
  // the buttons that accept and overturn it.
  const takenCard = review.getByTestId("decision-card");
  await expect(takenCard, VISUAL).toHaveCount(1);
  await expect(takenCard, VISUAL).toHaveAttribute("data-decision", "D-4");
  await expect(takenCard.getByTestId("decision-status"), VISUAL).toHaveText("decided by the agent");
  await expect(takenCard.getByTestId("decision-answer"), VISUAL).toHaveText("Answer: Leave it out");
  await expect(takenCard.getByRole("button"), VISUAL).toHaveText([
    "Accept the review",
    "Overturn",
    "Ask about this decision",
  ]);
  // Only the opened card can hold the primary button of the view (DESIGN.md
  // Decision item and Review card). The screen opens on the fix rounds, which
  // have no recorded default, so each button of the screen is a secondary one.
  await expect(view.locator('[data-opened="true"] [data-decision="D-2"]'), VISUAL).toHaveCount(1);
  await expect(
    view.locator('button[data-variant="primary"]'),
    `${VISUAL}: the primary buttons of decisions`,
  ).toHaveCount(0);
  await expect(
    view.locator('button[data-variant="secondary"]').first(),
    `${VISUAL}: a button names its variant`,
  ).toBeVisible();

  // The talk is under the review, with its field and the button Send.
  await expect(
    talk.getByRole("heading", { name: "Talk with the host session" }),
    VISUAL,
  ).toBeVisible();
  await expect(talk.getByLabel("Message", { exact: true }), VISUAL).toBeVisible();
});

test("DCB-TC-146 dcb_tc_146 the built steer screen has the placement map and the parts of its prototype screen", async ({
  page,
}) => {
  await openView(page, "steer", "steer");
  expect(await regionsOf(page), `${VISUAL}: the regions of steer`).toEqual([
    "sidebar",
    "header",
    "main-session",
    "steer",
  ]);
  await expectDown(page, "steer", ["header", "main-session", "steer"]);

  // The control that goes back to the board stands above two columns: the
  // steering note, the delivery control and the settings, then the controls
  // that the operator sent.
  const view = region(page, "steer");
  expect(await panelHeads(view), `${VISUAL}: the panels of steer`).toEqual([
    "Steering note",
    "Delivery control",
    "Settings",
    "Controls that you sent",
  ]);
  const note = view.locator("section", {
    has: page.getByRole("heading", { name: "Steering note" }),
  });
  const control = page.getByTestId("lifecycle-bar");
  const settings = page.getByTestId("steer-settings");
  const sent = page.getByTestId("v3-control-list");
  const back = await boxOf(view.getByRole("button", { name: "Back to the board" }));
  const [noteBox, controlBox, settingsBox, sentBox] = [
    await boxOf(note),
    await boxOf(control),
    await boxOf(settings),
    await boxOf(sent),
  ];
  expect(back.y + back.height, VISUAL).toBeLessThanOrEqual(noteBox.y + 0.5);
  expect(controlBox.y, VISUAL).toBeGreaterThanOrEqual(noteBox.y + noteBox.height - 0.5);
  expect(settingsBox.y, VISUAL).toBeGreaterThanOrEqual(controlBox.y + controlBox.height - 0.5);
  expect(Math.abs(controlBox.x - noteBox.x), VISUAL).toBeLessThanOrEqual(0.5);
  expect(Math.abs(settingsBox.x - noteBox.x), VISUAL).toBeLessThanOrEqual(0.5);
  expect(sentBox.x, VISUAL).toBeGreaterThanOrEqual(noteBox.x + noteBox.width);
  expect(Math.abs(sentBox.y - noteBox.y), VISUAL).toBeLessThanOrEqual(0.5);

  // The steering note: the units first, as one row of checkboxes with "Each
  // unit" and only the units that a note can reach, then the note.
  const units = page.getByTestId("steer-units");
  const boxes = units.getByRole("checkbox");
  expect(
    await units
      .locator("[data-unit]")
      .evaluateAll((items) => items.map((item) => item.getAttribute("data-unit"))),
    `${VISUAL}: the units of the note`,
  ).toEqual(["*", "WU-002", "WU-003", "WU-004", "WU-005", "WU-006"]);
  await expect(page.getByTestId("steer-each-unit"), VISUAL).toHaveText("Each unit");
  await expect(boxes.first(), VISUAL).toBeChecked();
  const first = await boxOf(units.locator("[data-unit]").first());
  const last = await boxOf(units.locator("[data-unit]").last());
  expect(Math.abs(last.y - first.y), `${VISUAL}: the units are one row`).toBeLessThanOrEqual(0.5);
  const field = view.getByLabel("Note", { exact: true });
  expect((await boxOf(field)).y, VISUAL).toBeGreaterThanOrEqual(first.y + first.height);
  await expect(view.getByRole("button", { name: "Send the note" }), VISUAL).toBeVisible();
  // Under the note: each note with the directive that came from it.
  const directive = page.getByTestId("steer-directive").first();
  await expect(directive, VISUAL).toContainText("directive");
  await expect(page.getByTestId("steer-directive-from").first(), VISUAL).toHaveText(
    /^from (your note of \d\d:\d\d|the session), /,
  );

  // The delivery control: the mode with its switch, then the pause and the
  // wind-down, each with a line of text.
  await expect(control.getByTestId("lifecycle-mode"), VISUAL).toHaveText("attended");
  await expect(control.getByRole("button"), VISUAL).toHaveText([
    "Switch to auto",
    "Pause",
    "Wind down",
  ]);
  await expect(control, VISUAL).toContainText("In auto mode the judge decides");
  await expect(control, VISUAL).toContainText("A pause starts no new work.");

  // The settings: the two fields, the button, and the line with the values
  // of the record.
  await expect(settings, VISUAL).toContainText("the kernel applies a change at its next pass");
  await expect(settings.getByLabel("Open cap"), VISUAL).toHaveValue("5");
  await expect(settings.getByLabel("Round limit"), VISUAL).toHaveValue("3");
  await expect(
    settings.getByRole("button", { name: "Change the settings" }),
    VISUAL,
  ).toBeDisabled();
  await expect(settings, VISUAL).toContainText("Open cap: 0 or more. At 0 the cap is off.");
  await expect(settings, VISUAL).toContainText(
    "Round limit: 1 or more. Roubo sends no change with 0.",
  );
  await expect(page.getByTestId("steer-settings-now"), VISUAL).toHaveText(
    "Now: open cap 5, round limit 3. The other settings stay as init set them.",
  );

  // The controls that the operator sent: the number of the last one that the
  // kernel handled in the head, then a row for each control, the newest
  // first, with its number, its title, and its state at the right. A refused
  // control shows the reason of the kernel.
  await expect(page.getByTestId("v3-control-handled"), VISUAL).toHaveText(
    "the kernel has handled 3",
  );
  const rows = sent.getByTestId("v3-control-entry");
  expect(
    await rows.evaluateAll((items) =>
      items.map((item) => [
        item.getAttribute("data-control-seq"),
        item.getAttribute("data-control-status"),
      ]),
    ),
    `${VISUAL}: the controls of steer`,
  ).toEqual([
    ["4", "sent"],
    ["3", "refused"],
    ["2", "applied"],
    ["1", "applied"],
  ]);
  await expect(rows.nth(0).getByTestId("v3-control-title"), VISUAL).toHaveText(
    "Steering note to WU-004, WU-005",
  );
  await expect(rows.nth(1).getByTestId("v3-control-reason"), VISUAL).toHaveText(
    "WU-001 is merged, so a note cannot reach it.",
  );
  const title = await boxOf(rows.nth(0).getByTestId("v3-control-title"));
  const state = await boxOf(rows.nth(0).getByTestId("v3-control-state"));
  expect(state.x, `${VISUAL}: the state is at the right`).toBeGreaterThanOrEqual(
    title.x + title.width,
  );
});

test("DCB-TC-144 dcb_tc_144 the built map screen has the placement map and the parts of its prototype screen", async ({
  page,
}) => {
  await openView(page, "map", "map");
  expect(await regionsOf(page), `${VISUAL}: the regions of map`).toEqual([
    "sidebar",
    "header",
    "main-session",
    "map",
  ]);
  await expectDown(page, "map", ["header", "main-session", "map"]);

  // The link of the header is marked as the open view.
  await expect(page.getByTestId("v3-open-map"), VISUAL).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("v3-open-digest"), VISUAL).not.toHaveAttribute("aria-current");

  // The head of the map: its title, what the map shows, and the control that
  // goes back to the board at the right.
  const view = region(page, "map");
  const title = view.getByRole("heading", { name: "Dependencies" });
  await expect(view, VISUAL).toContainText(
    "left to right in the order of the work, one lane for each stack",
  );
  const back = view.getByRole("button", { name: "Back to the board" });
  const [titleBox, backBox, viewBox] = [await boxOf(title), await boxOf(back), await boxOf(view)];
  expect(backBox.x, VISUAL).toBeGreaterThan(titleBox.x + titleBox.width);
  expect(viewBox.x + viewBox.width - (backBox.x + backBox.width), VISUAL).toBeLessThan(24);

  // One lane for each stack, a node for each unit, and one node for a run of
  // planned units (DCB-TC-034).
  expect(await page.getByTestId("map-lane").count(), `${VISUAL}: the lanes`).toBeGreaterThan(1);
  expect(await page.getByTestId("map-node").count(), `${VISUAL}: the nodes`).toBeGreaterThan(1);
  await expect(page.getByTestId("map-fold").first(), VISUAL).toContainText("planned units");

  // The bar under the map, for the unit that the fixture selects. Its first
  // line has the unit, what it needs and what needs it, with the button of
  // the merge at the right. The note of the merge is under that line.
  const bar = page.getByTestId("map-bar");
  await expect(bar, VISUAL).toHaveAttribute("data-unit", "WU-004");
  const canvas = await boxOf(page.getByTestId("map-scroll"));
  const barBox = await boxOf(bar);
  expect(barBox.y, VISUAL).toBeGreaterThanOrEqual(canvas.y + canvas.height - 0.5);
  const line = bar.getByTestId("map-bar-line");
  await expect(line.getByRole("heading", { level: 4 }), VISUAL).toHaveText(["Needs", "Needed by"]);
  const [unitBox, needsBox, byBox, buttonBox, lineBox] = [
    await boxOf(bar.getByTestId("map-bar-title")),
    await boxOf(bar.getByTestId("map-needs")),
    await boxOf(bar.getByTestId("map-needed-by-count")),
    await boxOf(bar.getByTestId("merge-button")),
    await boxOf(line),
  ];
  expect(needsBox.x, VISUAL).toBeGreaterThan(unitBox.x);
  expect(byBox.x, VISUAL).toBeGreaterThan(needsBox.x);
  expect(buttonBox.x, `${VISUAL}: the button is at the right`).toBeGreaterThan(byBox.x);
  expect(buttonBox.y, `${VISUAL}: the button is on the first line`).toBeLessThan(
    lineBox.y + lineBox.height,
  );
  expect(
    Math.abs(buttonBox.y + buttonBox.height / 2 - (lineBox.y + lineBox.height / 2)),
    `${VISUAL}: the button is at the centre of the line`,
  ).toBeLessThanOrEqual(1);
  // The lanes s1 to s6 show above the bar, and the map scrolls to the lanes
  // under them: the page of a bench has its title and its tabs above the
  // Delivery tab, which the prototype screen leaves out.
  const sixth = await boxOf(page.locator('[data-testid="map-lane"][data-lane="s6"]'));
  expect(sixth.y + sixth.height, `${VISUAL}: the lane s6 is above the bar`).toBeLessThanOrEqual(
    barBox.y + 0.5,
  );
  expect(
    await page
      .getByTestId("map-scroll")
      .evaluate((element) => element.scrollHeight > element.clientHeight),
    `${VISUAL}: the map scrolls to its other lanes`,
  ).toBe(true);
  expect(lineBox.x + lineBox.width - (buttonBox.x + buttonBox.width), VISUAL).toBeLessThan(2);
  await expect(bar.getByTestId("merge-button"), VISUAL).toHaveText(/^Merge on GitHub/);
  const note = bar.getByTestId("map-merge-note");
  await expect(note, VISUAL).toContainText("Merge one layer at a time.");
  expect((await boxOf(note)).y, `${VISUAL}: the note is under the line`).toBeGreaterThanOrEqual(
    lineBox.y + lineBox.height - 0.5,
  );
  // The list in text names each unit that needs the selected one
  // (DCB-TC-036).
  const count = Number(
    ((await bar.getByTestId("map-needed-by-count").textContent()) ?? "").match(/\d+/)?.[0],
  );
  await expect(bar.getByTestId("map-needed-by").getByRole("listitem"), VISUAL).toHaveCount(count);
});

/** The plan and the confirmation are two columns, the confirmation at the right. */
async function expectPlanColumns(page: Page, screen: string): Promise<void> {
  const plan = await boxOf(region(page, "plan"));
  const confirm = await boxOf(region(page, "confirm"));
  expect(confirm.x, `${VISUAL}: the confirmation of ${screen} is column 2`).toBeGreaterThanOrEqual(
    plan.x + plan.width,
  );
  expect(Math.abs(confirm.y - plan.y), `${VISUAL}: the columns of ${screen}`).toBeLessThanOrEqual(
    0.5,
  );
  // Column 1 holds the roles and then the plan; column 2 holds the settings,
  // the permission mode and the confirmation.
  expect(await panelHeads(region(page, "plan")), `${VISUAL}: column 1 of ${screen}`).toEqual([
    "Roles",
    "Plan",
  ]);
  expect(await panelHeads(region(page, "confirm")), `${VISUAL}: column 2 of ${screen}`).toEqual([
    "Settings",
    "Permission mode",
    "Confirm",
  ]);
}

/** The plan is a table with a group of rows for each stack. */
async function expectPlanTable(page: Page, stacks: string[]): Promise<void> {
  const table = page.getByTestId("plan-units");
  // The heads as the page draws them: as written, not in capitals.
  await expect(table.locator("thead th"), `${VISUAL}: the columns of the plan`).toHaveText(
    ["Unit", "Title", "Model", "Effort", "Cost", "Time"],
    { useInnerText: true },
  );
  expect(
    await page
      .getByTestId("plan-stack")
      .evaluateAll((groups) => groups.map((group) => group.getAttribute("data-stack"))),
    `${VISUAL}: the stacks of the plan`,
  ).toEqual(stacks);
  // Each row holds its unit, its title, the two fields, its cost and its
  // time, from left to right on one line of cells.
  const row = page.getByTestId("plan-unit").first();
  const cells = [
    await boxOf(row.locator("th")),
    await boxOf(row.getByTestId("plan-unit-title")),
    await boxOf(row.getByTestId("plan-unit-model")),
    await boxOf(row.getByTestId("plan-unit-effort")),
    await boxOf(row.getByTestId("plan-unit-cost")),
    await boxOf(row.getByTestId("plan-unit-time")),
  ];
  for (let index = 1; index < cells.length; index += 1) {
    const before = cells[index - 1];
    const cell = cells[index];
    if (before === undefined || cell === undefined) throw new Error("no cell");
    expect(cell.x, `${VISUAL}: cell ${index} of a unit`).toBeGreaterThanOrEqual(
      before.x + before.width - 0.5,
    );
  }
}

test("DCB-TC-142 dcb_tc_142 the built plan screen has the placement map and the parts of its prototype screen", async ({
  page,
}) => {
  await openView(page, "plan", "plan");
  expect(await regionsOf(page), `${VISUAL}: the regions of plan`).toEqual([
    "sidebar",
    "header",
    "main-session",
    "plan",
    "confirm",
  ]);
  await expectDown(page, "plan", ["header", "main-session", "plan"]);
  await expectPlanColumns(page, "plan");

  // The roles: side by side in a panel of their own, each with what it does,
  // its model and its effort.
  const roles = page.getByTestId("plan-role");
  await expect(roles, VISUAL).toHaveCount(2);
  const [first, second] = [await boxOf(roles.nth(0)), await boxOf(roles.nth(1))];
  expect(Math.abs(second.y - first.y), `${VISUAL}: the roles are one row`).toBeLessThanOrEqual(0.5);
  expect(second.x, VISUAL).toBeGreaterThanOrEqual(first.x + first.width);
  await expect(roles.getByTestId("plan-role-text"), VISUAL).toHaveText([
    "Writes each unit",
    "Verifies each gate",
  ]);
  await expect(roles.nth(0).getByRole("combobox"), VISUAL).toHaveCount(2);

  // The plan: its summary and its hash in the head, then the table.
  await expect(page.getByTestId("plan-summary"), VISUAL).toHaveText(
    /^\d+ units, (\d+ gates?, )?\d+ stacks?, \d+ at a time$/,
  );
  const stacks = await page
    .getByTestId("plan-stack")
    .evaluateAll((groups) => groups.map((group) => group.getAttribute("data-stack") ?? ""));
  expect(stacks.length, `${VISUAL}: the plan has a group for each stack`).toBeGreaterThan(1);
  await expectPlanTable(page, stacks);
  // A unit has no label of its role, and no line of its estimate under it.
  await expect(page.getByTestId("plan-unit").first(), VISUAL).not.toContainText("coder");

  // The settings: where they come from, each value with its unit, and what
  // a setting does not change.
  const settings = page.getByTestId("plan-settings");
  await expect(settings.getByTestId("plan-settings-source"), VISUAL).toHaveText(
    "from the options of init",
  );
  await expect(settings.locator("dt"), VISUAL).toHaveText([
    "Open cap",
    "Round limit",
    "Branch prefix",
    "Tracker",
  ]);
  await expect(settings.getByTestId("plan-setting-open-cap"), VISUAL).toHaveText(
    / layers$|^no cap$/,
  );
  await expect(settings.getByTestId("plan-setting-round-limit"), VISUAL).toHaveText(/ rounds?$/);
  await expect(settings.getByTestId("plan-setting-api-key"), VISUAL).toHaveText(
    /^API key: (not )?allowed$/,
  );
  await expect(settings.getByTestId("plan-settings-note"), VISUAL).toContainText(
    "After the start, Steer changes the open cap and the round limit.",
  );

  // The permission mode: the mode as a badge beside "Each agent".
  const mode = page.getByTestId("plan-permission-mode");
  await expect(mode.locator("dt"), VISUAL).toHaveText("Each agent");
  await expect(mode.getByTestId("plan-permission-mode-value"), VISUAL).toBeVisible();
  await expect(page.getByTestId("plan-permission-mode-warning"), VISUAL).toHaveCount(0);

  // The confirmation: the estimates and the changes of the operator, the
  // soft budget, the mode, and one primary button with what it does.
  const confirm = region(page, "confirm").locator("section").last();
  await expect(confirm.locator("dt"), VISUAL).toHaveText([
    "Cost estimate",
    "Run time",
    "Agent time",
    "At a time",
    "Your changes",
  ]);
  await expect(page.getByTestId("plan-estimate-run-time"), VISUAL).toHaveText(
    /^about |^not known$/,
  );
  await expect(page.getByTestId("plan-parallel-limit"), VISUAL).toHaveText(/^\d+ units?$/);
  await expect(page.getByTestId("plan-overrides"), VISUAL).toHaveText("none");
  await expect(confirm.getByLabel("Soft budget in USD"), VISUAL).toBeVisible();
  await expect(page.getByTestId("plan-mode").locator("option"), VISUAL).toHaveText([
    "Attended: you decide",
    "Auto: the agent decides",
  ]);
  const button = page.getByTestId("plan-confirm");
  await expect(button, VISUAL).toHaveText("Confirm the plan");
  await expect(button, VISUAL).toHaveAttribute("data-variant", "primary");
  expect(
    await region(page, "confirm").locator('button[data-variant="primary"]').count(),
    `${VISUAL}: the primary buttons of plan`,
  ).toBe(1);
  await expect(page.getByTestId("plan-confirm-note"), VISUAL).toHaveText(
    "Your confirmation starts the delivery. Roubo runs no merge command: you merge each layer on the forge. The kernel refuses the confirmation when the plan changes first.",
  );
  // A change of the operator shows in the confirmation, and its field is marked.
  const model = page.getByTestId("plan-unit-model").first();
  const other = await model.locator("option").evaluateAll(
    (options, now) => {
      const values = options.map((option) => (option as HTMLOptionElement).value);
      return values.find((value) => value !== "" && value !== now) ?? "";
    },
    await model.inputValue(),
  );
  expect(other, `${VISUAL}: the plan offers another model`).not.toBe("");
  await model.selectOption(other);
  await expect(page.getByTestId("plan-overrides"), VISUAL).toContainText(` to ${other}`);
});

test("DCB-TC-143 dcb_tc_143 the built plan-changed screen has the placement map and the parts of its prototype screen", async ({
  page,
}) => {
  await openView(page, "plan-changed", "refusal");
  expect(await regionsOf(page), `${VISUAL}: the regions of plan-changed`).toEqual([
    "sidebar",
    "header",
    "main-session",
    "refusal",
    "plan",
    "confirm",
  ]);
  await expectDown(page, "plan-changed", ["header", "main-session", "refusal", "plan"]);
  await expectPlanColumns(page, "plan-changed");

  // The refusal stands above both columns: its title, the reason of the
  // kernel, and the list of the changes.
  const refusal = await boxOf(region(page, "refusal"));
  const plan = await boxOf(region(page, "plan"));
  const confirm = await boxOf(region(page, "confirm"));
  expect(Math.abs(refusal.x - plan.x), VISUAL).toBeLessThanOrEqual(0.5);
  expect(
    Math.abs(refusal.x + refusal.width - (confirm.x + confirm.width)),
    `${VISUAL}: the refusal is as wide as both columns`,
  ).toBeLessThanOrEqual(0.5);
  const callout = region(page, "refusal").getByRole("alert");
  await expect(callout, VISUAL).toContainText("The kernel refused your confirmation");
  await expect(page.getByTestId("plan-refusal-reason"), VISUAL).toContainText(
    "the plan changed before the confirmation",
  );
  await expect(page.getByTestId("plan-changed-note"), VISUAL).toHaveText(
    /^The delivery did not start\. Plan \S+ has 3 changes: WU-005 changed, WU-009 is new, and WU-004 now needs WU-009\.$/,
  );

  // The plan marks a changed unit and a new unit, each with a badge beside
  // its title and a line that says what changed.
  await expectPlanTable(page, ["s1", "s2", "s3"]);
  const changed = page.locator('[data-testid="plan-unit"][data-unit="WU-005"]');
  const added = page.locator('[data-testid="plan-unit"][data-unit="WU-009"]');
  await expect(changed, VISUAL).toHaveAttribute("data-changed", "true");
  await expect(changed.getByTestId("plan-changed-mark"), VISUAL).toHaveText("changed");
  await expect(changed.getByTestId("plan-unit-change"), VISUAL).toHaveText(
    "It now waits for WU-002 and WU-004. Its cost was USD 6.10.",
  );
  await expect(added.getByTestId("plan-changed-mark"), VISUAL).toHaveText("new");
  await expect(added.getByTestId("plan-unit-change"), VISUAL).toHaveText(
    /^This unit was not in plan \S+\.$/,
  );
  const mark = await boxOf(changed.getByTestId("plan-changed-mark"));
  const title = await boxOf(changed.getByTestId("plan-unit-title"));
  expect(mark.x, `${VISUAL}: the mark is beside the title`).toBeGreaterThanOrEqual(
    title.x + title.width - 0.5,
  );
  await expect(
    page.locator('[data-testid="plan-unit"][data-unit="WU-001"]'),
    VISUAL,
  ).toHaveAttribute("data-changed", "false");
  // A unit that only waits for one more unit has no mark: the notice names it.
  const waits = page.locator('[data-testid="plan-unit"][data-unit="WU-004"]');
  await expect(waits, VISUAL).toHaveAttribute("data-changed", "false");
  await expect(waits.getByTestId("plan-changed-mark"), VISUAL).toHaveCount(0);
  // The estimates of the confirmation carry no mark.
  await expect(
    page.getByTestId("plan-estimates").getByTestId("plan-changed-mark"),
    VISUAL,
  ).toHaveCount(0);

  // The permission mode denies each call that needs an approval: the mode is
  // a danger badge, and the warning has its title and what to do.
  const warning = page.getByTestId("plan-permission-mode-warning");
  await expect(warning, VISUAL).toContainText("Each call that needs an approval is denied");
  await expect(warning, VISUAL).toContainText("In dontAsk mode no one can approve a call");
  await expect(page.getByTestId("plan-permission-mode-value"), VISUAL).toHaveText("dontAsk");

  // The confirmation: one primary button that takes the new plan, with no
  // confirmation before it, and what stays.
  const take = page.getByTestId("plan-accept-new");
  await expect(take, VISUAL).toHaveText("Use the new plan");
  await expect(take, VISUAL).toHaveAttribute("data-variant", "primary");
  await expect(page.getByTestId("plan-confirm"), VISUAL).toHaveCount(0);
  await expect(page.getByTestId("plan-confirm-note"), VISUAL).toHaveText(
    "The confirmation is available after you take the new plan. Your budget, your mode and your model changes stay.",
  );
  // Once the operator takes the new plan, the marks go and the confirmation opens.
  await take.click();
  await expect(page.getByTestId("plan-confirm"), VISUAL).toHaveText("Confirm the plan");
  await expect(page.getByTestId("plan-changed-mark"), VISUAL).toHaveCount(0);
  await expect(region(page, "refusal").getByRole("alert"), VISUAL).toContainText(
    "The kernel refused your confirmation",
  );
});
