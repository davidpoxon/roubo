import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { clearCapturedArgv, readCapturedArgv } from "../agent-plugins/_support/argv-log.js";
import { consentAgent, waitForAvailableAgents } from "../agent-plugins/_support/agent-env.js";
import { loadAppShell, resetWithScenario } from "./_support/scenario.js";
import {
  ScriptedKernel,
  createScriptedBench,
  scriptedLayer,
  waitSince,
  type ScriptedBench,
  type ScriptedStack,
} from "./_support/scripted-kernel.js";

// The merge of a layer on the forge, in the BUILT app (DCB-WU-029).
//
// DCB-TC-121 is the authoritative `e2e_flow` journey of the merge: a scripted
// kernel writes the record of a delivery of contract 3.0.0 into a real Spec
// Bench, the layer of WU-002 can merge, and the button "Merge on GitHub"
// opens its pull request. Roubo runs no merge command: the press writes no
// control and starts no process. The merge shows once the kernel records it.
//
// The fake opener of outside links: each request of the browser to the forge
// goes to a route of the test, which records its URL and answers with a page
// of its own, so the journey reaches no real forge. The new page that the
// link opens is closed once it loads. The fake program that counts each
// process start is the agent stub of the harness (see playwright.config.ts),
// which writes its argv on each start: the bench attaches to the delivery, so
// no session starts unless the bench starts one.
//
// Each step runs in a labelled `test.step`, so a failure names the step that
// diverged, the expected and the actual value at it, and the owning slice.

const SCENARIO = "default";
const NOW = "2026-12-15T09:00:00.000Z";
const MERGE = "DCB-WU-029 merge on the forge";
const PR_URL = "https://github.com/demo/roubo/pull/412";
const BUTTON = "Merge on GitHub: WU-002, opens in the browser";
// The button of the strip item names its unit inside the text.
const STRIP_BUTTON = "Merge WU-002 on GitHub, opens in the browser";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ request }) => {
  // The agent must be able to start, or the check for 0 starts could not fail.
  await resetWithScenario(request, SCENARIO, NOW, { plugins: ["claude-code"] });
  await consentAgent(request, "claude-code");
  await waitForAvailableAgents(request, ["claude-code"]);
  clearCapturedArgv();
});

function layer(page: Page, unit: string): Locator {
  return page.locator(`[data-testid="stack-layer"][data-unit="${unit}"]`);
}

async function benchSessions(request: APIRequestContext, bench: ScriptedBench): Promise<unknown[]> {
  const res = await request.get(
    `/api/projects/${bench.projectId}/benches/${bench.benchId}/terminals`,
  );
  if (res.status() !== 200) return [];
  const body = (await res.json()) as unknown;
  return Array.isArray(body) ? body : [];
}

function wu002Ready(): ScriptedStack["layers"][number] {
  return scriptedLayer("WU-002", "ready", {
    pr: { number: 412, url: PR_URL },
    head: "a1b2c3d4e5",
    checks: "passed",
    wait: waitSince("operator_merge", 12),
    owed: { kind: "merge", by: "operator", round: 0, limit: 3 },
    forge: {
      merge_state: "clean",
      draft: false,
      required: [
        { name: "test", source: "check_run", result: "passed" },
        { name: "lint", source: "check_run", result: "passed" },
        { name: "DCO", source: "status", result: "passed" },
      ],
    },
  });
}

function stacksWith(wu002: ScriptedStack["layers"][number]): ScriptedStack[] {
  return [
    {
      id: "s1",
      layers: [wu002, scriptedLayer("WU-003", "open", { base: "WU-002" })],
    },
  ];
}

test("DCB-TC-121 dcb_tc_121 merge a layer on the forge from the button of the bench", async ({
  page,
  request,
}) => {
  const bench = await createScriptedBench(request, "dcb-tc-121-merge");
  const kernel = new ScriptedKernel(bench, request);
  kernel.writeStacks(stacksWith(wu002Ready()));

  // The fake opener of outside links and the fake forge.
  const opened: string[] = [];
  const forgeCalls: string[] = [];
  await page.context().route(/^https:\/\/(api\.)?github\.com\//, async (route) => {
    const req = route.request();
    if (new URL(req.url()).hostname === "api.github.com") {
      forgeCalls.push(`${req.method()} ${req.url()}`);
    } else if (req.isNavigationRequest()) {
      opened.push(req.url());
    }
    await route.fulfill({ status: 200, contentType: "text/html", body: "<p>fake forge</p>" });
  });
  page.context().on("page", (popup) => {
    void popup
      .waitForLoadState()
      .then(() => popup.close())
      .catch(() => undefined);
  });
  const controlsBefore = await kernel.readControls(0);

  await test.step("1. open the Delivery tab: WU-002 shows the button, its forge facts and the wait for the merge", async () => {
    await loadAppShell(page);
    const res = await page.goto(`/projects/${bench.projectId}/benches/${bench.benchId}`);
    expect(res?.status()).toBe(200);
    await page.getByRole("tab", { name: "Delivery" }).click();
    await expect(page.getByTestId("v3-delivery-tab"), `${MERGE}: the v3 tab shows`).toBeVisible({
      timeout: 20_000,
    });
    const wu002 = layer(page, "WU-002");
    await expect(
      wu002.getByRole("link", { name: BUTTON }),
      `${MERGE}: the layer has the button`,
    ).toHaveText(/^Merge on GitHub/);
    const forge = wu002.getByTestId("layer-forge");
    await expect(forge, `${MERGE}: the layer shows the merge state`).toContainText("clean");
    await expect(forge, `${MERGE}: the layer shows the draft flag`).toContainText("no draft");
    await expect(forge, `${MERGE}: the layer shows the short head`).toContainText("a1b2c3d");
    await expect(forge.getByTestId("forge-context"), MERGE).toHaveText([
      "✓ test passed",
      "✓ lint passed",
      "✓ DCO passed",
    ]);
    await expect(
      page.locator('[data-region="needs-you"]').getByRole("link", { name: STRIP_BUTTON }),
      `${MERGE}: the strip has the button`,
    ).toHaveText(/^Merge WU-002 on GitHub/);
    await expect(
      wu002.getByTestId("layer-merge-wait"),
      `${MERGE}: the layer shows the wait for the merge with its age`,
    ).toHaveText(/^Waits for the merge · 1[23] min$/);
  });

  await test.step("2. press the button of WU-002: the opener has its URL, and no control and no process start", async () => {
    await layer(page, "WU-002").getByRole("link", { name: BUTTON }).click();
    await expect
      .poll(() => opened, { message: `${MERGE}: the opener has one URL`, timeout: 15_000 })
      .toEqual([PR_URL]);
    const controlsAfter = await kernel.readControls(0);
    expect(controlsAfter.controls, `${MERGE}: the control store has no new control`).toEqual(
      controlsBefore.controls,
    );
    expect(controlsAfter.latestSeq, MERGE).toBe(controlsBefore.latestSeq);
    expect(readCapturedArgv(), `${MERGE}: the fake program has 0 starts`).toBeNull();
    expect(await benchSessions(request, bench), `${MERGE}: no session runs`).toEqual([]);
    expect(forgeCalls, `${MERGE}: the bench makes no call to the forge`).toEqual([]);
  });

  await test.step("3. the kernel records WU-002 as merged: the trunk shows it, and the board has no button and no wait for it", async () => {
    kernel.writeStacks(stacksWith(scriptedLayer("WU-002", "merged")));
    const trunk = page.getByTestId("board-trunk");
    await expect(trunk, `${MERGE}: the trunk shows WU-002 as merged`).toHaveAttribute(
      "data-merged",
      "WU-002",
      { timeout: 15_000 },
    );
    await expect(layer(page, "WU-002"), MERGE).toHaveCount(0);
    const board = page.locator('[data-region="stack-board"]');
    await expect(board.getByRole("link", { name: BUTTON }), MERGE).toHaveCount(0);
    await expect(board.getByText("Waits for the merge"), MERGE).toHaveCount(0);
    await expect(
      page.locator('[data-region="needs-you"]').getByTestId("merge-button"),
      `${MERGE}: the strip has no button`,
    ).toHaveCount(0);
    expect(opened, `${MERGE}: the opener has no other URL`).toEqual([PR_URL]);
    expect(readCapturedArgv(), `${MERGE}: the fake program has 0 starts`).toBeNull();
  });
});
