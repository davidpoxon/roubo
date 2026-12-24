import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import {
  DELIVERY_V3_CONTROL_SCHEMA_ID,
  V3_CONTROL_KINDS,
  type DeliveryV3Decision,
  type DeliveryV3Record,
} from "@roubo/shared/delivery-v3/contract";
import { expectNoWcagAaViolationsBothThemes, injectAxe } from "./_support/axe-contrast.js";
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

// The controls of a delivery of contract 3, in the BUILT app (DCB-WU-020).
//
// DCB-TC-080: a scripted kernel reads one control of each of the 14 kinds of
// contract 3.0.0 from an action of the operator on the bench, and checks each
// one with the copied control schema. POST /v3/controls answers 400 for a kind
// that has its own route (plan.confirm, ledger.accept) or that contract 3.0.0
// does not have (merge.request, merge.cancel, policy.accept), and the store
// writes no control.
//
// DCB-TC-128: the operator merges on the forge, accepts a changed ledger and
// changes a setting with the keyboard only, and axe gives 0 violations of WCAG
// 2.1 AA on the board, the ledger dialog and Steer in both themes.
//
// DCB-TC-020: axe gives 0 violations of WCAG 2.1 AA on each of the 28 screens
// of the Delivery tab, each from its fixture file, in both themes. A real browser
// decides the contrast, which jsdom cannot (see
// client/src/components/delivery-v3/delivery-v3.test.tsx).
//
// Each step runs in a labelled `test.step`, so a failure names the step that
// diverged and the owning slice.

const SCENARIO = "default";
const NOW = "2026-12-15T09:00:00.000Z";
const STORE = "DCB-WU-009 control store";
const LEDGER = "DCB-WU-030 changed ledger";
const SETTINGS = "DCB-WU-031 settings";
const MERGE = "DCB-WU-029 merge on the forge";
const A11Y = "DCB-WU-020 accessibility";
const PR_URL = "https://github.com/demo/roubo/pull/412";

test.use({ viewport: { width: 1440, height: 900 } });

const here = path.dirname(fileURLToPath(import.meta.url));
const SCHEMAS = path.resolve(here, "../../shared/delivery-v3/schemas");
const SCREENS = path.resolve(here, "../../shared/delivery-v3/fixtures/screens");

// The copied control schema of contract 3.0.0, as the kernel checks a control.
function copiedControlSchema() {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  ajv.addFormat("date-time", (value: string) => !Number.isNaN(Date.parse(value)));
  ajv.addFormat("uri", (value: string) => URL.canParse(value));
  for (const file of fs.readdirSync(SCHEMAS)) {
    ajv.addSchema(JSON.parse(fs.readFileSync(path.join(SCHEMAS, file), "utf8")) as object, file);
  }
  const validate = ajv.getSchema(DELIVERY_V3_CONTROL_SCHEMA_ID);
  if (validate === undefined) throw new Error("no copied control schema");
  return validate;
}

async function openDeliveryTab(page: Page, bench: ScriptedBench): Promise<void> {
  await loadAppShell(page);
  const res = await page.goto(`/projects/${bench.projectId}/benches/${bench.benchId}`);
  expect(res?.status()).toBe(200);
  await page.getByRole("tab", { name: "Delivery" }).click();
  await expect(page.getByTestId("v3-delivery-tab")).toBeVisible({ timeout: 20_000 });
}

function decision(id: string, patch: Partial<DeliveryV3Decision>): DeliveryV3Decision {
  return {
    id,
    kind: "choice",
    unit: "WU-002",
    case: null,
    question: `Which name does ${id} take?`,
    options: ["unit", "unit_id"],
    default: "unit",
    evidence: null,
    significant: true,
    status: "raised",
    answer: null,
    rationale: null,
    affected_units: ["WU-002"],
    by: null,
    note: null,
    raised_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    resolved_at: null,
    ...patch,
  };
}

function taken(id: string): DeliveryV3Decision {
  return decision(id, {
    status: "taken",
    answer: "unit",
    rationale: "It matches the other records.",
    by: "agent",
    resolved_at: new Date().toISOString(),
  });
}

const STACKS: ScriptedStack[] = [
  {
    id: "s1",
    layers: [
      scriptedLayer("WU-001", "merged"),
      scriptedLayer("WU-002", "open", { base: "WU-001" }),
      scriptedLayer("WU-003", "planned", { base: "WU-002" }),
    ],
  },
];

// ── DCB-TC-080 ──

test.describe("DCB-TC-080 write each control kind of the contract in its shape", () => {
  test.beforeEach(async ({ request }) => {
    await resetWithScenario(request, SCENARIO, NOW, { plugins: ["claude-code"] });
  });

  test("DCB-TC-080 dcb_tc_080 the kernel reads one control of each of the 14 kinds, and the route refuses the others", async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const bench = await createScriptedBench(request, "dcb-tc-080-controls");
    const kernel = new ScriptedKernel(bench, request);
    const validate = copiedControlSchema();
    const read: Array<Record<string, unknown>> = [];
    // What the kernel applied so far, as each record it writes carries it.
    let applied: Partial<DeliveryV3Record> = {
      mode: "attended",
      controls: { handled_seq: 0, refused: [] },
    };
    const write = (patch: Partial<DeliveryV3Record> = {}) => {
      applied = { ...applied, ...patch };
      return kernel.writeStacks(STACKS, applied);
    };
    // The kernel reads the next control: one, of `kind`, that the copied
    // schema accepts. It then marks the control as handled.
    const readOne = async (kind: string, patch: Partial<DeliveryV3Record> = {}) => {
      const answer = await kernel.readControls(read.length);
      expect(answer.controls, `${STORE}: the kernel reads one ${kind}`).toHaveLength(1);
      const control = answer.controls[0] as Record<string, unknown>;
      expect(control.kind, STORE).toBe(kind);
      expect(control.control_seq, STORE).toBe(read.length + 1);
      expect(validate(control), `${kind}: ${JSON.stringify(validate.errors)}`).toBe(true);
      read.push(control);
      write({ ...patch, controls: { handled_seq: read.length, refused: [] } });
    };
    const bar = () => page.getByTestId("lifecycle-bar");
    const decisions = () => page.locator('[data-region="rail"]').getByTestId("v3-open-decisions");
    const card = (id: string) =>
      page.locator(`[data-testid="decision-card"][data-decision="${id}"]`);

    await test.step("1a. plan.edit: change the model of the role coder in the plan", async () => {
      const record = kernel.recordOf(STACKS);
      write({
        phase: "awaiting_confirmation",
        plan: {
          ...record.plan,
          hash: "plan-A",
          confirmed: false,
          roles: {
            coder: { model: "model-a", effort: "medium" },
            verifier: { model: "model-b", effort: "high" },
          },
        },
      });
      await openDeliveryTab(page, bench);
      await expect(page.getByTestId("plan-confirmation")).toBeVisible({ timeout: 20_000 });
      await page.getByLabel("Model of the role coder").selectOption("model-b");
      await page.getByRole("button", { name: "Change role: coder" }).click();
      await expect.poll(async () => (await kernel.readControls(0)).latestSeq).toBe(1);
      const plan = { ...(applied.plan as DeliveryV3Record["plan"]) };
      await readOne("plan.edit", {
        plan: {
          ...plan,
          hash: "plan-B",
          roles: { ...plan.roles, coder: { model: "model-b", effort: "medium" } },
        },
      });
    });

    await test.step("1b. plan.confirm: confirm the plan", async () => {
      await expect(page.getByTestId("plan-confirm")).toBeEnabled({ timeout: 15_000 });
      await page.getByTestId("plan-confirm").click();
      await expect.poll(async () => (await kernel.readControls(0)).latestSeq).toBe(2);
      await readOne("plan.confirm", {
        phase: "running",
        plan: { ...(applied.plan as DeliveryV3Record["plan"]), confirmed: true },
        decisions: [decision("D-1", {}), taken("D-2"), taken("D-3")],
      });
      await expect(page.getByTestId("stack-layer").first()).toBeVisible({ timeout: 15_000 });
    });

    await test.step("1c. decision.answer, review.accept and decision.overturn on the cards of the decisions", async () => {
      await decisions().click();
      await card("D-1").getByRole("button", { name: "unit_id" }).click();
      await expect.poll(async () => (await kernel.readControls(0)).latestSeq).toBe(3);
      await readOne("decision.answer", {
        decisions: [
          decision("D-1", { status: "answered", answer: "unit_id", by: "operator" }),
          taken("D-2"),
          taken("D-3"),
        ],
      });
      await card("D-2").getByRole("button", { name: "Accept the review" }).click();
      await expect.poll(async () => (await kernel.readControls(0)).latestSeq).toBe(4);
      await readOne("review.accept");
      await card("D-3").getByRole("button", { name: "Overturn", exact: true }).click();
      await card("D-3").getByRole("button", { name: "Overturn to: unit_id" }).click();
      await expect.poll(async () => (await kernel.readControls(0)).latestSeq).toBe(5);
      await readOne("decision.overturn");
      await page.getByRole("button", { name: "Back to the board" }).click();
    });

    await test.step("1d. thread.message: write in the talk of the rail", async () => {
      const talk = page.locator('[data-region="rail"]').getByTestId("v3-talk");
      await talk.getByLabel("Message", { exact: true }).fill("Why does WU-002 wait?");
      await talk.getByRole("button", { name: "Send" }).click();
      await expect.poll(async () => (await kernel.readControls(0)).latestSeq).toBe(6);
      await readOne("thread.message");
    });

    await test.step("1e. steering.note and settings.set: steer WU-003, and change the open cap", async () => {
      await page.getByTestId("v3-open-steer").click();
      const steer = page.locator('[data-region="steer"]');
      await steer.getByLabel("Note", { exact: true }).fill("Keep the stacks in one row");
      await steer.getByRole("button", { name: "Send the note" }).click();
      await expect.poll(async () => (await kernel.readControls(0)).latestSeq).toBe(7);
      await readOne("steering.note");
      const settings = page.getByTestId("steer-settings");
      await settings.getByLabel("Open cap").fill("6");
      await settings.getByRole("button", { name: "Change the settings" }).click();
      await expect.poll(async () => (await kernel.readControls(0)).latestSeq).toBe(8);
      const record = kernel.recordOf(STACKS, applied);
      await readOne("settings.set", { settings: { ...record.settings, open_cap: 6 } });
      await page.getByTestId("v3-steer-back").click();
    });

    await test.step("1f. mode.switch, pause and resume from the panel Delivery control of Steer", async () => {
      await page.getByTestId("v3-open-steer").click();
      await bar().getByRole("button", { name: "Switch to auto" }).click();
      await expect.poll(async () => (await kernel.readControls(0)).latestSeq).toBe(9);
      await readOne("mode.switch", { mode: "auto" });
      await bar().getByRole("button", { name: "Pause" }).click();
      await expect.poll(async () => (await kernel.readControls(0)).latestSeq).toBe(10);
      await readOne("pause", { phase: "paused" });
      await expect(page.getByTestId("v3-header")).toHaveAttribute("data-phase", "paused", {
        timeout: 15_000,
      });
      await bar().getByRole("button", { name: "Resume" }).click();
      await expect.poll(async () => (await kernel.readControls(0)).latestSeq).toBe(11);
      await readOne("resume", { phase: "running" });
      await expect(page.getByTestId("v3-header")).toHaveAttribute("data-phase", "running", {
        timeout: 15_000,
      });
      await page.getByTestId("v3-steer-back").click();
    });

    await test.step("1g. ledger.accept: accept the changed ledger from the strip", async () => {
      write({
        ledger: {
          pending: {
            digest: "b81d07c",
            since: new Date(Date.now() - 60_000).toISOString(),
            error: null,
            changes: [{ path: "settings.round_limit", before: 3, after: 4 }],
          },
          repairs: 0,
        },
      });
      await page.getByTestId("needs-you-open-ledger").click({ timeout: 15_000 });
      const dialog = page.getByRole("dialog", { name: "The ledger changed outside the kernel" });
      await dialog.getByTestId("ledger-accept").click();
      await expect.poll(async () => (await kernel.readControls(0)).latestSeq).toBe(12);
      await readOne("ledger.accept", { ledger: { pending: null, repairs: 1 } });
      await expect(dialog, LEDGER).toHaveCount(0, { timeout: 15_000 });
    });

    await test.step("1h. wind_down, then approval once the kernel waits for it", async () => {
      await page.getByTestId("v3-open-steer").click();
      await bar().getByRole("button", { name: "Wind down" }).click();
      await expect.poll(async () => (await kernel.readControls(0)).latestSeq).toBe(13);
      await readOne("wind_down", { phase: "awaiting_approval" });
      await page.getByTestId("v3-steer-back").click();
      await page
        .getByRole("button", { name: "Give the final approval" })
        .click({ timeout: 15_000 });
      await expect.poll(async () => (await kernel.readControls(0)).latestSeq).toBe(14);
      await readOne("approval", { phase: "complete" });
    });

    await test.step("1i. the kernel read each of the 14 kinds once, and the copied schema accepts each one", () => {
      expect(read.map((control) => control.kind).sort(), STORE).toEqual(
        [...V3_CONTROL_KINDS].sort(),
      );
    });

    await test.step("2 and 3. POST /v3/controls answers 400 for plan.confirm, ledger.accept, merge.request, merge.cancel and policy.accept, and writes no control", async () => {
      const before = (await kernel.readControls(0)).latestSeq;
      const bodies = [
        {
          kind: "plan.confirm",
          data: { plan_hash: "plan-B", overrides: [], soft_budget_usd: 0, mode: "auto" },
        },
        { kind: "ledger.accept", data: { digest: "b81d07c" } },
        { kind: "merge.request", data: { unit: "WU-002" } },
        { kind: "merge.cancel", data: { unit: "WU-002" } },
        { kind: "policy.accept", data: {} },
      ];
      for (const body of bodies) {
        const res = await postControl(request, bench, { ...body, target: null });
        expect(res, `${STORE}: ${body.kind}`).toBe(400);
      }
      expect((await kernel.readControls(0)).latestSeq, `${STORE}: 0 new controls`).toBe(before);
    });
  });
});

async function postControl(
  request: APIRequestContext,
  bench: ScriptedBench,
  body: Record<string, unknown>,
): Promise<number> {
  const res = await request.post(
    `/api/projects/${bench.projectId}/benches/${bench.benchId}/delivery/v3/controls`,
    { data: body },
  );
  return res.status();
}

// ── DCB-TC-128 ──

/** Presses Tab until `target` has the focus, at most 200 times. */
async function tabTo(page: Page, target: Locator, label: string): Promise<void> {
  for (let press = 0; press < 200; press += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error(`${label}: the focus never reached the target`);
}

async function focusIsVisible(target: Locator): Promise<boolean> {
  return target.evaluate((element) => {
    const style = getComputedStyle(element);
    return (
      style.boxShadow !== "none" || (style.outlineStyle !== "none" && style.outlineWidth !== "0px")
    );
  });
}

test.describe("DCB-TC-128 merge, accept a ledger and change a setting with the keyboard only", () => {
  test.beforeEach(async ({ request }) => {
    await resetWithScenario(request, SCENARIO, NOW, { plugins: ["claude-code"] });
  });

  test("DCB-TC-128 dcb_tc_128 merge, accept a ledger and change a setting with the keyboard only", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const bench = await createScriptedBench(request, "dcb-tc-128-keyboard");
    const kernel = new ScriptedKernel(bench, request);
    const stacks: ScriptedStack[] = [
      {
        id: "s1",
        layers: [
          scriptedLayer("WU-002", "ready", {
            pr: { number: 412, url: PR_URL },
            checks: "passed",
            wait: waitSince("operator_merge", 4),
          }),
          scriptedLayer("WU-003", "open", { base: "WU-002" }),
        ],
      },
    ];
    let patch: Partial<DeliveryV3Record> = {
      ledger: {
        pending: {
          digest: "b81d07c",
          since: new Date(Date.now() - 60_000).toISOString(),
          error: null,
          changes: [{ path: "settings.round_limit", before: 3, after: 4 }],
        },
        repairs: 0,
      },
      controls: { handled_seq: 0, refused: [] },
    };
    kernel.writeStacks(stacks, patch);
    const opened: string[] = [];
    await page.context().route(/^https:\/\/github\.com\//, async (route) => {
      if (route.request().isNavigationRequest()) opened.push(route.request().url());
      await route.fulfill({ status: 200, contentType: "text/html", body: "<p>fake forge</p>" });
    });
    page.context().on("page", (popup) => {
      void popup
        .waitForLoadState()
        .then(() => popup.close())
        .catch(() => undefined);
    });
    // Each answer of the server to a POST /v3/ledger-accept, by its status.
    const ledgerAccepts: number[] = [];
    page.on("response", (res) => {
      const req = res.request();
      if (req.method() === "POST" && req.url().endsWith("/delivery/v3/ledger-accept")) {
        ledgerAccepts.push(res.status());
      }
    });
    await openDeliveryTab(page, bench);
    await injectAxe(page);

    await test.step("1. go to the button of WU-002 with Tab and press Enter: the opener has its URL", async () => {
      await expectNoWcagAaViolationsBothThemes(page, `${A11Y}: the board`);
      const button = page.getByRole("link", {
        name: "Merge on GitHub: WU-002, opens in the browser",
      });
      await tabTo(page, button.first(), MERGE);
      const focused = page.locator(":focus");
      await expect(focused, MERGE).toHaveAccessibleName(
        "Merge on GitHub: WU-002, opens in the browser",
      );
      expect(await focusIsVisible(focused), `${MERGE}: the focus is visible`).toBe(true);
      await page.keyboard.press("Enter");
      await expect.poll(() => opened, { message: MERGE, timeout: 15_000 }).toEqual([PR_URL]);
    });

    await test.step("2. open the changed ledger with the keyboard and accept it with Enter: the focus stays in the dialog", async () => {
      await tabTo(page, page.getByTestId("needs-you-open-ledger"), LEDGER);
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog", { name: "The ledger changed outside the kernel" });
      await expect(dialog, LEDGER).toBeVisible();
      await injectAxe(page);
      await expectNoWcagAaViolationsBothThemes(page, `${A11Y}: the ledger dialog`);
      // The focus stays in the dialog while the operator tabs through it.
      for (let press = 0; press < 8; press += 1) {
        await page.keyboard.press("Tab");
        const inside = await dialog.evaluate((element) => element.contains(document.activeElement));
        expect(inside, `${LEDGER}: the focus stays in the dialog`).toBe(true);
      }
      await tabTo(page, dialog.getByTestId("ledger-accept"), LEDGER);
      await page.keyboard.press("Enter");
      await expect.poll(() => ledgerAccepts.length, { message: LEDGER, timeout: 15_000 }).toBe(1);
      expect((await kernel.readControls(0)).controls, LEDGER).toEqual([
        expect.objectContaining({ kind: "ledger.accept", data: { digest: "b81d07c" } }),
      ]);
      patch = {
        ...patch,
        ledger: { pending: null, repairs: 1 },
        controls: { handled_seq: 1, refused: [] },
      };
      kernel.writeStacks(stacks, patch);
      await expect(dialog, `${LEDGER}: the dialog closes`).toHaveCount(0, { timeout: 15_000 });
      expect(ledgerAccepts, `${LEDGER}: the server read one accept`).toEqual([201]);
    });

    await test.step("3. change the open cap in Steer with the keyboard and send the change: the kernel reads one settings.set", async () => {
      await tabTo(page, page.getByTestId("v3-open-steer"), SETTINGS);
      await page.keyboard.press("Enter");
      const settings = page.getByTestId("steer-settings");
      await expect(settings, SETTINGS).toBeVisible();
      await injectAxe(page);
      await expectNoWcagAaViolationsBothThemes(page, `${A11Y}: Steer`);
      const cap = settings.getByLabel("Open cap");
      await tabTo(page, cap, SETTINGS);
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.type("6");
      await tabTo(page, settings.getByRole("button", { name: "Change the settings" }), SETTINGS);
      await page.keyboard.press("Enter");
      await expect
        .poll(async () => (await kernel.readControls(1)).controls.length, { message: SETTINGS })
        .toBe(1);
      expect((await kernel.readControls(1)).controls, SETTINGS).toEqual([
        expect.objectContaining({ kind: "settings.set", data: { open_cap: 6 } }),
      ]);
    });
  });
});

// ── DCB-TC-020 ──

const SCREEN_NAMES = fs
  .readdirSync(SCREENS)
  .filter((file) => file.endsWith(".json"))
  .map((file) => file.slice(0, -".json".length))
  .sort();

// What the dialog of a screen shows once it has read its data: before that, the
// scan would miss its menus. A view shows a "Reading ..." line until then.
const DIALOG_LOADED: Partial<Record<string, (page: Page) => Promise<void>>> = {
  setup: async (page) => {
    await expect(page.getByRole("button", { name: "Confirm" })).toBeEnabled({ timeout: 20_000 });
    await expect(page.getByTestId("specbench-setup-agent-params")).toBeVisible({ timeout: 20_000 });
  },
  "relaunch-model": async (page) => {
    const dialog = page.getByRole("dialog", { name: "Start the host again" });
    await expect(dialog.getByRole("button", { name: "Start the host" })).toBeEnabled({
      timeout: 20_000,
    });
    await expect(dialog.getByTestId("relaunch-agent-params")).toBeVisible({ timeout: 20_000 });
  },
};

test.describe("DCB-TC-020 pass axe in each view and dialog in both themes", () => {
  // Each screen is a test, and all of them use one page: each opens its screen by
  // its path, and a new page for each would double their time.
  let page: Page;

  test.beforeAll(async ({ browser, request }) => {
    // The two dialogs offer a model and an effort only when an agent plugin runs
    // and has a consent, which the reset does not give or take away.
    await resetWithScenario(request, SCENARIO, NOW, { plugins: ["claude-code"] });
    const consent = await request.post("/api/plugins/claude-code/consent", {
      data: { acknowledgedCategories: [] },
    });
    expect(consent.status(), `${A11Y}: consent the agent plugin of the harness`).toBe(200);
    page = await browser.newPage();
  });

  test.afterAll(async () => {
    await page.close();
  });

  for (const screen of SCREEN_NAMES) {
    test(`DCB-TC-020 dcb_tc_020 the ${screen} screen has no violation of WCAG 2.1 AA in the dark and the light theme`, async () => {
      const res = await page.goto(screenFixturePath(screen));
      expect(res?.status(), `${A11Y}: the path of ${screen} loads`).toBe(200);
      await expect(page.getByTestId("screen-fixture-bench")).toBeVisible({ timeout: 20_000 });
      // The fixture, and then what the view reads: a timeline, a digest, the
      // steps of a case.
      await expect(page.getByText(/^Reading .+\.\.\.$/)).toHaveCount(0, { timeout: 20_000 });
      await DIALOG_LOADED[screen]?.(page);
      await injectAxe(page);
      await expectNoWcagAaViolationsBothThemes(page, `${A11Y}: the ${screen} screen`);
    });
  }
});
