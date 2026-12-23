import { expect, test, type Locator, type Page } from "@playwright/test";
import { screenFixturePath } from "./_support/scripted-kernel.js";

// The check of each built screen of the Delivery home against its prototype
// screen, in the BUILT app: DCB-TC-137, DCB-TC-138, DCB-TC-151 and DCB-TC-154
// to DCB-TC-159. DCB-TC-163 and DCB-TC-164 check the two screens that show no
// delivery the same way. Each test opens the screen from its fixture file at
// 1440 by 900, as the recipe of the screen says, and compares two things with
// the prototype screen:
//
//   - the placement map: each region, its column and its place in the column;
//   - the parts inside the regions: the header on one line with its three
//     links, the line "Main session" on one row, the numbered items of the
//     strip with one primary button, and the board with one trunk. A screen
//     with no delivery has its heading and the parts below it instead.
//
// The server of the harness runs with ROUBO_E2E=1, so the path
// /projects/demo/benches/fixture?delivery-state=<screen> shows the screen. No
// reset is needed: the fixture bench is not in the state that a reset wipes.

const VISUAL = "the check against the prototype screen";

test.use({ viewport: { width: 1440, height: 900 } });

// The placement map of the home screens of the prototype: the regions in the
// order of the document, and the column of each.
const HOME_REGIONS = ["sidebar", "header", "main-session", "needs-you", "stack-board", "rail"];
const HOME_COLUMNS: Record<string, number> = {
  sidebar: 1,
  header: 1,
  "main-session": 1,
  "needs-you": 1,
  "stack-board": 1,
  rail: 2,
};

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

/** Opens the screen, and waits for the region that shows once it is drawn. */
async function openScreen(page: Page, screen: string, drawn = "stack-board"): Promise<void> {
  const res = await page.goto(screenFixturePath(screen));
  expect(res?.status(), `${VISUAL}: the path of ${screen} loads`).toBe(200);
  await expect(region(page, drawn), `${VISUAL}: ${screen} shows`).toBeVisible({
    timeout: 20_000,
  });
}

/** The regions of the page, in the order of the document. */
async function regionsOf(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll("[data-region]")].map(
      (element) => element.getAttribute("data-region") ?? "",
    ),
  );
}

/** The placement map of the built screen equals the one of the prototype. */
async function expectHomePlacement(page: Page, screen: string): Promise<void> {
  const regions = await regionsOf(page);
  expect(regions, `${VISUAL}: the regions of ${screen}`).toEqual(HOME_REGIONS);
  const board = await boxOf(region(page, "stack-board"));
  const columns: Record<string, number> = {};
  for (const name of regions) {
    const box = await boxOf(region(page, name));
    columns[name] = box.x >= board.x + board.width ? 2 : 1;
  }
  expect(columns, `${VISUAL}: the column of each region of ${screen}`).toEqual(HOME_COLUMNS);
  // Column 1 runs down in the order of the prototype.
  const column1 = ["header", "main-session", "needs-you", "stack-board"];
  for (let index = 1; index < column1.length; index += 1) {
    const above = await boxOf(region(page, column1[index - 1] ?? ""));
    const below = await boxOf(region(page, column1[index] ?? ""));
    expect(below.y, `${VISUAL}: ${column1[index]} of ${screen}`).toBeGreaterThanOrEqual(
      above.y + above.height,
    );
  }
  // The rail stands beside the board, and the sidebar to the left of column 1.
  const rail = await boxOf(region(page, "rail"));
  expect(rail.y, `${VISUAL}: the rail of ${screen}`).toBeLessThan(board.y + board.height);
  const sidebar = await boxOf(region(page, "sidebar"));
  expect(sidebar.x + sidebar.width, `${VISUAL}: the sidebar of ${screen}`).toBeLessThanOrEqual(
    board.x,
  );
}

/**
 * The parts that each home screen of the prototype has inside its regions: a
 * header of one line with the links of the views, a line "Main session" of
 * one row, and a board with the panel head and one trunk.
 */
async function expectHomeParts(page: Page, screen: string, steer = true): Promise<void> {
  const header = page.getByTestId("v3-header");
  const phase = await boxOf(header.getByTestId("v3-header-phase"));
  const links = header.getByRole("navigation", { name: "Views of the delivery" });
  await expect(links.getByRole("button"), `${VISUAL}: the links of ${screen}`).toHaveText(
    steer
      ? ["Dependencies", "Cases, time and digest", "Steer and control"]
      : ["Dependencies", "Cases, time and digest"],
  );
  for (const link of await links.getByRole("button").all()) {
    const box = await boxOf(link);
    expect(
      Math.abs(box.y + box.height / 2 - (phase.y + phase.height / 2)),
      `${VISUAL}: the header of ${screen} is one line`,
    ).toBeLessThan(16);
  }
  // The controls of the delivery are in Steer, and not under the header.
  await expect(page.getByTestId("lifecycle-bar"), VISUAL).toHaveCount(0);

  const line = page.getByRole("region", { name: "Main session" });
  const state = await boxOf(line.getByTestId("session-state"));
  const seen = await boxOf(line.getByTestId("session-seen"));
  expect(
    Math.abs(seen.y + seen.height / 2 - (state.y + state.height / 2)),
    `${VISUAL}: the line of ${screen} is one row`,
  ).toBeLessThan(16);

  const board = page.getByRole("region", { name: "Stacks" });
  await expect(board, VISUAL).toContainText("the lowest layer stands on the trunk");
  await expect(board.getByTestId("board-trunk"), `${VISUAL}: one trunk on ${screen}`).toHaveCount(
    1,
  );
  const trunk = await boxOf(board.getByTestId("board-trunk"));
  const lowest = await boxOf(board.getByTestId("stack-layer"));
  expect(trunk.y, `${VISUAL}: the trunk closes the board of ${screen}`).toBeGreaterThan(lowest.y);
}

function strip(page: Page): Locator {
  return page.getByRole("region", { name: "Needs you" });
}

function items(page: Page): Locator {
  return strip(page).getByTestId("needs-you-item");
}

/**
 * The strip has its items in this order, numbered, and one primary button,
 * which is in the first item.
 */
async function expectStrip(page: Page, kinds: string[]): Promise<void> {
  await expect(items(page), VISUAL).toHaveCount(kinds.length);
  for (const [index, kind] of kinds.entries()) {
    const item = items(page).nth(index);
    await expect(item, VISUAL).toHaveAttribute("data-kind", kind);
    await expect(item, VISUAL).toHaveAttribute("data-first", index === 0 ? "true" : "false");
    await expect(item.locator(":scope > :first-child"), VISUAL).toHaveText(String(index + 1));
  }
  const primaries = (scope: Locator) =>
    scope.evaluate(
      (element) =>
        [...element.querySelectorAll("button, a")].filter((control) =>
          control.classList.contains("bg-accent"),
        ).length,
    );
  expect(await primaries(strip(page)), `${VISUAL}: the strip has one primary button`).toBe(1);
  expect(
    await primaries(items(page).first()),
    `${VISUAL}: the primary button is in the first item`,
  ).toBe(1);
}

/**
 * The rail of a home screen, as the prototype screen has it: the panel
 * "Decisions" with the decision that waits, its rationale and its buttons;
 * the panel "Talk" with its note; then the panel "Cost and time". A phase
 * that takes no answer has the one button that opens the card, and `note` is
 * the note of the talk in a phase that takes no message.
 */
async function expectRail(
  page: Page,
  screen: string,
  { answers = true, note = "Arrives at the next yield" } = {},
): Promise<void> {
  const rail = region(page, "rail");
  await expect(
    rail.locator(":scope > section > header h3"),
    `${VISUAL}: the panels of the rail of ${screen}`,
  ).toHaveText([/^Decisions/, /^Talk/, /^Cost and time/]);
  const decision = rail.getByTestId("v3-rail-decision");
  await expect(decision, `${VISUAL}: the decision of ${screen}`).toHaveCount(1);
  await expect(decision, VISUAL).toContainText("waits for you");
  await expect(
    decision.getByTestId("v3-rail-decision-rationale"),
    `${VISUAL}: the rationale of the decision of ${screen}`,
  ).toHaveText("The coder took no option. The kernel refuses a control with one line of text.");
  // The rail has the options of the decision, or the one button that opens the
  // card, and never the two.
  await expect(
    decision.getByTestId("v3-rail-answer-option"),
    `${VISUAL}: the options of the decision of ${screen}`,
  ).toHaveText(answers ? ["On the control", "In the talk", "In a notice"] : []);
  await expect(
    decision.getByTestId("v3-rail-open-decision"),
    `${VISUAL}: the button that opens the decision of ${screen}`,
  ).toHaveText(answers ? [] : ["Answer"]);
  await expect(rail.getByTestId("v3-open-decisions"), VISUAL).toHaveText("Open each decision");
  await expect(
    rail.getByRole("heading", { name: "Talk with the host session" }),
    VISUAL,
  ).toBeVisible();
  await expect(
    rail.getByTestId("talk-note"),
    `${VISUAL}: the note of the talk of ${screen}`,
  ).toHaveText(note);
  await expect(rail.getByTestId("v3-cost"), VISUAL).toBeVisible();
  await expect(rail.getByTestId("v3-run-time"), VISUAL).toBeVisible();
}

/**
 * The placement map of a screen with no delivery: the sidebar, then the region
 * "empty", both in column 1. The region stands to the right of the sidebar and
 * below the tabs, and starts at the left edge of the tabs. There is no other
 * region, so there is no board and no rail.
 */
async function expectEmptyPlacement(page: Page, screen: string): Promise<void> {
  expect(await regionsOf(page), `${VISUAL}: the regions of ${screen}`).toEqual([
    "sidebar",
    "empty",
  ]);
  const sidebar = await boxOf(region(page, "sidebar"));
  const tabs = await boxOf(page.getByRole("tablist"));
  const empty = await boxOf(region(page, "empty"));
  expect(sidebar.x + sidebar.width, `${VISUAL}: the sidebar of ${screen}`).toBeLessThanOrEqual(
    empty.x,
  );
  expect(empty.y, `${VISUAL}: ${screen} is below the tabs`).toBeGreaterThanOrEqual(
    tabs.y + tabs.height,
  );
  expect(
    Math.abs(empty.x - tabs.x),
    `${VISUAL}: ${screen} starts at the left edge of the tabs`,
  ).toBeLessThan(1);
}

/** The parts run down in this order, with no overlap. */
async function expectInOrder(screen: string, parts: Locator[]): Promise<void> {
  for (let index = 1; index < parts.length; index += 1) {
    const above = await boxOf(parts[index - 1] as Locator);
    const below = await boxOf(parts[index] as Locator);
    expect(below.y, `${VISUAL}: part ${index + 1} of ${screen}`).toBeGreaterThanOrEqual(
      above.y + above.height,
    );
  }
}

function title(item: Locator): Locator {
  return item.getByTestId("needs-you-title");
}

test("DCB-TC-137 dcb_tc_137 the built delivery screen has the placement map and the parts of its prototype screen", async ({
  page,
}) => {
  await openScreen(page, "delivery");
  await expectHomePlacement(page, "delivery");
  await expectHomeParts(page, "delivery");
  // Each item of the strip has a number and a title, as in the prototype:
  // the layers that can merge, then the decisions.
  await expectStrip(page, ["merge", "decision"]);
  // A layer is a card whose title opens it, with the facts of the forge.
  const board = page.getByRole("region", { name: "Stacks" });
  const layer = board.locator('[data-testid="stack-layer"][data-can-merge="true"]').first();
  await expect(layer.getByTestId("layer-open"), VISUAL).toBeVisible();
  await expect(layer.getByTestId("layer-forge"), VISUAL).toContainText("required passed");
  await expect(layer.getByTestId("merge-button"), VISUAL).toHaveText(/^Merge on GitHub/);
  // The rail: the decision with a button for each option, the talk with the
  // host session, then the cost and the run time as the large figures.
  await expectRail(page, "delivery");
  const rail = region(page, "rail");
  await expect(rail.getByTestId("v3-cost"), VISUAL).toHaveText("USD 9.40 of USD 20 soft budget");
  await expect(rail.getByTestId("v3-run-time"), VISUAL).toContainText("of 2 h run time");
  await expect(rail.getByTestId("v3-run-time"), VISUAL).toContainText("Expected finish");
  await expect(rail.getByTestId("v3-idle-share"), VISUAL).toHaveText("Idle share20%");
  await expect(rail.getByTestId("v3-time-split"), VISUAL).toHaveCount(0);
});

test("DCB-TC-138 dcb_tc_138 the built ready-cap screen has the placement map and the prompt of its prototype screen", async ({
  page,
}) => {
  await openScreen(page, "ready-cap");
  await expectHomePlacement(page, "ready-cap");
  await expectHomeParts(page, "ready-cap");
  await expect(page.getByTestId("v3-header-open")).toHaveText("5 of 5 open · 2 ready");
  const cap = items(page).first();
  await expect(cap, VISUAL).toHaveAttribute("data-kind", "cap");
  await expect(title(cap), VISUAL).toHaveText("The open cap is reached: 5 of 5 layers are open");
  await expect(cap, VISUAL).toContainText(
    "No new unit starts until a layer merges. The cap holds WU-008.",
  );
  // The line "Main session" says what the cap holds.
  await expect(page.getByTestId("session-state-note"), VISUAL).toHaveText(
    "The open cap holds WU-008",
  );
  // One primary button for the lowest ready layer, and a small one for each
  // other, on one line.
  const buttons = cap.getByTestId("merge-button");
  await expect(buttons, VISUAL).toHaveText(["Merge WU-002 on GitHub↗", "WU-004↗"]);
  await expect(buttons.nth(0), VISUAL).toHaveAttribute("data-variant", "primary");
  await expect(buttons.nth(1), VISUAL).toHaveAttribute("data-variant", "secondary");
  const first = await boxOf(buttons.nth(0));
  const second = await boxOf(buttons.nth(1));
  expect(
    Math.abs(first.y + first.height / 2 - (second.y + second.height / 2)),
    `${VISUAL}: the buttons of the prompt are on one line`,
  ).toBeLessThan(12);
});

test("DCB-TC-151 dcb_tc_151 the built host-stopped screen has the placement map and the parts of its prototype screen", async ({
  page,
}) => {
  await openScreen(page, "host-stopped");
  await expectHomePlacement(page, "host-stopped");
  await expectHomeParts(page, "host-stopped");
  await expect(page.getByTestId("v3-header-phase"), VISUAL).toHaveText("host stopped");
  const line = page.getByRole("region", { name: "Main session" });
  await expect(line.getByTestId("session-state"), VISUAL).toHaveText("Stopped");
  await expect(line.getByTestId("session-state-note"), VISUAL).toHaveText(
    "Last known work, from the record",
  );
  await expect(line.getByTestId("session-seen"), VISUAL).toContainText("last sign of life");
  const stopped = items(page).first();
  await expect(stopped, VISUAL).toHaveAttribute("data-kind", "stopped");
  await expect(title(stopped), VISUAL).toHaveText("The host session stopped");
  await expect(stopped, VISUAL).toContainText(
    "Controls wait until a host runs again. You can still merge a layer on the forge.",
  );
  // The small button of the model stands before the one primary button.
  await expect(stopped.getByRole("button"), VISUAL).toHaveText([
    "Change model",
    "Start the host again",
  ]);
  // A layer that can merge keeps its button, and says what the merge waits for.
  const layer = page.locator('[data-testid="stack-layer"][data-can-merge="true"]').first();
  await expect(layer.getByTestId("merge-button"), VISUAL).toBeVisible();
  await expect(layer.getByTestId("layer-merge-held"), VISUAL).toHaveText(
    "You can merge now. The kernel moves the layers above when a host runs again.",
  );
  await expectRail(page, "host-stopped");
});

test("DCB-TC-154 dcb_tc_154 the built session-asks screen has the placement map and the parts of its prototype screen", async ({
  page,
}) => {
  await openScreen(page, "session-asks");
  await expectHomePlacement(page, "session-asks");
  await expectHomeParts(page, "session-asks");
  const line = page.getByRole("region", { name: "Main session" });
  await expect(line, VISUAL).toHaveAttribute("data-state", "asks");
  await expect(line.getByTestId("session-state"), VISUAL).toHaveText(
    "Asks for a permission in the terminal",
  );
  const asks = items(page).first();
  await expect(asks, VISUAL).toHaveAttribute("data-kind", "permission");
  await expect(title(asks), VISUAL).toHaveText("The main session asks for a permission");
  await expect(asks, VISUAL).toContainText(
    "It can do no new work until you answer in the terminal.",
  );
  await expect(asks.getByRole("button", { name: "Open the terminal" }), VISUAL).toBeVisible();
  await expectRail(page, "session-asks");
});

test("DCB-TC-155 dcb_tc_155 the built session-long screen has the placement map and the parts of its prototype screen", async ({
  page,
}) => {
  await openScreen(page, "session-long");
  await expectHomePlacement(page, "session-long");
  await expectHomeParts(page, "session-long");
  const line = page.getByRole("region", { name: "Main session" });
  await expect(line, VISUAL).toHaveAttribute("data-state", "long");
  await expect(line.getByTestId("session-state"), VISUAL).toHaveText("Same work for 1 h 14 min");
  await expect(line.getByTestId("session-work"), VISUAL).toHaveText(["WU-005 coder 1 h 14 min"]);
  await expect(line.getByRole("status"), VISUAL).toContainText(
    "More than 60 min. This can be a long run or a stall.",
  );
  // The host still gives signs of life: the screen shows no stopped host.
  await expect(line.getByTestId("session-seen"), VISUAL).toContainText("alive");
  await expect(page.getByTestId("v3-header-phase"), VISUAL).toHaveText("running");
  await expectRail(page, "session-long");
});

test("DCB-TC-156 dcb_tc_156 the built session-outside screen has the placement map and the parts of its prototype screen", async ({
  page,
}) => {
  await openScreen(page, "session-outside");
  await expectHomePlacement(page, "session-outside");
  await expectHomeParts(page, "session-outside");
  const line = page.getByRole("region", { name: "Main session" });
  await expect(line.getByTestId("session-outside"), VISUAL).toBeVisible();
  // Roubo cannot open the terminal of a host outside it, and starts no second host.
  await expect(line.getByRole("button"), VISUAL).toHaveCount(0);
  await expectRail(page, "session-outside");
});

test("DCB-TC-157 dcb_tc_157 the built nothing screen has the placement map and the parts of its prototype screen", async ({
  page,
}) => {
  await openScreen(page, "nothing");
  await expectHomePlacement(page, "nothing");
  await expectHomeParts(page, "nothing");
  await expect(items(page), VISUAL).toHaveCount(0);
  await expect(page.getByTestId("needs-you-nothing"), VISUAL).toHaveText("Nothing needs you");
  // The strip says what the delivery does meanwhile.
  await expect(page.getByTestId("needs-you-nothing-note"), VISUAL).toHaveText(
    "2 agents work, 2 layers wait for checks",
  );
  // A layer with a pull request shows its number and the state of its checks.
  const published = page.locator('[data-testid="stack-layer"][data-unit="WU-002"]');
  await expect(published.getByTestId("layer-checks"), VISUAL).toHaveText("#412checks pending");
});

test("DCB-TC-158 dcb_tc_158 the built paused screen has the placement map and the parts of its prototype screen", async ({
  page,
}) => {
  await openScreen(page, "paused");
  await expectHomePlacement(page, "paused");
  await expectHomeParts(page, "paused");
  await expect(page.getByTestId("v3-header-phase"), VISUAL).toHaveText("paused");
  const line = page.getByRole("region", { name: "Main session" });
  await expect(line.getByTestId("session-state"), VISUAL).toHaveText("Paused");
  const paused = items(page).first();
  await expect(paused, VISUAL).toHaveAttribute("data-kind", "paused");
  await expect(title(paused), VISUAL).toHaveText("The delivery is paused");
  await expect(paused, VISUAL).toContainText("No new work starts until you resume it.");
  await expect(paused.getByRole("button"), VISUAL).toHaveText(["Resume"]);
  await expectRail(page, "paused");
});

test("DCB-TC-159 dcb_tc_159 the built wound-down screen has the placement map and the parts of its prototype screen", async ({
  page,
}) => {
  await openScreen(page, "wound-down");
  await expectHomePlacement(page, "wound-down");
  await expectHomeParts(page, "wound-down");
  await expect(page.getByTestId("v3-header-phase"), VISUAL).toHaveText("wound down");
  const line = page.getByRole("region", { name: "Main session" });
  await expect(line.getByTestId("session-state"), VISUAL).toHaveText("Ended after the wind-down");
  await expect(line.getByTestId("session-seen"), VISUAL).toHaveText(/^ended at \d\d:\d\d UTC$/);
  const wound = items(page).first();
  await expect(wound, VISUAL).toHaveAttribute("data-kind", "wound_down");
  await expect(title(wound), VISUAL).toHaveText("The delivery is wound down");
  await expect(wound, VISUAL).toContainText(
    "A resume writes the control and starts the host session again.",
  );
  await expect(wound.getByRole("button"), VISUAL).toHaveText([
    "Change model",
    "Resume and start the host",
  ]);
  // A wound-down delivery takes no answer and no message, and shows the
  // run time only (DCB-FR-062).
  await expectRail(page, "wound-down", {
    answers: false,
    note: "The delivery is wound down. It takes no message.",
  });
  const runTime = region(page, "rail").getByTestId("v3-run-time");
  await expect(runTime, VISUAL).toContainText("run time");
  await expect(runTime, VISUAL).not.toContainText("Expected finish");
});

test("DCB-TC-163 dcb_tc_163 the built no-delivery screen has the placement map and the parts of its prototype screen", async ({
  page,
}) => {
  await openScreen(page, "no-delivery", "empty");
  await expectEmptyPlacement(page, "no-delivery");
  const empty = region(page, "empty");
  const heading = empty.getByRole("heading", { level: 2 });
  await expect(heading, VISUAL).toHaveText("No delivery on this bench");
  // Accepted difference (the operator, 2026-12-16): below the heading, the
  // prototype has a prompt of one line and the primary button "Set up Spec
  // Bench". The fixture bench is already a Spec Bench, so the build shows the
  // start-up card of today there (DCB-FR-004), and no button.
  const card = empty.getByRole("status", { name: "Delivery start-up" });
  await expect(empty.locator(":scope > *"), `${VISUAL}: the parts of no-delivery`).toHaveCount(2);
  await expectInOrder("no-delivery", [heading, card]);
  await expect(card.getByTestId("delivery-startup-phase"), VISUAL).toHaveText(
    "Waiting for the delivery",
  );
  await expect(card.getByRole("listitem"), VISUAL).toHaveText([
    /^Workspace ready/,
    /^Waiting for the running delivery to write its record/,
  ]);
  await expect(empty.getByRole("button"), VISUAL).toHaveCount(0);
});

test("DCB-TC-164 dcb_tc_164 the built version screen has the placement map and the parts of its prototype screen", async ({
  page,
}) => {
  await openScreen(page, "version", "empty");
  await expectEmptyPlacement(page, "version");
  const empty = region(page, "empty");
  await expect(empty.getByRole("heading", { level: 2 }), VISUAL).toHaveCount(1);
  // The heading, the two paragraphs and the path line of the prototype.
  // Accepted difference (the operator, 2026-12-16): the data of the fixture is
  // not the data of the prototype, which has version 4.1.0 and the spec
  // delivery-core-bench.
  const parts = empty.locator(":scope > *");
  await expect(parts, `${VISUAL}: the parts of version`).toHaveText([
    "This record has contract version 4.0.0",
    "This version of Roubo reads the major versions 1 and 3. It shows no data of this delivery and sends no control to it.",
    "Update Roubo to read it. The delivery itself continues in its session.",
    ".specifications/demo-spec/delivery-observation.json",
  ]);
  await expectInOrder("version", await parts.all());
  // The second part of the same accepted difference: the text of the build is
  // up to 672 px wide, and the text of the prototype up to 560 px, so the first
  // paragraph wraps at another place.
  expect((await boxOf(empty)).width, `${VISUAL}: the width of version`).toBe(672);
  // The screen offers no control, as in the prototype.
  await expect(empty.getByRole("button"), VISUAL).toHaveCount(0);
  await expect(empty.getByRole("link"), VISUAL).toHaveCount(0);
});
