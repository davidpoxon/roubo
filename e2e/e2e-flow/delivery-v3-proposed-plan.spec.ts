import { expect, test, type Page } from "@playwright/test";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { expectNoWcagAaViolationsBothThemes, injectAxe } from "./_support/axe-contrast.js";
import { openDeliveryTab, stackLayer } from "./_support/delivery-page.js";
import { resetWithScenario } from "./_support/scenario.js";
import {
  ScriptedKernel,
  createScriptedBench,
  type ScriptedStack,
} from "./_support/scripted-kernel.js";
import { planHash, v3Layer, v3Proposal } from "../../shared/test/delivery-v3.js";

// The plan that a change of the spec proposes during a run, in the BUILT app
// (DCB-WU-039).
//
// DCB-TC-184 is the authoritative `e2e_flow` journey: a scripted kernel writes
// the record of a running delivery of contract 3.1.0 with a proposed plan. The
// operator reads the plan in its dialog, leaves it, opens it again and confirms
// it. The kernel reads one plan.confirm with the hash of that plan, and writes
// the record of the new plan. Each step runs in a labelled `test.step`, so a
// failure names the step that diverged and the slice that owns it: this one, or
// DCB-WU-035 for the record and the control of contract 3.1.0.
//
// Axe gives 0 violations on the dialog in both themes (DCB-TC-192). The keyboard
// of that case is in ProposedPlan.test.tsx, but for the focus after the
// confirmation: only a browser takes it from the button that is disabled then.

const SCENARIO = "default";
const NOW = "2026-12-15T09:00:00.000Z";
const PLAN = "DCB-WU-039 proposed plan";
const CONTRACT = "DCB-WU-035 record and control of contract 3.1.0";
const H1 = planHash("a");
const H2 = planHash("b");
const ITEM = "A new plan waits for you";
const OPEN = "Review the new plan";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ request }) => {
  await resetWithScenario(request, SCENARIO, NOW);
});

const STACKS: ScriptedStack[] = [
  {
    id: "s1",
    layers: [v3Layer("WU-001", "open"), v3Layer("WU-002", "open", { base: "WU-001" })],
  },
];

/** The record of the run with the confirmed plan `hash`, and ADJ-002 with `effect`. */
function runningRecord(
  kernel: ScriptedKernel,
  effect: string,
  { hash = H1, stacks = STACKS, handled = 0 } = {},
): DeliveryV3Record {
  const record = kernel.recordOf(stacks, {
    contract: "3.1.0",
    adjustments: [v3Proposal({ effect })],
    controls: { handled_seq: handled, refused: [] },
  });
  return { ...record, plan: { ...record.plan, hash, confirmed: true } };
}

const strip = (page: Page) => page.getByRole("region", { name: "Needs you" });
const planDialog = (page: Page) => page.getByRole("dialog", { name: ITEM });

test("DCB-TC-184 dcb_tc_184 confirm a plan that the spec proposes during a run", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const bench = await createScriptedBench(request, "dcb-tc-184-proposal");
  const kernel = new ScriptedKernel(bench, request);
  const dialog = planDialog(page);

  await test.step("1. the kernel writes ADJ-002: the strip has the item, and the board the confirmed plan", async () => {
    kernel.write(runningRecord(kernel, "proposed"));
    await openDeliveryTab(page, bench);
    await expect(strip(page).getByText(ITEM), PLAN).toBeVisible({ timeout: 20_000 });
    await expect(stackLayer(page, "WU-001"), CONTRACT).toBeVisible();
    await expect(stackLayer(page, "WU-002"), CONTRACT).toBeVisible();
    await expect(stackLayer(page, "WU-009"), CONTRACT).toHaveCount(0);
  });

  await test.step("2. open the item: the dialog has the text, the hash and what goes on meanwhile", async () => {
    await strip(page).getByRole("button", { name: OPEN }).click();
    await expect(dialog, PLAN).toContainText("The spec adds WU-009.");
    await expect(dialog, PLAN).toContainText(`plan ${H2}`);
    await expect(dialog, PLAN).toContainText(
      "The confirmed plan runs on, and the units of the change wait until you confirm the new plan.",
    );
  });

  await test.step("3. press Not now: the dialog closes, no control is written, and the item stays", async () => {
    await dialog.getByRole("button", { name: "Not now" }).click();
    await expect(dialog, PLAN).toHaveCount(0);
    expect((await kernel.readControls(0)).controls, PLAN).toEqual([]);
    await expect(strip(page).getByText(ITEM), PLAN).toBeVisible();
  });

  await test.step("4. open it again and confirm: the kernel reads one plan.confirm with H2", async () => {
    await strip(page).getByRole("button", { name: OPEN }).click();
    await dialog.getByRole("button", { name: "Confirm plan bbbbbbb" }).click();
    await expect(dialog.getByTestId("proposed-plan-state"), PLAN).toHaveAttribute(
      "data-control-status",
      "sent",
    );
    expect((await kernel.readControls(0)).controls, CONTRACT).toEqual([
      expect.objectContaining({
        contract: "3.1.0",
        kind: "plan.confirm",
        data: expect.objectContaining({ plan_hash: H2, overrides: [] }) as unknown,
      }),
    ]);
  });

  await test.step("5. the kernel writes the new plan: the item goes, and the board has its units", async () => {
    const stacks = [...STACKS, { id: "s2", layers: [v3Layer("WU-009", "open")] }];
    kernel.write(runningRecord(kernel, "confirmed", { hash: H2, stacks, handled: 1 }));
    await expect(stackLayer(page, "WU-009"), CONTRACT).toBeVisible({ timeout: 20_000 });
    await expect(dialog, PLAN).toHaveCount(0);
    await expect(strip(page).getByText(ITEM), PLAN).toHaveCount(0);
  });
});

test("DCB-TC-192 dcb_tc_192 the dialog of a proposed plan has no axe violation and keeps the focus after the confirmation", async ({
  page,
  request,
}) => {
  const bench = await createScriptedBench(request, "dcb-tc-192-proposal-axe");
  const kernel = new ScriptedKernel(bench, request);
  kernel.write(runningRecord(kernel, "proposed"));
  await openDeliveryTab(page, bench);
  const dialog = planDialog(page);
  const open = strip(page).getByRole("button", { name: OPEN });
  await open.click();
  await expect(dialog, PLAN).toBeVisible();
  await injectAxe(page);
  await expectNoWcagAaViolationsBothThemes(page, `${PLAN}: the dialog`);

  await dialog.getByRole("button", { name: /^Confirm plan/ }).press("Enter");
  await expect(dialog.getByTestId("proposed-plan-state"), PLAN).toHaveAttribute(
    "data-control-status",
    "sent",
  );
  await expect
    .poll(() => dialog.evaluate((element) => element.contains(document.activeElement)), {
      message: `${PLAN}: the focus is in the dialog`,
    })
    .toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog, PLAN).toHaveCount(0);
  await expect(open, `${PLAN}: the focus is back`).toBeFocused();
});
