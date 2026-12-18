import { expect, test, type Locator, type Page } from "@playwright/test";
import type { DeliveryV3Decision, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { loadAppShell, resetWithScenario } from "./_support/scenario.js";
import {
  ScriptedKernel,
  createScriptedBench,
  screenFixturePath,
  scriptedLayer,
  type ScriptedBench,
  type ScriptedStack,
} from "./_support/scripted-kernel.js";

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
// The screens `steer`, `paused`, `wound-down`, `approval` and `complete` open
// from their fixture files at 1440 by 900 pixels, and their regions are
// checked in order and in their columns, each screen apart from the others.

const SCENARIO = "default";
const NOW = "2026-12-15T09:00:00.000Z";
const CONTROLS = "DCB-WU-012 controls of the delivery";
const STEER = "DCB-WU-012 steer screen";
const CARD = "DCB-WU-010 decision card";
const STORE = "DCB-WU-009 control store";
const FIXTURES = "DCB-WU-012 screen fixtures";

// The bench shows the time of an event and of a note in the zone of the
// reader. The zone is set here, so each case reads the same time on any machine.
test.use({ viewport: { width: 1440, height: 900 }, timezoneId: "UTC" });

/** The regions of the page, in the order of the document. */
async function regionsOf(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll("[data-region]")].map(
      (element) => element.getAttribute("data-region") ?? "",
    ),
  );
}

/**
 * The column of each region: 2 for a region that starts to the right of the
 * main panel of column 1 (the board, the summary or the steer screen), else 1.
 */
async function columnsOf(page: Page, regions: string[]): Promise<Record<string, number>> {
  const boxes = await Promise.all(
    regions.map(async (region) => {
      const box = await page.locator(`[data-region="${region}"]`).first().boundingBox();
      return [region, box] as const;
    }),
  );
  const main = boxes.find(([region]) => ["stack-board", "summary", "steer"].includes(region))?.[1];
  const columns: Record<string, number> = {};
  for (const [region, box] of boxes) {
    if (box === null) throw new Error(`no box for ${region}`);
    columns[region] = main !== undefined && main !== null && box.x >= main.x + main.width ? 2 : 1;
  }
  return columns;
}

async function openScreen(page: Page, screen: string, ready: Locator): Promise<void> {
  const res = await page.goto(screenFixturePath(screen));
  expect(res?.status(), `${FIXTURES}: the path of ${screen} loads`).toBe(200);
  await expect(ready.first(), `${FIXTURES}: the ${screen} screen shows`).toBeVisible({
    timeout: 20_000,
  });
}

// What marks each screen that the `approval` screen stays apart from.
function markersOf(page: Page): Record<string, Locator> {
  return {
    "plan-changed": page.locator('[data-region="plan"]'),
    steer: page.locator('[data-region="steer"]'),
    "host-stopped": page.locator('[data-region="main-session"][data-host="stopped"]'),
    "session-asks": page.locator('[data-testid="needs-you-item"][data-kind="permission"]'),
    "session-long": page.locator('[data-region="main-session"][data-state="long"]'),
    "session-outside": page.getByTestId("session-outside"),
    nothing: page.getByTestId("needs-you-nothing"),
    paused: page.locator('[data-testid="v3-header"][data-phase="paused"]'),
    "wound-down": page.locator('[data-testid="v3-header"][data-phase="wound_down"]'),
    complete: page.locator('[data-region="summary"][data-phase="complete"]'),
    "no-delivery": page.getByTestId("delivery-none"),
    version: page.getByTestId("delivery-version-message"),
  };
}

function approvalMarker(page: Page): Locator {
  return page.locator('[data-testid="needs-you-item"][data-kind="approval"]');
}

test.describe("the screens of the controls of the delivery", () => {
  test("the steer screen shows the sidebar, the header, the main session and the steer screen in column 1", async ({
    page,
  }) => {
    await openScreen(page, "steer", page.locator('[data-region="steer"]'));
    const regions = await regionsOf(page);
    expect(regions).toEqual(["sidebar", "header", "main-session", "steer"]);
    expect(await columnsOf(page, regions)).toEqual({
      sidebar: 1,
      header: 1,
      "main-session": 1,
      steer: 1,
    });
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

  test("the paused screen shows the sidebar, the header, the main session, the strip and the board in column 1, and the rail in column 2", async ({
    page,
  }) => {
    await openScreen(page, "paused", page.locator('[data-region="stack-board"]'));
    const regions = await regionsOf(page);
    expect(regions).toEqual([
      "sidebar",
      "header",
      "main-session",
      "needs-you",
      "stack-board",
      "rail",
    ]);
    expect(await columnsOf(page, regions)).toEqual({
      sidebar: 1,
      header: 1,
      "main-session": 1,
      "needs-you": 1,
      "stack-board": 1,
      rail: 2,
    });
    await expect(page.getByTestId("v3-header-phase")).toHaveText("paused");
    // The resume is the first item of the strip.
    const paused = page.getByTestId("needs-you-item").first();
    await expect(paused).toHaveAttribute("data-kind", "paused");
    await expect(paused).toContainText("The delivery is paused");
    await expect(paused.getByRole("button", { name: "Resume" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Pause" })).toHaveCount(0);
  });

  test("the wound-down screen shows the sidebar, the header, the main session, the strip and the board in column 1, and the rail in column 2", async ({
    page,
  }) => {
    await openScreen(page, "wound-down", page.locator('[data-region="stack-board"]'));
    const regions = await regionsOf(page);
    expect(regions).toEqual([
      "sidebar",
      "header",
      "main-session",
      "needs-you",
      "stack-board",
      "rail",
    ]);
    expect(await columnsOf(page, regions)).toEqual({
      sidebar: 1,
      header: 1,
      "main-session": 1,
      "needs-you": 1,
      "stack-board": 1,
      rail: 2,
    });
    await expect(page.getByTestId("v3-header-phase")).toHaveText("wound down");
    const wound = page.getByTestId("needs-you-item").first();
    await expect(wound).toHaveAttribute("data-kind", "wound_down");
    await expect(wound).toContainText("The delivery is wound down");
    await expect(wound.getByRole("button", { name: "Resume and start the host" })).toBeVisible();
  });

  test("the approval screen shows the sidebar, the header, the main session, the strip and the summary in column 1, and the rail in column 2", async ({
    page,
  }) => {
    await openScreen(page, "approval", page.locator('[data-region="summary"]'));
    const regions = await regionsOf(page);
    expect(regions).toEqual(["sidebar", "header", "main-session", "needs-you", "summary", "rail"]);
    expect(await columnsOf(page, regions)).toEqual({
      sidebar: 1,
      header: 1,
      "main-session": 1,
      "needs-you": 1,
      summary: 1,
      rail: 2,
    });
    await expect(approvalMarker(page)).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Give the final approval" })).toBeVisible();
  });

  test("the complete screen shows the sidebar, the header, the main session and the summary in column 1, and the rail in column 2", async ({
    page,
  }) => {
    await openScreen(page, "complete", page.locator('[data-region="summary"]'));
    const regions = await regionsOf(page);
    expect(regions).toEqual(["sidebar", "header", "main-session", "summary", "rail"]);
    expect(await columnsOf(page, regions)).toEqual({
      sidebar: 1,
      header: 1,
      "main-session": 1,
      summary: 1,
      rail: 2,
    });
    await expect(page.locator('[data-region="summary"]')).toContainText("The delivery is complete");
    // A complete delivery takes no more controls: the header links to no Steer.
    await expect(page.getByTestId("v3-header-phase")).toHaveText("complete");
    await expect(page.getByTestId("v3-open-steer")).toHaveCount(0);
  });

  test("the approval screen holds no other screen, and no other screen holds it", async ({
    page,
  }) => {
    await openScreen(page, "approval", page.locator('[data-region="summary"]'));
    for (const [other, marker] of Object.entries(markersOf(page))) {
      await expect(marker, `${FIXTURES}: the approval screen holds no ${other} screen`).toHaveCount(
        0,
      );
    }
    // Each other screen, and what shows once it is drawn.
    const drawn: Record<string, Locator> = {
      "plan-changed": page.locator('[data-region="plan"]'),
      steer: page.locator('[data-region="steer"]'),
      "host-stopped": page.locator('[data-region="main-session"][data-host="stopped"]'),
      "session-asks": page.locator('[data-testid="needs-you-item"][data-kind="permission"]'),
      "session-long": page.locator('[data-region="main-session"][data-state="long"]'),
      "session-outside": page.getByTestId("session-outside"),
      nothing: page.getByTestId("needs-you-nothing"),
      paused: page.locator('[data-testid="v3-header"][data-phase="paused"]'),
      "wound-down": page.locator('[data-testid="v3-header"][data-phase="wound_down"]'),
      complete: page.locator('[data-region="summary"][data-phase="complete"]'),
      "no-delivery": page.getByTestId("delivery-none"),
      version: page.getByTestId("delivery-version-message"),
    };
    for (const [screen, ready] of Object.entries(drawn)) {
      await openScreen(page, screen, ready);
      await expect(
        approvalMarker(page),
        `${FIXTURES}: the ${screen} screen holds no approval screen`,
      ).toHaveCount(0);
      await expect(
        page.locator('[data-region="summary"][data-phase="awaiting_approval"]'),
        `${FIXTURES}: the ${screen} screen holds no summary of the approval`,
      ).toHaveCount(0);
    }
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
        scriptedLayer("WU-001", "merged"),
        scriptedLayer("WU-002", "open", { base: "WU-001" }),
        scriptedLayer("WU-003", "open", { base: "WU-002" }),
      ],
    },
  ];
}

function merged(): ScriptedStack[] {
  return [
    {
      id: "s1",
      layers: ["WU-001", "WU-002", "WU-003"].map((unit) => scriptedLayer(unit, "merged")),
    },
  ];
}

async function openDeliveryTab(page: Page, bench: ScriptedBench): Promise<void> {
  await loadAppShell(page);
  const res = await page.goto(`/projects/${bench.projectId}/benches/${bench.benchId}`);
  expect(res?.status()).toBe(200);
  await page.getByRole("tab", { name: "Delivery" }).click();
  await expect(page.getByTestId("v3-delivery-tab")).toBeVisible({ timeout: 20_000 });
}

function postedControl(page: Page) {
  return page.waitForResponse(
    (res) => res.request().method() === "POST" && res.url().endsWith("/delivery/v3/controls"),
  );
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
      await expect(summary).toContainText("The delivery is complete");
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
