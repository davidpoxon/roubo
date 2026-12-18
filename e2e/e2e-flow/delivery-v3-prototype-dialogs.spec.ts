import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { resetWithScenario } from "./_support/scenario.js";
import { screenFixturePath } from "./_support/scripted-kernel.js";

// The check of each built dialog of the Delivery tab, and of the summary of a
// delivery at its end, against its prototype screen, in the BUILT app:
// DCB-TC-139 (the delivery that a changed ledger holds), DCB-TC-140 (the
// changed ledger), DCB-TC-141 (the changed ledger with an error), DCB-TC-152
// (the relaunch with a live session), DCB-TC-153 (the relaunch with another
// model), DCB-TC-160 (the final approval), DCB-TC-161 (the complete delivery)
// and DCB-TC-162 (the set-up with the kernel field). Each test opens the
// screen from its fixture file at 1440 by 900, as the recipe of the screen
// says, and compares the placement of its regions and the parts inside them
// with the prototype screen.
//
// The server of the harness runs with ROUBO_E2E=1, so the path
// /projects/demo/benches/fixture?delivery-state=<screen> shows the screen.

const VISUAL = "the check against the prototype screen";
const SCENARIO = "default";
const NOW = "2026-12-15T09:00:00.000Z";
// The agent plugin of the harness. A fixture file cannot hold an agent
// plugin, so the two screens that show a model and an effort take them from
// this one: the test installs its consent first.
const AGENT_PLUGIN_ID = "claude-code";

const HOME = ["sidebar", "header", "main-session", "needs-you", "stack-board", "rail"];

// The dialog of a changed ledger shows when the bench saw the change, in the
// zone of the reader. The zone is set here, so each case reads the same time.
test.use({ viewport: { width: 1440, height: 900 }, timezoneId: "UTC" });

// Each test starts from the same state: no agent plugin has a consent.
test.beforeEach(async ({ request }) => {
  await resetWithScenario(request, SCENARIO, NOW);
});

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

async function open(page: Page, screen: string, shows: Locator): Promise<void> {
  const res = await page.goto(screenFixturePath(screen));
  expect(res?.status(), `${VISUAL}: the path of ${screen} loads`).toBe(200);
  await expect(shows, `${VISUAL}: ${screen} shows`).toBeVisible({ timeout: 20_000 });
}

async function regionsOf(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll("[data-region]")].map(
      (element) => element.getAttribute("data-region") ?? "",
    ),
  );
}

async function consentAgentPlugin(request: APIRequestContext): Promise<void> {
  const consent = await request.post(`/api/plugins/${AGENT_PLUGIN_ID}/consent`, {
    data: { acknowledgedCategories: [] },
  });
  expect(consent.status(), "consent the agent plugin of the harness").toBe(200);
}

/**
 * The model and the effort of `params` stand side by side: the two selects in
 * one row, the effort right of the model. One read of both boxes, so the
 * motion of a dialog that opens moves neither against the other.
 */
async function expectSideBySide(params: Locator): Promise<void> {
  const selects = params.getByRole("button");
  await expect(selects, VISUAL).toHaveCount(2);
  await expect(params.getByRole("button", { name: "Model" }), VISUAL).toBeVisible();
  await expect(params.getByRole("button", { name: "Effort" }), VISUAL).toBeVisible();
  const [model, effort] = await selects.evaluateAll((elements) =>
    elements.map((element) => {
      const box = element.getBoundingClientRect();
      return { name: element.getAttribute("aria-label"), x: box.x, y: box.y, width: box.width };
    }),
  );
  if (model === undefined || effort === undefined) throw new Error("no select");
  expect([model.name, effort.name], `${VISUAL}: the model, then the effort`).toEqual([
    "Model",
    "Effort",
  ]);
  expect(effort.x, `${VISUAL}: the effort is beside the model`).toBeGreaterThanOrEqual(
    model.x + model.width,
  );
  expect(Math.abs(effort.y - model.y), `${VISUAL}: one row`).toBeLessThanOrEqual(0.5);
}

/** The rail is the second column: right of `main`, and it starts level with it. */
async function expectRailBeside(page: Page, screen: string, main: string): Promise<void> {
  const left = await boxOf(region(page, main));
  const rail = await boxOf(region(page, "rail"));
  expect(rail.x, `${VISUAL}: the rail of ${screen} is column 2`).toBeGreaterThanOrEqual(
    left.x + left.width,
  );
  expect(Math.abs(rail.y - left.y), `${VISUAL}: the columns of ${screen}`).toBeLessThanOrEqual(0.5);
}

/** The dialog stands over the board: its box is inside the window, over column 1. */
async function expectOverBoard(page: Page, screen: string, dialog: Locator): Promise<void> {
  const box = await boxOf(dialog);
  const board = await boxOf(region(page, "stack-board"));
  expect(box.x, `${VISUAL}: the dialog of ${screen}`).toBeGreaterThan(board.x);
  expect(box.x + box.width, `${VISUAL}: the dialog of ${screen}`).toBeLessThanOrEqual(1440);
  expect(box.y + box.height, `${VISUAL}: the dialog of ${screen}`).toBeLessThanOrEqual(900);
}

// ── DCB-TC-139: the delivery that a changed ledger holds ──

test("DCB-TC-139 dcb_tc_139 the built ledger-home screen has the placement map and the parts of its prototype screen", async ({
  page,
}) => {
  await open(page, "ledger-home", region(page, "rail"));
  expect(await regionsOf(page), VISUAL).toEqual(HOME);
  await expectRailBeside(page, "ledger-home", "stack-board");

  // The first item of the strip is the changed ledger, with one button.
  const item = page.getByTestId("needs-you-item").first();
  await expect(item, VISUAL).toHaveAttribute("data-kind", "ledger");
  await expect(item, VISUAL).toContainText("The ledger changed outside the kernel");
  await expect(item, VISUAL).toContainText(
    "Nothing starts or moves until you accept the change or restore the file.",
  );
  await expect(item.getByRole("button"), VISUAL).toHaveText(["Review the change"]);

  // The line of the main session and each unit of the board name the wait.
  const line = region(page, "main-session");
  await expect(line, VISUAL).toContainText("Waits for you to accept the ledger");
  await expect(page.getByTestId("layer-wait").first(), VISUAL).toContainText(
    "waits for you to accept a change of the ledger",
  );
  // A layer that can merge keeps its button, and says when the kernel moves
  // the layers above.
  const board = region(page, "stack-board");
  await expect(board.getByRole("link", { name: /Merge on GitHub/ }), VISUAL).toHaveCount(1);
  await expect(board, VISUAL).toContainText(
    "You can merge now. The kernel moves the layers above when you accept the ledger.",
  );
  await expect(page.getByTestId("v3-header-repairs"), VISUAL).toHaveText("2 repairs accepted");
});

// ── DCB-TC-140: the changed ledger ──

test("DCB-TC-140 dcb_tc_140 the built ledger-changed screen has the placement map and the parts of its prototype screen", async ({
  page,
}) => {
  const dialog = page.getByRole("dialog", { name: "The ledger changed outside the kernel" });
  await open(page, "ledger-changed", dialog);
  // The dialog stands over the delivery that the ledger holds.
  expect(await regionsOf(page), VISUAL).toEqual([...HOME, "dialog"]);
  await expectOverBoard(page, "ledger-changed", dialog);

  await expect(dialog.getByTestId("ledger-seen"), VISUAL).toHaveText(
    "digest b81d07c, seen at 09:37",
  );
  await expect(dialog.locator("thead th"), VISUAL).toHaveText(["Field", "Before", "After"], {
    useInnerText: true,
  });
  await expect(dialog.getByTestId("ledger-change-row"), VISUAL).toHaveCount(3);
  await expect(dialog.getByTestId("ledger-change-row").first(), VISUAL).toContainText(
    "units.WU-007.status",
  );
  await expect(dialog.getByTestId("ledger-note"), VISUAL).toHaveText([
    "The kernel checked the changed ledger against its schema and the transition table. The accept records a repair with the source bench, and the delivery continues from the changed state.",
    "To refuse the change, restore the file. The delivery then continues from the state that the kernel wrote.",
  ]);
  await expect(dialog.getByTestId("ledger-error"), VISUAL).toHaveCount(0);

  // Two buttons, the accept last and primary, with the digest in its name.
  const accept = dialog.getByTestId("ledger-accept");
  await expect(accept, VISUAL).toHaveText("Accept ledger b81d07c");
  await expect(accept, VISUAL).toHaveAttribute("data-variant", "primary");
  const later = dialog.getByRole("button", { name: "Not now" });
  await expect(later, VISUAL).toBeVisible();
  expect((await boxOf(accept)).x, `${VISUAL}: the accept is the last button`).toBeGreaterThan(
    (await boxOf(later)).x,
  );
});

// ── DCB-TC-141: the changed ledger with an error ──

test("DCB-TC-141 dcb_tc_141 the built ledger-error screen has the placement map and the parts of its prototype screen", async ({
  page,
}) => {
  const dialog = page.getByRole("dialog", { name: "The changed ledger has an error" });
  await open(page, "ledger-error", dialog);
  expect(await regionsOf(page), VISUAL).toEqual([...HOME, "dialog"]);
  await expectOverBoard(page, "ledger-error", dialog);

  await expect(dialog.getByTestId("ledger-seen"), VISUAL).toHaveText(
    "digest e4a92f1, seen at 09:37",
  );
  const error = dialog.getByTestId("ledger-error");
  await expect(error, VISUAL).toContainText("The kernel cannot accept this ledger");
  await expect(error, VISUAL).toContainText(
    'units.WU-007.status cannot go from "published" to "planned": the ledger model has no such transition.',
  );
  await expect(dialog.getByTestId("ledger-note"), VISUAL).toHaveText([
    "There is nothing to accept. Nothing starts or moves until the file is corrected or restored.",
  ]);
  // The error stands above the change that has it.
  const row = dialog.getByTestId("ledger-change-row");
  await expect(row, VISUAL).toHaveCount(1);
  expect((await boxOf(row)).y, `${VISUAL}: the error is above the change`).toBeGreaterThan(
    (await boxOf(error)).y,
  );
  // One button, and no accept.
  await expect(dialog.getByTestId("ledger-accept"), VISUAL).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: /accept/i }), VISUAL).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Close" }), VISUAL).toHaveAttribute(
    "data-variant",
    "primary",
  );
});

// ── DCB-TC-152: the relaunch with a live session ──

test("DCB-TC-152 dcb_tc_152 the built relaunch screen has the placement map and the parts of its prototype screen", async ({
  page,
}) => {
  const dialog = page.getByRole("dialog", { name: "A session of this delivery is still open" });
  await open(page, "relaunch", dialog);
  // The dialog stands over the board of the stopped host.
  expect(await regionsOf(page), VISUAL).toEqual([...HOME, "dialog"]);
  await expectOverBoard(page, "relaunch", dialog);
  await expect(region(page, "main-session"), VISUAL).toHaveAttribute("data-host", "stopped");
  await expect(page.getByTestId("v3-header-phase"), VISUAL).toHaveText("host stopped");

  await expect(dialog, VISUAL).toContainText("It shows no sign of life for 4 minutes.");
  await expect(dialog, VISUAL).toContainText(
    "Open its terminal first. It can wait for a permission or show an error. A second host session is not possible on this bench.",
  );
  await expect(dialog, VISUAL).toContainText(
    "To start again, end that session in the terminal. The delivery then continues from its record.",
  );
  await expect(dialog.getByRole("button"), VISUAL).toHaveText(["Close", "Open the terminal"]);
});

// ── DCB-TC-153: the relaunch with another model ──

test("DCB-TC-153 dcb_tc_153 the built relaunch-model screen has the placement map and the parts of its prototype screen", async ({
  page,
  request,
}) => {
  await consentAgentPlugin(request);
  const dialog = page.getByRole("dialog", { name: "Start the host again" });
  await open(page, "relaunch-model", dialog);
  expect(await regionsOf(page), VISUAL).toEqual([...HOME, "dialog"]);
  await expectOverBoard(page, "relaunch-model", dialog);
  await expect(region(page, "main-session"), VISUAL).toHaveAttribute("data-host", "stopped");

  await expect(dialog, VISUAL).toContainText("The delivery continues from its record.");
  await expect(dialog.getByTestId("relaunch-agent"), VISUAL).toContainText("Delivery agent:");
  // The model and the effort that the agent plugin declares, side by side.
  await expectSideBySide(dialog.getByTestId("relaunch-agent-params"));
  await expect(dialog, VISUAL).toContainText(
    "For the main session only. This bench keeps the choice for the next relaunch. The delivery agent and the kernel stay the same.",
  );
  // The dialog changes no kernel.
  await expect(dialog.getByRole("button", { name: /kernel/i }), VISUAL).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Cancel" }), VISUAL).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Start the host" }), VISUAL).toBeVisible();
});

// ── DCB-TC-160: the final approval ──

async function expectSummary(page: Page): Promise<void> {
  const summary = region(page, "summary");
  await expect(summary.locator("h3"), VISUAL).toHaveText("What the delivery made");
  await expect(page.getByTestId("v3-summary-count"), VISUAL).toHaveText(
    "6 units, 1 gate, 2 stacks",
  );
  // One row for each fact, a label and its value.
  const facts = page.getByTestId("v3-summary-fact");
  await expect(facts, VISUAL).toHaveText([
    "Merged6 of 6 units",
    "Gate WU-0074 of 4 cases met",
    "Decisions1 by you",
    "Spec changesnone",
  ]);
  // The panel is as high as its rows: it does not fill the column.
  expect((await boxOf(summary)).height, `${VISUAL}: the summary is a short panel`).toBeLessThan(
    260,
  );
}

test("DCB-TC-160 dcb_tc_160 the built approval screen has the placement map and the parts of its prototype screen", async ({
  page,
}) => {
  await open(page, "approval", region(page, "summary"));
  expect(await regionsOf(page), VISUAL).toEqual([
    "sidebar",
    "header",
    "main-session",
    "needs-you",
    "summary",
    "rail",
  ]);
  await expectRailBeside(page, "approval", "summary");

  await expect(region(page, "main-session"), VISUAL).toContainText("Waits for your final approval");
  // The strip has the approval as its one item, with one button.
  const item = page.getByTestId("needs-you-item");
  await expect(item, VISUAL).toHaveCount(1);
  await expect(item, VISUAL).toContainText("The delivery waits for your final approval");
  await expect(item, VISUAL).toContainText(
    "Each unit is merged and each gate is met. The approval ends the delivery.",
  );
  await expect(item.getByRole("button"), VISUAL).toHaveText(["Give the final approval"]);

  await expectSummary(page);

  // The rail has the talk, because the operator can ask before the approval,
  // then the cost and the time. It has no panel of decisions.
  const rail = region(page, "rail");
  await expect(rail.locator("section h3"), VISUAL).toHaveText([/^Talk/, "Cost and time"], {
    ignoreCase: true,
  });
  await expect(rail.getByTestId("v3-rail-decisions"), VISUAL).toHaveCount(0);
  await expect(page.getByTestId("v3-cost-spent"), VISUAL).toHaveText("USD 18.60");
});

// ── DCB-TC-161: the complete delivery ──

test("DCB-TC-161 dcb_tc_161 the built complete screen has the placement map and the parts of its prototype screen", async ({
  page,
}) => {
  await open(page, "complete", region(page, "summary"));
  // No strip: a complete delivery waits for nothing.
  expect(await regionsOf(page), VISUAL).toEqual([
    "sidebar",
    "header",
    "main-session",
    "summary",
    "rail",
  ]);
  await expectRailBeside(page, "complete", "summary");

  await expect(page.getByTestId("v3-header-phase"), VISUAL).toHaveText("complete");
  // A complete delivery takes no more controls: no link to Steer, no talk.
  await expect(page.getByTestId("v3-open-steer"), VISUAL).toHaveCount(0);
  const line = region(page, "main-session");
  await expect(line, VISUAL).toContainText("The delivery is complete");
  await expect(line, VISUAL).toContainText("ended at 09:40 UTC");
  await expect(line.getByRole("button"), VISUAL).toHaveCount(0);

  await expectSummary(page);

  // The rail has the cost and the time only, with when the run finished.
  const rail = region(page, "rail");
  await expect(rail.locator("section"), VISUAL).toHaveCount(1);
  await expect(rail.getByRole("textbox"), VISUAL).toHaveCount(0);
  await expect(rail.getByRole("button", { name: "Send" }), VISUAL).toHaveCount(0);
  await expect(page.getByTestId("v3-run-time-finished"), VISUAL).toHaveText("09:40 UTC");
  await expect(page.getByTestId("v3-run-time-estimate"), VISUAL).toHaveText("30 min under");
});

// ── DCB-TC-162: the set-up with the kernel field ──

test("DCB-TC-162 dcb_tc_162 the built setup screen has the placement map and the parts of its prototype screen", async ({
  page,
  request,
}) => {
  await consentAgentPlugin(request);
  // Scoped by its name, as a select popover also carries role="dialog".
  const dialog = page.getByRole("dialog", { name: "Set up Spec Bench" });
  await open(page, "setup", dialog);
  // A bench with no delivery: the dialog, after the sidebar.
  expect(await regionsOf(page), VISUAL).toEqual(["sidebar", "dialog"]);

  // The specification of the fixture, with its units and its gates.
  const spec = dialog.getByRole("button", { name: /specification/i });
  await expect(spec, VISUAL).toContainText("demo-spec · 28 cases");
  await expect(dialog.getByTestId("specbench-setup-summary"), VISUAL).toHaveText(
    "6 units · 1 gate",
  );
  // The kernel field, at the current kernel, with what it changes.
  const kernel = dialog.getByRole("button", { name: /delivery kernel/i });
  await expect(kernel, VISUAL).toContainText("Current kernel · /product-dev:deliver-spec");
  await expect(dialog, VISUAL).toContainText(
    "The current kernel is the default. A record in the workspace decides for itself, so a relaunch never changes the kernel.",
  );
  // The model and the effort that the agent plugin declares, side by side.
  const params = dialog.getByTestId("specbench-setup-agent-params");
  await expectSideBySide(params);
  const model = params.getByRole("button", { name: "Model" });
  await expect(dialog.getByTestId("specbench-setup-agent-params-note"), VISUAL).toHaveText(
    "For the main session only. This bench keeps the choice for each relaunch.",
  );
  // The fields in the order of the prototype: the specification, the kernel,
  // the agent, then its model.
  const order = [spec, kernel, dialog.getByRole("button", { name: /delivery agent/i }), model];
  const tops: number[] = [];
  for (const field of order) tops.push((await boxOf(field)).y);
  expect(tops, `${VISUAL}: the order of the fields`).toEqual([...tops].sort((a, b) => a - b));
  // The specification is chosen and its plan is read, so the confirm is open.
  await expect(dialog.getByRole("button", { name: "Confirm" }), VISUAL).toBeEnabled();
});
