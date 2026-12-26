import { expect, test, type Locator } from "@playwright/test";
import type { DeliveryV3Adjustment, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { resetWithScenario } from "./_support/scenario.js";
import { ScriptedKernel, createScriptedBench } from "./_support/scripted-kernel.js";
import { deliveryAdjustment, v3Decision, v3Layer } from "../../shared/test/delivery-v3.js";
import { openDeliveryTab, postedControl } from "./_support/delivery-page.js";
import { expectNoWcagAaViolationsBothThemes, injectAxe } from "./_support/axe-contrast.js";
import { focusIsVisible, tabTo } from "./_support/keyboard.js";

// The screen "Adjustments" of a delivery of contract 3.1.0, in the BUILT app
// (DCB-WU-037).
//
// DCB-TC-179 is the `e2e_flow` journey of a bug: a scripted kernel writes the
// record of a running delivery with a passed verify gate. The operator adds a
// bug to the gate, the kernel makes its fix unit and then asks whether the bug
// is fixed, and the operator answers Met. Each step runs in a labelled
// `test.step`, so a failure names the step that diverged and the owning slice.
//
// DCB-TC-174: the operator filters the list, promotes a notice and adds a bug
// with the keyboard only, and axe gives 0 violations of WCAG AA on the screen
// and on the form, in both themes.

const SCENARIO = "default";
const NOW = "2026-12-15T09:00:00.000Z";
const LIST = "DCB-WU-036 screen Adjustments";
const FORM = "DCB-WU-037 form Add a bug";
const PROMOTE = "DCB-WU-037 button Promote";
const CARD = "DCB-WU-010 decision card";
const STORE = "DCB-WU-009 control store";

test.use({ viewport: { width: 1440, height: 900 }, timezoneId: "UTC" });

const BUG = deliveryAdjustment({
  id: "ADJ-001",
  kind: "bug",
  effect: "fix_unit",
  author: "operator",
  gate: "G-001",
  ref: "#451",
  title: "The strip shows no count",
  text: "The count of the strip stays empty.",
  at: new Date().toISOString(),
});

const QUESTION = "Is the bug ADJ-001 fixed?";

const DECISION = v3Decision({
  id: "D-1",
  kind: "gate_case",
  unit: "G-001",
  question: QUESTION,
  options: ["Met", "Not met"],
  default: null,
  affected_units: ["G-001"],
  raised_at: new Date().toISOString(),
});

test.describe("DCB-TC-179 add a bug, follow its fix and say that it is fixed", () => {
  test.beforeEach(async ({ request }) => {
    await resetWithScenario(request, SCENARIO, NOW);
  });

  test("DCB-TC-179 dcb_tc_179 add a bug, follow its fix and say that it is fixed", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const bench = await createScriptedBench(request, "dcb-tc-179-bug");
    const kernel = new ScriptedKernel(bench, request);
    const stacks = [{ id: "s1", layers: [v3Layer("WU-001", "merged")] }];
    // Each record of the kernel: the running delivery with its passed gate,
    // and what the kernel wrote by then.
    const kernelWrites = (patch: Partial<DeliveryV3Record> = {}) => {
      kernel.writeStacks(stacks, {
        contract: "3.1.0",
        phase: "running",
        gates: [{ unit: "G-001", status: "passed", passed: 4, failed: 0, undecided: 0 }],
        ...patch,
      });
    };
    kernelWrites();
    const openAdjustments = () => page.getByRole("button", { name: /^Adjustments/ }).click();
    const back = () => page.getByRole("button", { name: "Back to the board" }).click();
    const line = page.locator('[data-testid="v3-adjustment"][data-adjustment="ADJ-001"]');
    const stateFilter = page.getByRole("radiogroup", { name: "State" });
    const bugWith = (effect: DeliveryV3Adjustment["effect"], handled: number) => ({
      adjustments: [{ ...BUG, effect }],
      controls: { handled_seq: handled, refused: [] },
    });

    await test.step("1. add a bug to G-001 with the issue #451: the kernel reads one fix.add", async () => {
      await openDeliveryTab(page, bench);
      await openAdjustments();
      await page.getByRole("button", { name: "Add a bug" }).click();
      const form = page.getByRole("dialog", { name: "Add a bug" });
      await expect(form.getByRole("button", { name: /Verify gate/ }), FORM).toContainText("G-001");
      await form.getByRole("textbox", { name: "Issue" }).fill("#451");
      await form.getByRole("textbox", { name: "Title" }).fill(String(BUG.title));
      await form.getByRole("textbox", { name: "Text" }).fill(String(BUG.text));
      const sent = postedControl(page);
      await form.getByRole("button", { name: "Send the bug" }).click();
      expect((await sent).status(), `${STORE}: the bug is written`).toBe(201);
      expect((await kernel.readControls(0)).controls, FORM).toEqual([
        expect.objectContaining({
          control_seq: 1,
          kind: "fix.add",
          target: null,
          data: { gate: "G-001", ref: "#451", title: BUG.title, text: BUG.text },
        }),
      ]);
      await expect(form.getByTestId("add-bug-state"), FORM).toHaveAttribute(
        "data-control-status",
        "sent",
      );
      await form.getByRole("button", { name: "Close" }).click();
      await expect(page.getByRole("button", { name: "Add a bug" }), FORM).toBeFocused();
    });

    await test.step("2. let the kernel write the bug with the effect fix_unit: the filter Open has it", async () => {
      kernelWrites(bugWith("fix_unit", 1));
      await expect(line, LIST).toBeVisible({ timeout: 15_000 });
      await expect(stateFilter.getByRole("radio", { name: "Open 1" }), LIST).toBeChecked();
      await expect(line, LIST).toContainText("fix unit");
      await expect(line, LIST).toContainText("operator");
      await back();
    });

    await test.step("3. let the kernel raise a gate_case decision, and open it from the strip", async () => {
      kernelWrites({ ...bugWith("fix_unit", 1), decisions: [DECISION] });
      await page
        .locator('[data-testid="needs-you-item"][data-kind="decision"]')
        .getByTestId("needs-you-open-decision")
        .click({ timeout: 15_000 });
      const card = page.locator('[data-testid="decision-card"][data-decision="D-1"]');
      await expect(card, CARD).toContainText(QUESTION);
      await expect(card.getByRole("button", { name: "Met", exact: true }), CARD).toBeVisible();
      await expect(card.getByRole("button", { name: "Not met" }), CARD).toBeVisible();
    });

    await test.step("4. answer Met: the kernel reads one decision.answer", async () => {
      const sent = postedControl(page);
      await page
        .locator('[data-testid="decision-card"][data-decision="D-1"]')
        .getByRole("button", { name: "Met", exact: true })
        .click();
      expect((await sent).status(), `${STORE}: the answer is written`).toBe(201);
      expect((await kernel.readControls(1)).controls, CARD).toEqual([
        expect.objectContaining({
          control_seq: 2,
          kind: "decision.answer",
          target: "D-1",
          data: { option: "Met" },
        }),
      ]);
      await back();
    });

    await test.step("5. let the kernel write the bug with the effect met: the filter Closed has it", async () => {
      kernelWrites({
        ...bugWith("met", 2),
        decisions: [
          {
            ...DECISION,
            status: "answered",
            answer: "Met",
            by: "operator",
            resolved_at: new Date().toISOString(),
          },
        ],
      });
      await openAdjustments();
      await expect(stateFilter.getByRole("radio", { name: "Open 0" }), LIST).toBeVisible({
        timeout: 15_000,
      });
      // force: React Aria renders the radio as a visually-hidden input inside
      // its label.
      await stateFilter.getByRole("radio", { name: "Closed 1" }).check({ force: true });
      await expect(line, LIST).toContainText("met");
    });
  });
});

test.describe("DCB-TC-174 use the adjustments with the keyboard only", () => {
  test.beforeEach(async ({ request }) => {
    await resetWithScenario(request, SCENARIO, NOW);
  });

  test("DCB-TC-174 dcb_tc_174 use the adjustments with the keyboard only", async ({
    page,
    request,
  }) => {
    const bench = await createScriptedBench(request, "dcb-tc-174-keyboard");
    const kernel = new ScriptedKernel(bench, request);
    kernel.writeStacks([{ id: "s1", layers: [v3Layer("WU-001", "merged")] }], {
      contract: "3.1.0",
      phase: "running",
      gates: [{ unit: "G-001", status: "passed", passed: 4, failed: 0, undecided: 0 }],
      adjustments: [
        deliveryAdjustment({ id: "ADJ-004", kind: "finding", effect: "notice", title: "A notice" }),
      ],
    });
    await openDeliveryTab(page, bench);
    const expectVisibleFocus = async (control: Locator, ring: Locator, label: string) => {
      await expect(control, label).toBeFocused();
      expect(await focusIsVisible(ring), `${label}: the focus is visible`).toBe(true);
    };

    await test.step("1. select a filter, open the notice and press Promote: the focus is visible on each, and the kernel reads one finding.promote", async () => {
      await tabTo(page, page.getByRole("button", { name: /^Adjustments/ }), LIST);
      await page.keyboard.press("Enter");
      const states = page.getByRole("radiogroup", { name: "State" });
      await tabTo(page, states.getByRole("radio", { name: /^Open/ }), LIST);
      await page.keyboard.press("ArrowRight");
      const notices = states.getByRole("radio", { name: /^Notices/ });
      await expect(notices, LIST).toBeChecked();
      // The radio is hidden inside its label, which shows the focus.
      const label = states.locator("label").filter({ hasText: /^Notices/ });
      await expectVisibleFocus(notices, label, LIST);

      const line = page.locator('[data-testid="v3-adjustment"][data-adjustment="ADJ-004"]');
      const toggle = line.getByRole("button", { name: /A notice/ });
      await tabTo(page, toggle, LIST);
      await expectVisibleFocus(toggle, toggle, LIST);
      await page.keyboard.press("Enter");
      const promote = line.getByRole("button", { name: "Promote" });
      await tabTo(page, promote, PROMOTE);
      await expectVisibleFocus(promote, promote, PROMOTE);
      const sent = postedControl(page);
      await page.keyboard.press("Enter");
      expect((await sent).status(), `${STORE}: the promotion is written`).toBe(201);
      expect((await kernel.readControls(0)).controls, PROMOTE).toEqual([
        expect.objectContaining({
          kind: "finding.promote",
          target: null,
          data: { adjustment: "ADJ-004" },
        }),
      ]);
      await expect(line.getByTestId("control-state"), PROMOTE).toHaveAttribute(
        "data-control-status",
        "sent",
      );
      await expectVisibleFocus(promote, promote, PROMOTE);
    });

    await test.step("3a. run axe on Adjustments in both themes: 0 violations", async () => {
      await injectAxe(page);
      await expectNoWcagAaViolationsBothThemes(page, "the screen Adjustments");
    });

    const open = page.getByRole("button", { name: "Add a bug" });
    const form = page.getByRole("dialog", { name: "Add a bug" });

    await test.step("3b. run axe on the form in both themes: 0 violations", async () => {
      await tabTo(page, open, FORM);
      await expectVisibleFocus(open, open, FORM);
      await page.keyboard.press("Enter");
      await expect(form, FORM).toBeVisible();
      await expectNoWcagAaViolationsBothThemes(page, "the form Add a bug");
    });

    await test.step("2. fill in the form and send it with Enter: the focus stays in the form until it closes, and the kernel reads one fix.add", async () => {
      for (const [name, text] of [
        ["Issue", "#451"],
        ["Text", BUG.text],
        ["Title", BUG.title],
      ] as const) {
        const field = form.getByRole("textbox", { name });
        await tabTo(page, field, FORM);
        await expectVisibleFocus(field, field, FORM);
        await page.keyboard.type(String(text));
      }
      const sent = postedControl(page);
      await page.keyboard.press("Enter");
      expect((await sent).status(), `${STORE}: the bug is written`).toBe(201);
      expect((await kernel.readControls(1)).controls, FORM).toEqual([
        expect.objectContaining({
          kind: "fix.add",
          target: null,
          data: { gate: "G-001", ref: "#451", title: BUG.title, text: BUG.text },
        }),
      ]);
      await expect(form.getByTestId("add-bug-state"), FORM).toHaveAttribute(
        "data-control-status",
        "sent",
      );
      await expect(form.getByRole("textbox", { name: "Title" }), FORM).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(form, FORM).toBeHidden();
      await expectVisibleFocus(open, open, FORM);
    });
  });
});
