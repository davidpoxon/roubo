import { expect, test, type Page } from "@playwright/test";
import type { DeliveryV3Decision, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { loadAppShell, resetWithScenario } from "./_support/scenario.js";
import {
  ScriptedKernel,
  createScriptedBench,
  screenFixturePath,
  scriptedLayer,
  waitSince,
  type ScriptedBench,
  type ScriptedStack,
} from "./_support/scripted-kernel.js";

// The strip of what needs the operator and the decision cards of the v3
// Delivery tab, in the BUILT app (DCB-WU-010).
//
// DCB-TC-013 is the authoritative `e2e_flow` journey of the strip: a scripted
// kernel writes the record of a running delivery with one layer that can
// merge and one open decision into a real Spec Bench. The operator opens the
// card of the decision from the strip and answers it; the kernel reads the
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

async function openDeliveryTab(page: Page, bench: ScriptedBench): Promise<void> {
  await loadAppShell(page);
  const res = await page.goto(`/projects/${bench.projectId}/benches/${bench.benchId}`);
  expect(res?.status()).toBe(200);
  await page.getByRole("tab", { name: "Delivery" }).click();
  await expect(page.getByTestId("v3-delivery-tab")).toBeVisible({ timeout: 20_000 });
}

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

function stacksWith(wu001: ScriptedStack["layers"][number]): ScriptedStack[] {
  return [
    {
      id: "s1",
      layers: [wu001, scriptedLayer("WU-002", "open", { base: "WU-001" })],
    },
  ];
}

const READY = scriptedLayer("WU-001", "ready", {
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
  return kernel.recordOf(stacksWith(wu001), { thread: [], ...patch });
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

  await test.step("1. open the Delivery tab: header, main session, strip and board in order; the rail has the decisions, the talk and the cost and time; the strip has the layer first and the decision second", async () => {
    await openDeliveryTab(page, bench);
    const order = (await regionOrder(page)).filter((region) =>
      ["header", "main-session", "needs-you", "stack-board"].includes(region ?? ""),
    );
    expect(order, STRIP).toEqual(["header", "main-session", "needs-you", "stack-board"]);
    const rail = page.locator('[data-region="rail"]');
    await expect(rail.getByTestId("v3-rail-decisions"), RAIL).toContainText("Decisions 1");
    await expect(rail.getByTestId("v3-talk"), RAIL).toBeVisible();
    await expect(rail.getByTestId("v3-cost-time"), RAIL).toBeVisible();
    const items = page.getByTestId("needs-you-item");
    await expect(items, STRIP).toHaveCount(2);
    await expect(items.nth(0), STRIP).toHaveAttribute("data-kind", "merge");
    await expect(items.nth(1), STRIP).toHaveAttribute("data-kind", "decision");
  });

  await test.step("2. start the action of the decision item: the decision card opens", async () => {
    await page.getByTestId("needs-you-item").nth(1).getByTestId("needs-you-open-decision").click();
    const card = page.locator('[data-testid="decision-card"][data-decision="D-1"]');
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
    await expect(card.getByTestId("decision-control"), CARD).toHaveAttribute(
      "data-control-status",
      "sent",
    );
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
    await expect(card.getByTestId("decision-control"), CARD).toHaveAttribute(
      "data-control-status",
      "applied",
      { timeout: 15_000 },
    );
    await expect(card.getByTestId("decision-answer"), CARD).toContainText("unit_id · by you");
    await page.getByRole("button", { name: "Back to the board" }).click();
    const items = page.getByTestId("needs-you-item");
    await expect(items, STRIP).toHaveCount(1);
    await expect(items.nth(0), STRIP).toHaveAttribute("data-kind", "merge");
  });

  await test.step("4. merge the layer on the forge and let the scripted kernel write the record: nothing needs the operator", async () => {
    kernel.write(
      record(kernel, scriptedLayer("WU-001", "merged"), {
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

test("the decisions screen shows the sidebar, the header, the main session and the decisions in column 1", async ({
  page,
}) => {
  const res = await page.goto(screenFixturePath("decisions"));
  expect(res?.status()).toBe(200);
  const decisions = page.locator('[data-region="decisions"]');
  await expect(decisions).toBeVisible({ timeout: 20_000 });
  const order = await regionOrder(page);
  expect(order.slice(0, 4)).toEqual(["sidebar", "header", "main-session", "decisions"]);
  // The talk stands beside the panel of the decisions, in column 2 of the region.
  const talk = await page.getByTestId("v3-talk").boundingBox();
  const cards = await page.getByTestId("v3-decisions").boundingBox();
  if (talk === null || cards === null) throw new Error("no box");
  expect(talk.x).toBeGreaterThanOrEqual(cards.x + cards.width);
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
