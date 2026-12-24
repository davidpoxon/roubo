import fs from "node:fs";
import path from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { DELIVERY_RECORD_FILE } from "@roubo/shared/delivery-bench";
import { parseDeliveryV3Record, type DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { clearCapturedArgv, readCapturedArgv } from "../agent-plugins/_support/argv-log.js";
import { registerFixtureProject, resetWithScenario } from "./_support/scenario.js";
import { KERNEL_SPEC_SLUG, screenFixtureRecord } from "./_support/scripted-kernel.js";
import { TC_006_PLAN } from "./_support/testbench-plan.js";

// DCB-TC-109: set up a delivery on the new delivery core with a model and an
// effort, in the BUILT app (DCB-WU-008, DCB-WU-009). The operator sets up a
// Spec Bench in the Set up Spec Bench dialog with the new core, the model B
// and the effort high. The main session starts with that model and effort,
// and its launch prompt names the skill of the new core. A scripted stand-in
// for that kernel then writes the first record of contract 3.0.0 into the
// bench workspace, as the session does, and the Delivery tab shows the plan
// confirmation.
//
// The session runs the `claude-code` overlay (see playwright.config.ts): its
// stub CLI writes its argv, with the launch prompt as the last positional, to
// AGENT_ARGV_LOG_PATH. The overlay declares the model and the effort in its
// configSchema, so the dialog offers them. The stub idles, so the bench's
// session stays live and the scripted kernel needs no token: it writes only
// the record file.

const SCENARIO = "default";
const NOW = "2026-12-15T09:00:00.000Z";
const PROJECT_ID = "dcb-tc-109-new-core";
const AGENT_PLUGIN_ID = "claude-code";
const SETUP = "DCB-WU-008 set-up and launch";
const PLAN = "DCB-WU-009 plan confirmation";

test.use({ viewport: { width: 1440, height: 900 } });

interface SessionEntry {
  id: string;
  status?: string;
}

interface SpecBenchRow {
  id: number;
  variant?: string;
  workspacePath: string;
  deliveryKernel?: string;
  deliveryAgentParams?: { model?: string; effort?: string };
}

async function benchSessions(request: APIRequestContext, benchId: number): Promise<SessionEntry[]> {
  const res = await request.get(`/api/projects/${PROJECT_ID}/benches/${benchId}/terminals`);
  if (res.status() !== 200) return [];
  const body = (await res.json()) as unknown;
  return Array.isArray(body) ? (body as SessionEntry[]) : [];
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

// The first record that the new core writes: the record of the `plan` screen
// fixture, for the spec of the bench, as it waits for the confirmation.
function firstRecord(): DeliveryV3Record {
  const read = parseDeliveryV3Record(screenFixtureRecord("plan"));
  if (!read.ok) throw new Error(read.errors.join("; "));
  const now = new Date().toISOString();
  return {
    ...read.data,
    spec_slug: KERNEL_SPEC_SLUG,
    seq: 1,
    updated_at: now,
    host: { ...read.data.host, run_seen_at: now },
  };
}

test("DCB-TC-109 dcb_tc_109 set up a delivery on the new core with a model and an effort", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  await registerFixtureProject(request, {
    projectId: PROJECT_ID,
    gitInit: true,
    seedSpecs: [{ slug: KERNEL_SPEC_SLUG, testCases: TC_006_PLAN }],
  });

  let recordPath = "";

  await test.step("1. open the set-up dialog: the kernel, the model and the effort show their defaults", async () => {
    const res = await page.goto(`/projects/${PROJECT_ID}`);
    expect(res?.status()).toBe(200);
    await page.getByRole("button", { name: "Set up Spec Bench" }).click();
    const dialog = page.getByRole("dialog", { name: "Set up Spec Bench" });
    await dialog.getByRole("button", { name: /specification/i }).click();
    await page.getByRole("option", { name: new RegExp(`^${KERNEL_SPEC_SLUG} · `) }).click();
    await expect(
      dialog.getByRole("button", { name: /delivery kernel/i }),
      `${SETUP}: the kernel field has the current kernel as its default`,
    ).toContainText("Current kernel · /product-dev:deliver-spec");
    const params = dialog.getByTestId("specbench-setup-agent-params");
    await expect(params, `${SETUP}: the agent declares a model and an effort`).toBeVisible({
      timeout: 20_000,
    });
    await expect(
      params.getByRole("button", { name: /\bModel$/ }),
      `${SETUP}: the model shows the value of the project or of Roubo`,
    ).toContainText(/(Project|Roubo) setting · |Agent default/);
    await expect(
      params.getByRole("button", { name: /\bEffort$/ }),
      `${SETUP}: the effort shows the value of the project or of Roubo`,
    ).toContainText(/(Project|Roubo) setting · |Agent default/);
  });

  await test.step("2. choose the new core, the model B and the effort high, and confirm", async () => {
    const dialog = page.getByRole("dialog", { name: "Set up Spec Bench" });
    await dialog.getByRole("button", { name: /delivery kernel/i }).click();
    await page.getByRole("option", { name: /^New delivery core/ }).click();
    const params = dialog.getByTestId("specbench-setup-agent-params");
    await params.getByRole("button", { name: /\bModel$/ }).click();
    await page.getByRole("option", { name: "Sonnet", exact: true }).click();
    await params.getByRole("button", { name: /\bEffort$/ }).click();
    await page.getByRole("option", { name: "High", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "Confirm" })).toBeEnabled({ timeout: 20_000 });
    await dialog.getByRole("button", { name: "Confirm" }).click();
    await expect(page.getByRole("dialog", { name: "Set up Spec Bench" })).toBeHidden({
      timeout: 20_000,
    });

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
    expect(bench.deliveryKernel, `${SETUP}: the bench stores the new core`).toBe("next");

    // Roubo starts one session, with the model B and the effort high, and its
    // launch prompt names the skill of the new core.
    await expect
      .poll(() => readCapturedArgv()?.at(-1) ?? null, {
        message: `${SETUP}: the session starts with its launch prompt`,
        timeout: 30_000,
      })
      .toMatch(
        new RegExp(
          `^Use the skill /product-dev:deliver-next to deliver the spec ${KERNEL_SPEC_SLUG}\\.`,
        ),
      );
    const argv = readCapturedArgv() ?? [];
    const flag = (name: string) => argv[argv.indexOf(name) + 1];
    expect(argv, `${SETUP}: the session runs the model B`).toContain("--model");
    expect(flag("--model")).toBe("sonnet");
    expect(argv, `${SETUP}: the session runs the effort high`).toContain("--effort");
    expect(flag("--effort")).toBe("high");
    // A session that an earlier run ended stays in the list as ended.
    const live = (await benchSessions(request, bench.id)).filter((s) => s.status === "live");
    expect(live, `${SETUP}: one live session`).toHaveLength(1);

    const specFolder = path.join(bench.workspacePath, ".specifications", KERNEL_SPEC_SLUG);
    await expect
      .poll(() => fs.existsSync(specFolder), {
        message: `${SETUP}: the bench workspace holds the spec folder`,
        timeout: 20_000,
      })
      .toBe(true);
    recordPath = path.join(specFolder, DELIVERY_RECORD_FILE);
  });

  await test.step("3. the kernel writes the first record of contract 3.0.0: the tab shows the plan confirmation", async () => {
    const temp = `${recordPath}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(firstRecord(), null, 2)}\n`);
    fs.renameSync(temp, recordPath);
    await page.goto(`/projects/${PROJECT_ID}/benches/${String(createdBenchId)}`);
    await page.getByRole("tab", { name: "Delivery" }).click();
    await expect(page.getByTestId("v3-delivery-tab"), PLAN).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("plan-confirmation"), PLAN).toBeVisible();
    await expect(page.getByTestId("plan-confirm"), PLAN).toBeVisible();
  });
});
