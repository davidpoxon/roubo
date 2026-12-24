import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type APIRequestContext, type Page, type Response } from "@playwright/test";
import { checkDeliveryRecord, DELIVERY_RECORD_FILE } from "@roubo/shared/delivery-bench";
import { validateDeliveryControl } from "@roubo/shared/delivery-control-contract";
import type { DeliveryRecord } from "@roubo/shared/delivery-observation-contract";
import { clearCapturedArgv, readCapturedArgv } from "../agent-plugins/_support/argv-log.js";
import { registerFixtureProject, resetWithScenario } from "./_support/scenario.js";
import { KERNEL_SPEC_SLUG } from "./_support/scripted-kernel.js";
import { TC_006_PLAN } from "./_support/testbench-plan.js";

// DCB-TC-115: a delivery with the old contract, as before the kernel choice
// (DCB-WU-008), in the BUILT app. The operator sets up a Spec Bench in the
// Set up Spec Bench dialog with the default kernel, so the main session
// launches with the skill of the current kernel. A scripted stand-in for that
// kernel then writes the record of the old contract into the bench workspace,
// as the session does, and the operator confirms the plan, answers a decision
// and gives the final approval in the old views. Each control reaches the
// delivery in the shape of the old control contract, and the old views show
// the delivery as complete.
//
// The session runs the `claude-code` overlay (see playwright.config.ts): its
// stub CLI writes its argv, with the launch prompt as the last positional, to
// AGENT_ARGV_LOG_PATH. The stub idles, so the bench's session stays live and
// the scripted kernel needs no token: it writes only the record file.
//
// Each step runs in a labelled `test.step`, so a failure names the step that
// diverged and the owning slice.

const SCENARIO = "default";
const NOW = "2026-12-15T09:00:00.000Z";
const PROJECT_ID = "dcb-tc-115-old-contract";
const AGENT_PLUGIN_ID = "claude-code";
const SETUP = "DCB-WU-008 set-up and launch";
const OLD_VIEWS = "old delivery views";

const here = path.dirname(fileURLToPath(import.meta.url));
const OLD_RECORD = path.resolve(here, "../../shared/__fixtures__/delivery-record.json");

test.use({ viewport: { width: 1440, height: 900 } });

interface SessionEntry {
  id: string;
}

async function benchSessions(request: APIRequestContext, benchId: number): Promise<SessionEntry[]> {
  const res = await request.get(`/api/projects/${PROJECT_ID}/benches/${benchId}/terminals`);
  if (res.status() !== 200) return [];
  const body = (await res.json()) as unknown;
  return Array.isArray(body) ? (body as SessionEntry[]) : [];
}

interface SpecBenchRow {
  id: number;
  variant?: string;
  workspacePath: string;
  deliveryKernel?: string;
}

async function findSpecBench(request: APIRequestContext): Promise<SpecBenchRow | undefined> {
  const list = await request.get(`/api/projects/${PROJECT_ID}/benches`);
  if (list.status() !== 200) return undefined;
  const benches = (await list.json()) as SpecBenchRow[];
  return benches.find((b) => b.variant === "specbench");
}

let createdBenchId: number | undefined;

test.beforeEach(async ({ request }) => {
  createdBenchId = undefined;
  await resetWithScenario(request, SCENARIO, NOW, { plugins: ["claude-code"] });
  // The overlay must be consented, or no agent can run the session. Its
  // manifest declares no permission category.
  const consent = await request.post(`/api/plugins/${AGENT_PLUGIN_ID}/consent`, {
    data: { acknowledgedCategories: [] },
  });
  expect(consent.status(), "consent the claude-code overlay").toBe(200);
  clearCapturedArgv();
});

test.afterEach(async ({ request }) => {
  // The stub idles: end its session so it does not outlive the run.
  if (createdBenchId === undefined) return;
  for (const session of await benchSessions(request, createdBenchId)) {
    await request.delete(
      `/api/projects/${PROJECT_ID}/benches/${createdBenchId}/terminals/${session.id}`,
    );
  }
});

// The record of the old contract that the scripted kernel writes, from the
// record fixture: one unit with no branch (so the cross-check finds nothing
// to compare with GitHub), no gate, an open decision to confirm the plan and
// another open decision of the delivery.
function oldRecord(): DeliveryRecord {
  const base = JSON.parse(fs.readFileSync(OLD_RECORD, "utf8")) as DeliveryRecord;
  return {
    ...base,
    spec_slug: KERNEL_SPEC_SLUG,
    mode: { value: "attended", pending: null },
    review: { status: "none", unreviewed: [] },
    stack: { stacks: { A: ["A"] }, gates: [] },
    units: [
      {
        id: "A",
        title: "The only unit",
        status: "running",
        stack: "A",
        layer: 0,
        depends_on: [],
      },
    ],
    decisions: [
      {
        id: "decision-plan",
        question: "Confirm the plan and the budget?",
        options: ["confirm the plan", "revise the plan"],
        default: "confirm the plan",
        status: "open",
        raised_at: "2026-12-15T09:01:00Z",
      },
      {
        id: "decision-1",
        question: "Does the cache keep one file per unit or one per stack?",
        options: ["one file per unit", "one file per stack"],
        default: "one file per unit",
        status: "open",
        unit_id: "A",
        raised_at: "2026-12-15T09:05:00Z",
      },
    ],
    last_event_seq: 0,
  } as DeliveryRecord;
}

function decided(record: DeliveryRecord, id: string, chosen: string): DeliveryRecord {
  return {
    ...record,
    decisions: record.decisions.map((decision) =>
      decision.id === id
        ? ({
            ...decision,
            status: "decided",
            author: "operator",
            chosen,
            decided_at: new Date().toISOString(),
          } as DeliveryRecord["decisions"][number])
        : decision,
    ),
  };
}

// Writes a record as the kernel does: a whole file put in place, with the time
// of the write as its `updated_at`, so the bench folds it again.
function writeRecord(recordPath: string, record: DeliveryRecord): DeliveryRecord {
  const written = { ...record, updated_at: new Date().toISOString() };
  const checked = checkDeliveryRecord(written);
  expect(checked.ok, checked.ok ? "" : JSON.stringify(checked.error)).toBe(true);
  const temp = `${recordPath}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(written, null, 2)}\n`);
  fs.renameSync(temp, recordPath);
  return written;
}

// The status of a decision in the snapshot that the old views read.
async function decisionStatus(request: APIRequestContext, id: string): Promise<string> {
  const res = await request.get(
    `/api/projects/${PROJECT_ID}/benches/${String(createdBenchId)}/delivery`,
  );
  const body = (await res.json()) as {
    decisionsById?: Record<string, { status: string }>;
    code?: string;
  };
  return body.decisionsById?.[id]?.status ?? `no snapshot: ${body.code ?? res.status()}`;
}

// The control a press of the old views sent, checked against the old control
// contract.
async function controlOf(response: Response): Promise<Record<string, unknown>> {
  expect(response.status(), `${OLD_VIEWS}: the control is accepted`).toBe(202);
  const body = (await response.json()) as Record<string, unknown>;
  const checked = validateDeliveryControl(body);
  expect(checked.ok, checked.ok ? "" : checked.errors.join("; ")).toBe(true);
  return body;
}

async function answer(page: Page, decisionId: string, option: string) {
  // The pile shows one decision on top; a lower one is raised first.
  const raise = page.getByRole("button", { name: new RegExp(`^Raise decision .*${decisionId} `) });
  if ((await raise.count()) > 0) await raise.click();
  const sent = page.waitForResponse(
    (res) =>
      res.request().method() === "POST" &&
      res.url().endsWith(`/delivery/decisions/${decisionId}/answer`),
  );
  await page
    .getByRole("group", { name: `Options of ${decisionId}` })
    .getByRole("button", { name: new RegExp(`^${option}`) })
    .click();
  return controlOf(await sent);
}

test("DCB-TC-115 dcb_tc_115 deliver with the old contract as before", async ({ page, request }) => {
  test.setTimeout(120_000);
  await registerFixtureProject(request, {
    projectId: PROJECT_ID,
    gitInit: true,
    seedSpecs: [{ slug: KERNEL_SPEC_SLUG, testCases: TC_006_PLAN }],
  });

  let recordPath = "";
  let record: DeliveryRecord | undefined;

  await test.step("1. set up the bench with the default kernel", async () => {
    const res = await page.goto(`/projects/${PROJECT_ID}`);
    expect(res?.status()).toBe(200);
    await page.getByRole("button", { name: "Set up Spec Bench" }).click();
    // Scope to the set-up dialog by its name: the popover of a Select also
    // carries role="dialog", and while it fades out after the choice a bare
    // getByRole("dialog") matches both.
    const dialog = page.getByRole("dialog", { name: "Set up Spec Bench" });
    await dialog.getByRole("button", { name: /specification/i }).click();
    await page.getByRole("option", { name: new RegExp(`^${KERNEL_SPEC_SLUG} · `) }).click();
    await expect(
      dialog.getByRole("button", { name: /delivery kernel/i }),
      `${SETUP}: the kernel field shows the current kernel as its default`,
    ).toContainText("Current kernel · /product-dev:deliver-spec");
    await expect(dialog.getByRole("button", { name: "Confirm" })).toBeEnabled({ timeout: 20_000 });
    await dialog.getByRole("button", { name: "Confirm" }).click();
    await expect(dialog).toBeHidden({ timeout: 20_000 });

    let bench: SpecBenchRow | undefined;
    await expect
      .poll(
        async () => {
          bench = await findSpecBench(request);
          return bench !== undefined;
        },
        { message: `${SETUP}: the Spec Bench is created`, timeout: 20_000 },
      )
      .toBe(true);
    if (bench === undefined) throw new Error("no Spec Bench");
    createdBenchId = bench.id;
    expect(bench.deliveryKernel, `${SETUP}: the bench stores the current kernel`).toBe("current");

    // The session starts with the skill of the current kernel.
    await expect
      .poll(() => readCapturedArgv()?.at(-1) ?? null, {
        message: `${SETUP}: the session starts with its launch prompt`,
        timeout: 30_000,
      })
      .toMatch(
        new RegExp(
          `^Use the skill /product-dev:deliver-spec to deliver the spec ${KERNEL_SPEC_SLUG}\\.`,
        ),
      );

    const specFolder = path.join(bench.workspacePath, ".specifications", KERNEL_SPEC_SLUG);
    await expect
      .poll(() => fs.existsSync(specFolder), {
        message: `${SETUP}: the bench workspace holds the spec folder`,
        timeout: 20_000,
      })
      .toBe(true);
    recordPath = path.join(specFolder, DELIVERY_RECORD_FILE);
  });

  await test.step("2. the old views show the delivery", async () => {
    record = oldRecord();
    record = writeRecord(recordPath, record);
    await page.goto(`/projects/${PROJECT_ID}/benches/${String(createdBenchId)}`);
    await page.getByRole("tab", { name: "Delivery" }).click();
    await expect(
      page.getByTestId("delivery-tab-panel"),
      `${OLD_VIEWS}: the old Delivery tab shows the record of the old contract`,
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("v3-delivery-tab")).toHaveCount(0);
    await expect(page.getByTestId("delivery-slug")).toContainText(KERNEL_SPEC_SLUG);
  });

  await test.step("3. confirm the plan in the old views", async () => {
    await page.getByRole("button", { name: "Open the decision pile" }).click();
    const control = await answer(page, "decision-plan", "confirm the plan");
    expect(control).toMatchObject({
      kind: "decision-answer",
      target_id: "decision-plan",
      body: { option: "confirm the plan" },
    });
    // The kernel applies the answer, and the record shows it.
    record = decided(record as DeliveryRecord, "decision-plan", "confirm the plan");
    record = writeRecord(recordPath, record);
    await expect
      .poll(() => decisionStatus(request, "decision-plan"), {
        message: `${OLD_VIEWS}: the bench reads the applied answer from the record`,
        timeout: 20_000,
      })
      .toBe("decided");
  });

  await test.step("4. answer a decision in the old views", async () => {
    const control = await answer(page, "decision-1", "one file per stack");
    expect(control).toMatchObject({
      kind: "decision-answer",
      target_id: "decision-1",
      body: { option: "one file per stack" },
    });
    record = decided(record as DeliveryRecord, "decision-1", "one file per stack");
    record = writeRecord(recordPath, record);
  });

  await test.step("5. give the final approval in the old views", async () => {
    await page
      .getByRole("navigation", { name: "Breadcrumb" })
      .getByRole("button", {
        name: "Delivery",
      })
      .click();
    await page.getByRole("button", { name: "Cost, health and controls" }).click();
    const approve = page
      .getByTestId("delivery-lifecycle-controls")
      .getByRole("button", { name: "Approve" });
    await expect(approve, `${OLD_VIEWS}: Approve is open`).toBeEnabled({ timeout: 20_000 });
    const sent = page.waitForResponse(
      (res) => res.request().method() === "POST" && res.url().endsWith("/delivery/approve"),
    );
    await approve.click();
    const control = await controlOf(await sent);
    expect(control).toMatchObject({ kind: "approval" });
  });

  await test.step("6. the old views show the delivery as complete", async () => {
    // The kernel applies the approval and ends the delivery.
    record = writeRecord(recordPath, {
      ...(record as DeliveryRecord),
      units: (record as DeliveryRecord).units.map((unit) => ({ ...unit, status: "done" })),
      lifecycle: {
        ...(record as DeliveryRecord).lifecycle,
        state: "complete",
        ended_at: new Date().toISOString(),
      },
    } as DeliveryRecord);
    // An open tab reads the record again every 5 seconds, and a DOM test holds that
    // (DeliveryTabPanel.test.tsx), so this one loads the page again.
    await page.reload();
    await page.getByRole("button", { name: "Cost, health and controls" }).click();
    const lifecycle = page.getByTestId("delivery-lifecycle");
    await expect(lifecycle, `${OLD_VIEWS}: the cost view shows the state`).toBeVisible();
    await expect(lifecycle, `${OLD_VIEWS}: the delivery shows as complete`).toHaveText("complete");
    await expect(page.getByTestId("v3-delivery-tab")).toHaveCount(0);
  });
});
