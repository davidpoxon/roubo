import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { DELIVERY_RECORD_FILE } from "@roubo/shared/delivery-bench";
import type { Bench } from "@roubo/shared";
import { clearCapturedArgv, readCapturedArgv } from "../agent-plugins/_support/argv-log.js";
import { registerFixtureProject, resetWithScenario } from "./_support/scenario.js";
import {
  KERNEL_SPEC_SLUG,
  ScriptedKernel,
  type ScriptedStack,
} from "./_support/scripted-kernel.js";
import { v3Layer } from "../../shared/test/delivery-v3.js";
import { TC_006_PLAN } from "./_support/testbench-plan.js";
import { findSpecBench, destroyAllSessions, liveSessions } from "./_support/benches.js";
import { selectDeliveryTab } from "./_support/delivery-page.js";

// DCP-TC-089: set up, start and relaunch a delivery with no choice of a
// kernel, in the BUILT app. The operator sets up a Spec Bench in the dialog,
// which has no field for a kernel. A scripted stand-in for the kernel writes
// the first record, the session ends, and the operator starts the host again
// from the bench. Each launch prompt names /product-dev:deliver-spec.

const PROJECT_ID = "dcp-tc-089-one-kernel";
const AGENT_PLUGIN_ID = "claude-code";
const SKILL = "Use the skill /product-dev:deliver-spec";

test.use({ viewport: { width: 1440, height: 900 } });

let benchId: number | undefined;

test.beforeEach(async ({ request }) => {
  benchId = undefined;
  await resetWithScenario(request, "default", "2026-12-15T09:00:00.000Z", {
    plugins: [AGENT_PLUGIN_ID],
  });
  const consent = await request.post(`/api/plugins/${AGENT_PLUGIN_ID}/consent`, {
    data: { acknowledgedCategories: [] },
  });
  expect(consent.status(), "consent the claude-code overlay").toBe(200);
  clearCapturedArgv();
});

test.afterEach(async ({ request }) => {
  // The stub idles: end its sessions so they do not outlive the run.
  if (benchId === undefined) return;
  await destroyAllSessions(request, { projectId: PROJECT_ID, benchId });
});

test("DCP-TC-089 set up, start and relaunch a delivery with no choice of a kernel", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  await registerFixtureProject(request, {
    projectId: PROJECT_ID,
    gitInit: true,
    seedSpecs: [{ slug: KERNEL_SPEC_SLUG, testCases: TC_006_PLAN }],
  });
  const dialog = page.getByRole("dialog", { name: "Set up Spec Bench" });
  const prompts: string[] = [];
  let bench: Bench | undefined;

  await test.step("1. open the set-up dialog: it has no field Delivery kernel", async () => {
    await page.goto(`/projects/${PROJECT_ID}`);
    await page.getByRole("button", { name: "Set up Spec Bench" }).click();
    await dialog.getByRole("button", { name: /specification/i }).click();
    await page.getByRole("option", { name: new RegExp(`^${KERNEL_SPEC_SLUG} · `) }).click();
    for (const name of [/Specification$/, /Delivery agent$/, /\bModel$/, /\bEffort$/]) {
      await expect(dialog.getByRole("button", { name })).toBeVisible({ timeout: 20_000 });
    }
    await expect(dialog.getByRole("radiogroup", { name: "Decisions" })).toBeVisible();
    await expect(dialog.getByText(/Delivery kernel/i)).toHaveCount(0);
  });

  await test.step("2. choose a specification and confirm: one session starts", async () => {
    await dialog.getByRole("button", { name: "Confirm" }).click();
    await expect(dialog).toBeHidden({ timeout: 20_000 });
    await expect
      .poll(async () => (bench = await findSpecBench(request, PROJECT_ID)) !== undefined, {
        timeout: 20_000,
      })
      .toBe(true);
    benchId = bench?.id;
    await expect
      .poll(() => readCapturedArgv()?.at(-1) ?? "", { timeout: 30_000 })
      .toContain(`${SKILL} to deliver the spec ${KERNEL_SPEC_SLUG}.`);
    prompts.push(readCapturedArgv()?.at(-1) ?? "");
    expect(
      await liveSessions(request, { projectId: PROJECT_ID, benchId: benchId ?? -1 }),
    ).toHaveLength(1);
  });

  await test.step("3. the kernel writes the first record, the session ends, and the bench relaunches it", async () => {
    if (bench === undefined) throw new Error("no bench");
    const ref = { projectId: PROJECT_ID, benchId: bench.id };
    const specFolder = path.join(bench.workspacePath, ".specifications", KERNEL_SPEC_SLUG);
    await expect.poll(() => fs.existsSync(specFolder), { timeout: 20_000 }).toBe(true);
    for (const session of await liveSessions(request, ref)) {
      const ended = await request.delete(
        `/api/projects/${PROJECT_ID}/benches/${bench.id}/terminals/${session.id}`,
      );
      expect(ended.ok(), "the session ends").toBe(true);
    }
    await expect
      .poll(async () => (await liveSessions(request, ref)).length, { timeout: 20_000 })
      .toBe(0);
    clearCapturedArgv();

    const kernel = new ScriptedKernel(
      { ...ref, recordPath: path.join(specFolder, DELIVERY_RECORD_FILE) },
      request,
    );
    const stacks: ScriptedStack[] = [{ id: "s1", layers: [v3Layer("WU-001", "open")] }];
    const record = kernel.recordOf(stacks);
    // The last beat of the host is old, so the bench says that it stopped.
    record.host = {
      ...record.host,
      yield: null,
      run_seen_at: new Date(Date.now() - 121_000).toISOString(),
    };
    kernel.write(record);

    await selectDeliveryTab(page, ref);
    await page
      .locator('[data-testid="needs-you-item"][data-kind="stopped"]')
      .getByRole("button", { name: "Start the host again" })
      .click({ timeout: 20_000 });
    await expect
      .poll(() => readCapturedArgv()?.at(-1) ?? "", { timeout: 30_000 })
      .toContain(`${SKILL} to resume the delivery ${record.delivery_id}`);
    prompts.push(readCapturedArgv()?.at(-1) ?? "");
    expect(prompts.filter((prompt) => prompt.includes("/product-dev:deliver-next"))).toEqual([]);
  });
});
