import { expect, test, type Page } from "@playwright/test";
import type { DeliveryV3Decision, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { resetWithScenario } from "./_support/scenario.js";
import {
  ScriptedKernel,
  createScriptedBench,
  screenFixturePath,
  waitSince,
  type ScriptedStack,
  stackOfTwo,
} from "./_support/scripted-kernel.js";
import { v3Layer } from "../../shared/test/delivery-v3.js";
import { openDeliveryTab } from "./_support/delivery-page.js";

// The strip of what needs the operator and the decision cards of the v3
// Delivery tab, in the BUILT app (DCB-WU-010).
//
// DCB-TC-013 is the authoritative `e2e_flow` journey of the strip: a scripted
// kernel writes the record of a running delivery with one layer that can
// merge and one open decision into a real Spec Bench. The operator reads the
// decision in the strip and answers it there; the kernel reads the
// answer through the control read of the bench, applies it and writes the
// record. Then the layer merges on the forge, and the strip says that nothing
// needs the operator. Each step runs in a labelled `test.step`, so a failure
// names the step that diverged and the owning slice.
//
// The `decisions` screen opens from its fixture file at 1440 by 900 pixels.

const SCENARIO = "default";
const NOW = "2026-12-15T09:00:00.000Z";
const STRIP = "DCB-WU-004 strip";
const CARD = "DCB-WU-010 decision card";
const RAIL = "DCB-WU-010 rail";
const STORE = "DCB-WU-009 control store";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ request }) => {
  await resetWithScenario(request, SCENARIO, NOW);
});

async function regionOrder(page: Page): Promise<Array<string | null>> {
  return page.evaluate(() =>
    [...document.querySelectorAll("[data-region]")].map((element) =>
      element.getAttribute("data-region"),
    ),
  );
}

const DECISION: DeliveryV3Decision = {
  id: "D-1",
  kind: "choice",
  unit: "WU-002",
  case: null,
  question: "Which name does the record use for its unit?",
  options: ["unit", "unit_id", "subject"],
  default: "unit",
  evidence: "The other records name it unit.",
  significant: true,
  status: "raised",
  answer: null,
  rationale: "One name in each record.",
  affected_units: ["WU-002", "WU-003"],
  by: null,
  note: null,
  raised_at: new Date(Date.now() - 5 * 60_000).toISOString(),
  resolved_at: null,
};

const READY = v3Layer("WU-001", "ready", {
  checks: "passed",
  pr: { number: 501, url: "https://github.com/demo/demo/pull/501" },
  wait: waitSince("operator_merge", 4),
  owed: { kind: "merge", by: "operator", round: 0, limit: 3 },
});

function record(
  kernel: ScriptedKernel,
  wu001: ScriptedStack["layers"][number],
  patch: Partial<DeliveryV3Record>,
): DeliveryV3Record {
  return kernel.recordOf(stackOfTwo(wu001, "WU-002"), { thread: [], ...patch });
}

test("DCB-TC-013 dcb_tc_013 find what needs the operator and act on it from the strip", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const bench = await createScriptedBench(request, "dcb-tc-013-strip");
  const kernel = new ScriptedKernel(bench, request);
  kernel.write(
    record(kernel, READY, {
      decisions: [DECISION],
      controls: { handled_seq: 0, refused: [] },
    }),
  );

  await test.step("1. open the Delivery tab: header, main session, strip and board in order; the rail has the decisions that were taken and the cost and time; the strip has the layer first and the decision second", async () => {
    await openDeliveryTab(page, bench);
    const order = (await regionOrder(page)).filter((region) =>
      ["header", "main-session", "needs-you", "stack-board"].includes(region ?? ""),
    );
    expect(order, STRIP).toEqual(["header", "main-session", "needs-you", "stack-board"]);
    const rail = page.locator('[data-region="rail"]');
    await expect(rail.getByTestId("v3-rail-decisions"), RAIL).toContainText("Decided for you 0");
    await expect(rail.getByTestId("v3-cost-time"), RAIL).toBeVisible();
    const items = page.getByTestId("needs-you-item");
    await expect(items, STRIP).toHaveCount(2);
    await expect(items.nth(0), STRIP).toHaveAttribute("data-kind", "merge");
    await expect(items.nth(1), STRIP).toHaveAttribute("data-kind", "decision");
  });

  await test.step("2. read the decision item: it shows the decision in full with its options", async () => {
    const card = page.getByTestId("needs-you-item").nth(1).getByRole("article");
    await expect(card, CARD).toBeVisible();
    await expect(card.getByRole("heading"), CARD).toHaveText(DECISION.question);
    await expect(card.getByTestId("decision-evidence"), CARD).toContainText(
      "The other records name it unit.",
    );
    await expect(card.getByTestId("decision-rationale"), CARD).toContainText(
      "One name in each record.",
    );
    await expect(card.getByTestId("decision-affected"), CARD).toContainText(
      "affects WU-002 and WU-003",
    );
  });

  await test.step("3. answer the decision and let the scripted kernel apply it: the strip has no decision item", async () => {
    const card = page.locator('[data-testid="decision-card"][data-decision="D-1"]');
    const sent = page.waitForResponse(
      (res) => res.request().method() === "POST" && res.url().endsWith("/delivery/v3/controls"),
    );
    await card.getByRole("button", { name: "unit_id" }).click();
    expect((await sent).status(), `${STORE}: the answer is written`).toBe(201);
    const read = await kernel.readControls(0);
    expect(read.controls, `${STORE}: one control`).toHaveLength(1);
    expect(read.controls[0], CARD).toMatchObject({
      kind: "decision.answer",
      target: "D-1",
      data: { option: "unit_id" },
    });
    // The decision leaves the strip at once, and the strip says that the
    // answer waits for the kernel.
    const strip = page.getByRole("region", { name: "Needs you" });
    await expect(strip.getByText("1 answer is sent."), STRIP).toBeVisible();
    await expect(page.getByTestId("needs-you-item"), STRIP).toHaveCount(1);
    kernel.write(
      record(kernel, READY, {
        decisions: [
          {
            ...DECISION,
            status: "answered",
            answer: "unit_id",
            by: "operator",
            resolved_at: new Date().toISOString(),
          },
        ],
        controls: { handled_seq: 1, refused: [] },
      }),
    );
    await expect(strip.getByText("1 answer is sent."), STRIP).toHaveCount(0, { timeout: 15_000 });
    const items = page.getByTestId("needs-you-item");
    await expect(items, STRIP).toHaveCount(1);
    await expect(items.nth(0), STRIP).toHaveAttribute("data-kind", "merge");
  });

  await test.step("4. merge the layer on the forge and let the scripted kernel write the record: nothing needs the operator", async () => {
    kernel.write(
      record(kernel, v3Layer("WU-001", "merged"), {
        decisions: [
          {
            ...DECISION,
            status: "answered",
            answer: "unit_id",
            by: "operator",
            resolved_at: new Date().toISOString(),
          },
        ],
        controls: { handled_seq: 1, refused: [] },
      }),
    );
    await expect(page.getByTestId("needs-you-nothing"), STRIP).toHaveText("Nothing needs you", {
      timeout: 15_000,
    });
    await expect(page.getByTestId("needs-you-item"), STRIP).toHaveCount(0);
  });
});

// The strip of a laptop screen shows a decision with three options in full, so an
// answer needs no scroll (#2196).
test.describe("DCB-TC-193: a decision of the strip at 1280 by 720", () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test("the question and each of its three options are in view with no scroll", async ({
    page,
  }) => {
    await page.goto(screenFixturePath("decision-queue"));
    const card = page.getByRole("region", { name: "Needs you" }).getByRole("article");
    await expect(card.getByRole("heading")).toBeInViewport({ ratio: 1, timeout: 20_000 });
    await expect(card.getByTestId("decision-question")).toBeInViewport({ ratio: 1 });
    const options = card.getByRole("list", { name: "Options" }).getByRole("listitem");
    await expect(options).toHaveCount(3);
    for (const option of await options.all()) await expect(option).toBeInViewport({ ratio: 1 });
    await expect(options.first()).toContainText("Recommended");
  });
});

test("the decisions screen scrolls in its own region, and opens on the fix rounds", async ({
  page,
}) => {
  const res = await page.goto(screenFixturePath("decisions"));
  expect(res?.status()).toBe(200);
  const decisions = page.locator('[data-region="decisions"]');
  await expect(decisions).toBeVisible({ timeout: 20_000 });
  // The region scrolls, and the tab panel does not.
  const panelScrolls = await page.evaluate(() => {
    const panel = document.querySelector('[role="tabpanel"]');
    return panel === null ? false : panel.scrollHeight > panel.clientHeight;
  });
  expect(panelScrolls, "the tab panel has no scrollbar of its own").toBe(false);
  // The screen opens on the fix_rounds decision of WU-005 (DCB-TC-136).
  const fix = page.locator('[data-testid="decision-card"][data-decision="D-2"]');
  await expect(fix).toHaveAttribute("data-kind", "fix_rounds");
  await expect(fix.getByTestId("decision-affected")).toHaveText(/affects WU-005 and WU-008/);
  await expect(fix.getByRole("button", { name: "Skip WU-005 and WU-008" })).toBeVisible();
});
