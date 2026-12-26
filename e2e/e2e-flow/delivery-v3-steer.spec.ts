import { expect, test, type Locator, type Page } from "@playwright/test";
import type { DeliveryV3Decision, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { expectNoWcagAaViolationsBothThemes, injectAxe } from "./_support/axe-contrast.js";
import { resetWithScenario } from "./_support/scenario.js";
import {
  ScriptedKernel,
  createScriptedBench,
  screenFixturePath,
  type ScriptedStack,
} from "./_support/scripted-kernel.js";
import { v3Layer } from "../../shared/test/delivery-v3.js";
import { openDeliveryTab, postedControl } from "./_support/delivery-page.js";
import { focusIsVisible, tabTo } from "./_support/keyboard.js";

// The controls of the operator over a whole delivery of contract 3, in the
// BUILT app (DCB-WU-012).
//
// DCB-TC-079 is the authoritative `e2e_flow` journey of the controls: a
// scripted kernel writes the record of a running delivery with one open
// decision into a real Spec Bench. The operator answers the decision, steers
// WU-003, pauses and resumes the delivery, and gives the final approval once
// the kernel has finished each gate. The kernel reads each control through the
// control read of the bench and writes the record that applies it. Each step
// runs in a labelled `test.step`, so a failure names the step that diverged and
// the owning slice.
//
// The `steer` screen opens from its fixture file.
//
// DCB-TC-191: the operator withdraws a directive with the keyboard only, and
// axe gives 0 violations of WCAG 2.1 AA on the screen in both themes, which
// only a real browser can decide for the contrast.
//
// The last journey pauses the delivery with the keyboard only. The kernel then
// takes the button "Pause" away, and only a real browser shows what it does with
// the focus of an element that leaves the page (#2117).

const SCENARIO = "default";
const NOW = "2026-12-15T09:00:00.000Z";
const CONTROLS = "DCB-WU-012 controls of the delivery";
const STEER = "DCB-WU-012 steer screen";
const CARD = "DCB-WU-010 decision card";
const STORE = "DCB-WU-009 control store";
const FIXTURES = "DCB-WU-012 screen fixtures";
const WITHDRAW = "DCB-WU-038 withdraw a directive";

// The bench shows the time of an event and of a note in the zone of the
// reader. The zone is set here, so each case reads the same time on any machine.
test.use({ viewport: { width: 1440, height: 900 }, timezoneId: "UTC" });

async function openScreen(page: Page, screen: string, ready: Locator): Promise<void> {
  const res = await page.goto(screenFixturePath(screen));
  expect(res?.status(), `${FIXTURES}: the path of ${screen} loads`).toBe(200);
  await expect(ready.first(), `${FIXTURES}: the ${screen} screen shows`).toBeVisible({
    timeout: 20_000,
  });
}

function approvalMarker(page: Page): Locator {
  return page.locator('[data-testid="needs-you-item"][data-kind="approval"]');
}

test.describe("the screens of the controls of the delivery", () => {
  test("the steer screen shows each note with the directive that came from it", async ({
    page,
  }) => {
    await openScreen(page, "steer", page.locator('[data-region="steer"]'));
    // The notes of WU-003 and of each unit show the directive that came from them.
    const entries = page.getByTestId("steer-entry");
    await expect(entries).toHaveCount(4);
    await expect(entries.nth(0)).toHaveAttribute("data-status", "sent");
    await expect(entries.nth(1)).toHaveAttribute("data-status", "refused");
    await expect(entries.nth(3).getByTestId("steer-directive-from")).toHaveText(
      "from your note of 09:20, WU-003",
    );
    await expect(entries.nth(3).getByTestId("steer-directive")).toContainText(
      "WU-003 lays out the stacks in one row at 1440 px.",
    );
    await expect(entries.nth(2).getByTestId("steer-directive-from")).toHaveText(
      "from your note of 09:30, each unit",
    );
  });
});

// ── DCB-TC-079 ──

const DECISION: DeliveryV3Decision = {
  id: "D-1",
  kind: "choice",
  unit: "WU-002",
  case: null,
  question: "Which name does the record use for its unit?",
  options: ["unit", "unit_id"],
  default: "unit",
  evidence: "The other records name it unit.",
  significant: true,
  status: "raised",
  answer: null,
  rationale: null,
  affected_units: ["WU-002"],
  by: null,
  note: null,
  raised_at: new Date(Date.now() - 5 * 60_000).toISOString(),
  resolved_at: null,
};

const ANSWERED: DeliveryV3Decision = {
  ...DECISION,
  status: "answered",
  answer: "unit_id",
  by: "operator",
  resolved_at: new Date().toISOString(),
};

const NOTE = "Lay out the stacks of the board in one row";

function running(): ScriptedStack[] {
  return [
    {
      id: "s1",
      layers: [
        v3Layer("WU-001", "merged"),
        v3Layer("WU-002", "open", { base: "WU-001" }),
        v3Layer("WU-003", "open", { base: "WU-002" }),
      ],
    },
  ];
}

function merged(): ScriptedStack[] {
  return [
    {
      id: "s1",
      layers: ["WU-001", "WU-002", "WU-003"].map((unit) => v3Layer(unit, "merged")),
    },
  ];
}

test.describe("DCB-TC-079 steer a delivery from the bench to the final approval", () => {
  test.beforeEach(async ({ request }) => {
    await resetWithScenario(request, SCENARIO, NOW);
  });

  test("DCB-TC-079 dcb_tc_079 steer a delivery from the bench to the final approval", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const bench = await createScriptedBench(request, "dcb-tc-079-steer");
    const kernel = new ScriptedKernel(bench, request);
    // What the kernel has applied so far, as each record it writes carries it.
    let applied: Partial<DeliveryV3Record> = {
      decisions: [DECISION],
      directives: [],
      controls: { handled_seq: 0, refused: [] },
    };
    const write = (stacks: ScriptedStack[], patch: Partial<DeliveryV3Record> = {}) => {
      applied = { ...applied, ...patch };
      kernel.writeStacks(stacks, applied);
    };
    write(running(), { phase: "running" });
    const header = page.getByTestId("v3-header");
    const bar = page.getByTestId("lifecycle-bar");

    await test.step("1. answer the decision with an option: the control shows as sent, then as applied", async () => {
      await openDeliveryTab(page, bench);
      await page
        .locator('[data-testid="needs-you-item"][data-kind="decision"]')
        .getByTestId("needs-you-open-decision")
        .click();
      const card = page.locator('[data-testid="decision-card"][data-decision="D-1"]');
      await expect(card, CARD).toBeVisible();
      const sent = postedControl(page);
      await card.getByRole("button", { name: "unit_id" }).click();
      expect((await sent).status(), `${STORE}: the answer is written`).toBe(201);
      const read = await kernel.readControls(0);
      expect(read.controls, STORE).toEqual([
        expect.objectContaining({ control_seq: 1, kind: "decision.answer", target: "D-1" }),
      ]);
      await expect(card.getByTestId("decision-control"), CARD).toHaveAttribute(
        "data-control-status",
        "sent",
      );
      write(running(), { decisions: [ANSWERED], controls: { handled_seq: 1, refused: [] } });
      await expect(card.getByTestId("decision-control"), CARD).toHaveAttribute(
        "data-control-status",
        "applied",
        { timeout: 15_000 },
      );
      await page.getByRole("button", { name: "Back to the board" }).click();
    });

    await test.step("2. send a steering note to WU-003: the directive shows with the note that it came from", async () => {
      await page.getByTestId("v3-open-steer").click();
      const steer = page.locator('[data-region="steer"]');
      await expect(steer, STEER).toBeVisible();
      await steer.getByLabel("Note", { exact: true }).fill(NOTE);
      // force: React Aria renders the checkbox as a visually-hidden input
      // inside its label, as in cut-list-flow.spec.ts.
      const unit = steer.locator('[data-testid="steer-unit"][data-unit="WU-003"]');
      await unit.getByRole("checkbox").click({ force: true });
      await expect(unit.getByRole("checkbox"), STEER).toBeChecked();
      await expect(
        steer.getByTestId("steer-each-unit").getByRole("checkbox"),
        STEER,
      ).not.toBeChecked();
      const sent = postedControl(page);
      await steer.getByRole("button", { name: "Send the note" }).click();
      expect((await sent).status(), `${STORE}: the note is written`).toBe(201);
      const read = await kernel.readControls(1);
      expect(read.controls, STEER).toEqual([
        expect.objectContaining({
          control_seq: 2,
          kind: "steering.note",
          target: null,
          data: { note: NOTE, units: ["WU-003"] },
        }),
      ]);
      const entry = steer.locator('[data-testid="steer-entry"][data-seq="2"]');
      await expect(entry, STEER).toHaveAttribute("data-status", "sent");
      write(running(), {
        controls: { handled_seq: 2, refused: [] },
        directives: [
          {
            id: "dir-1",
            source: "bench",
            seq: 2,
            text: "WU-003 lays out the stacks of the board in one row.",
            units: ["WU-003"],
            at: new Date().toISOString(),
            withdrawn_at: null,
          },
        ],
      });
      await expect(entry, STEER).toHaveAttribute("data-status", "applied", { timeout: 15_000 });
      await expect(entry.getByTestId("steer-entry-note"), STEER).toHaveText(`Note: ${NOTE}`);
      await expect(entry.getByTestId("steer-directive"), STEER).toContainText(
        "WU-003 lays out the stacks of the board in one row.",
      );
      await page.getByTestId("v3-steer-back").click();
    });

    await test.step("3. pause the delivery, and resume it: the header shows paused, then running", async () => {
      // The pause and the resume are in the panel "Delivery control" of Steer.
      await page.getByTestId("v3-open-steer").click();
      let sent = postedControl(page);
      await bar.getByRole("button", { name: "Pause" }).click();
      expect((await sent).status(), CONTROLS).toBe(201);
      expect((await kernel.readControls(2)).controls, CONTROLS).toEqual([
        expect.objectContaining({ control_seq: 3, kind: "pause" }),
      ]);
      await expect(bar.getByTestId("lifecycle-control"), CONTROLS).toHaveAttribute(
        "data-control-status",
        "sent",
      );
      write(running(), { phase: "paused", controls: { handled_seq: 3, refused: [] } });
      await expect(header, CONTROLS).toHaveAttribute("data-phase", "paused", { timeout: 15_000 });
      await expect(page.getByTestId("v3-header-phase")).toHaveText("paused");
      await expect(bar.getByRole("button", { name: "Pause" }), CONTROLS).toHaveCount(0);

      sent = postedControl(page);
      await bar.getByRole("button", { name: "Resume" }).click();
      expect((await sent).status(), CONTROLS).toBe(201);
      expect((await kernel.readControls(3)).controls, CONTROLS).toEqual([
        expect.objectContaining({ control_seq: 4, kind: "resume" }),
      ]);
      write(running(), { phase: "running", controls: { handled_seq: 4, refused: [] } });
      await expect(header, CONTROLS).toHaveAttribute("data-phase", "running", { timeout: 15_000 });
      await expect(bar.getByTestId("lifecycle-control"), CONTROLS).toHaveAttribute(
        "data-control-status",
        "applied",
      );
      await page.getByTestId("v3-steer-back").click();
    });

    await test.step("4. let the kernel finish each gate and write awaiting_approval: the strip has the final approval", async () => {
      write(merged(), {
        phase: "awaiting_approval",
        gates: [{ unit: "WU-003", status: "passed", passed: 4, failed: 0, undecided: 0 }],
      });
      await expect(approvalMarker(page), CONTROLS).toHaveCount(1, { timeout: 15_000 });
      await expect(page.locator('[data-region="summary"]'), CONTROLS).toHaveAttribute(
        "data-phase",
        "awaiting_approval",
      );
    });

    await test.step("5. give the final approval: the kernel reads one approval, and the bench shows the delivery as complete", async () => {
      const sent = postedControl(page);
      await page.getByRole("button", { name: "Give the final approval" }).click();
      expect((await sent).status(), CONTROLS).toBe(201);
      const read = await kernel.readControls(4);
      expect(read.controls, CONTROLS).toEqual([
        expect.objectContaining({ control_seq: 5, kind: "approval", target: null, data: {} }),
      ]);
      write(merged(), { phase: "complete", controls: { handled_seq: 5, refused: [] } });
      const summary = page.locator('[data-region="summary"]');
      await expect(summary, CONTROLS).toHaveAttribute("data-phase", "complete", {
        timeout: 15_000,
      });
      await expect(summary).toContainText("What the delivery made");
      await expect(page.locator('[data-region="needs-you"]'), CONTROLS).toHaveCount(0);
      // A complete delivery takes no more controls: the header links to no Steer.
      await expect(page.getByTestId("v3-header-phase"), CONTROLS).toHaveText("complete");
      await expect(page.getByTestId("v3-open-steer"), CONTROLS).toHaveCount(0);
      // The bench wrote one approval in all, and no control after it.
      const view = await request.get(
        `/api/projects/${bench.projectId}/benches/${bench.benchId}/delivery/view`,
      );
      const body = (await view.json()) as { history: Array<{ kind: string }> };
      expect(
        body.history.filter((control) => control.kind === "approval"),
        STORE,
      ).toHaveLength(1);
      expect((await kernel.readControls(5)).latestSeq, STORE).toBe(5);
    });
  });
});

test.describe("DCB-TC-191 withdraw a directive with the keyboard only", () => {
  test.beforeEach(async ({ request }) => {
    await resetWithScenario(request, SCENARIO, NOW);
  });

  test("DCB-TC-191 dcb_tc_191 withdraw a directive with the keyboard only", async ({
    page,
    request,
  }) => {
    const bench = await createScriptedBench(request, "dcb-tc-191-withdraw");
    const kernel = new ScriptedKernel(bench, request);
    const directive = {
      source: "session" as const,
      seq: 1,
      units: [],
      at: new Date().toISOString(),
    };
    kernel.writeStacks(running(), {
      contract: "3.1.0",
      phase: "running",
      directives: [
        { ...directive, id: "N-001", text: "Name each layer.", withdrawn_at: directive.at },
        { ...directive, id: "N-003", text: "Keep each layer small.", withdrawn_at: null },
      ],
    });
    await openDeliveryTab(page, bench);
    await page.getByTestId("v3-open-steer").click();
    const steer = page.locator('[data-region="steer"]');
    const withdraw = steer.getByRole("button", { name: "Withdraw: Keep each layer small." });

    await test.step("1. go to Withdraw with Tab and press Enter: the focus is visible, and the kernel reads one control", async () => {
      await steer.focus();
      for (let step = 0; step < 40; step += 1) {
        if (await withdraw.evaluate((button) => button === document.activeElement)) break;
        await page.keyboard.press("Tab");
      }
      await expect(withdraw, WITHDRAW).toBeFocused();
      await expect(withdraw, WITHDRAW).toHaveAttribute("data-focus-visible", "true");
      const sent = postedControl(page);
      await page.keyboard.press("Enter");
      expect((await sent).status(), `${STORE}: the control is written`).toBe(201);
      expect((await kernel.readControls(0)).controls, WITHDRAW).toEqual([
        expect.objectContaining({
          kind: "steering.withdraw",
          target: null,
          data: { directive: "N-003" },
        }),
      ]);
      await expect(steer.getByTestId("steer-withdraw-control"), WITHDRAW).toHaveAttribute(
        "data-control-status",
        "sent",
      );
      // A browser takes the focus from a button that becomes disabled. Only a
      // real browser shows it: jsdom keeps the focus there.
      await expect(withdraw, WITHDRAW).toBeFocused();
    });

    await test.step("2. run axe on Steer and control in both themes: 0 violations", async () => {
      await expect(steer.getByRole("list", { name: "Withdrawn" }), WITHDRAW).toBeVisible();
      await injectAxe(page);
      await expectNoWcagAaViolationsBothThemes(page, `${WITHDRAW}: the steer screen`);
    });
  });
});

test.describe("the focus once the kernel applies a control", () => {
  test.beforeEach(async ({ request }) => {
    await resetWithScenario(request, SCENARIO, NOW);
  });

  test("goes from Pause to its panel, one step before the buttons that take its place", async ({
    page,
    request,
  }) => {
    const bench = await createScriptedBench(request, "pause-focus");
    const kernel = new ScriptedKernel(bench, request);
    kernel.writeStacks(running(), { phase: "running" });
    await openDeliveryTab(page, bench);
    await page.getByTestId("v3-open-steer").click();
    const panel = page.getByRole("region", { name: "Delivery control" });
    await tabTo(page, panel.getByRole("button", { name: "Pause" }), CONTROLS);
    const sent = postedControl(page);
    await page.keyboard.press("Enter");
    expect((await sent).status(), CONTROLS).toBe(201);
    kernel.writeStacks(running(), {
      phase: "paused",
      controls: { handled_seq: 1, refused: [] },
    });
    const resume = panel.getByRole("button", { name: "Resume" });
    await expect(resume, CONTROLS).toBeVisible({ timeout: 15_000 });
    await expect(panel, CONTROLS).toBeFocused();
    expect(await focusIsVisible(panel), `${CONTROLS}: the focus is visible`).toBe(true);
    // The Tab key goes on from the panel: to the switch of the mode, then to Resume.
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(resume, CONTROLS).toBeFocused();
  });
});
