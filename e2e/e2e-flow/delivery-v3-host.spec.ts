import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { DELIVERY_RECORD_FILE } from "@roubo/shared/delivery-bench";
import { clearCapturedArgv, readCapturedArgv } from "../agent-plugins/_support/argv-log.js";
import { loadAppShell, registerFixtureProject, resetWithScenario } from "./_support/scenario.js";
import {
  KERNEL_SPEC_SLUG,
  ScriptedKernel,
  scriptedLayer,
  screenFixturePath,
  type ScriptedBench,
  type ScriptedStack,
} from "./_support/scripted-kernel.js";
import { TC_006_PLAN } from "./_support/testbench-plan.js";

// The host session of a delivery of contract 3 and its relaunch, in the BUILT
// app (DCB-WU-011).
//
// DCB-TC-097 is the authoritative `e2e_flow` journey of the relaunch: a Spec
// Bench launches its host session with the new core, the session ends, and a
// scripted stand-in for the kernel writes a record whose last beat is 121
// seconds old. The line "Main session" and the strip show the stopped host,
// the relaunch starts one session that names /product-dev:deliver-next, and a
// new beat shows a live session.
//
// The session runs the `claude-code` overlay (see playwright.config.ts): its
// stub CLI writes its argv, with the launch prompt as the last positional, to
// AGENT_ARGV_LOG_PATH. The stub idles, so the session stays live until the
// spec ends it.
//
// The screens `host-stopped`, `relaunch`, `relaunch-model` and
// `session-outside` open from their fixture files (DCB-WU-028), and their
// regions are checked in order, each screen apart from the others.
//
// Each step of the journey runs in a labelled `test.step`, so a failure names
// the step that diverged and the owning slice.

const SCENARIO = "default";
const NOW = "2026-12-15T09:00:00.000Z";
const PROJECT_ID = "dcb-tc-097-relaunch";
const AGENT_PLUGIN_ID = "claude-code";
const HOST = "DCB-WU-011 host session";
const FIXTURES = "DCB-WU-011 screen fixtures";

test.use({ viewport: { width: 1440, height: 900 } });

interface SessionEntry {
  id: string;
  status?: string;
}

async function benchSessions(
  request: APIRequestContext,
  projectId: string,
  benchId: number,
): Promise<SessionEntry[]> {
  const res = await request.get(`/api/projects/${projectId}/benches/${benchId}/terminals`);
  if (res.status() !== 200) return [];
  const body = (await res.json()) as unknown;
  return Array.isArray(body) ? (body as SessionEntry[]) : [];
}

async function liveSessions(
  request: APIRequestContext,
  projectId: string,
  benchId: number,
): Promise<SessionEntry[]> {
  return (await benchSessions(request, projectId, benchId)).filter(
    (session) => session.status === "live",
  );
}

/** The regions of the page, in the order of the document. */
async function regionsOf(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll("[data-region]")].map(
      (element) => element.getAttribute("data-region") ?? "",
    ),
  );
}

/** The column of each region: 1 for the left column, 2 for the rail beside the board. */
async function columnsOf(page: Page, regions: string[]): Promise<Record<string, number>> {
  const boxes = await Promise.all(
    regions.map(async (region) => {
      const box = await page.locator(`[data-region="${region}"]`).first().boundingBox();
      return [region, box] as const;
    }),
  );
  const board = boxes.find(([region]) => region === "stack-board")?.[1];
  const columns: Record<string, number> = {};
  for (const [region, box] of boxes) {
    if (box === null) throw new Error(`no box for ${region}`);
    // The rail starts to the right of the board; each other region starts at
    // its left.
    columns[region] =
      board !== undefined && board !== null && box.x >= board.x + board.width ? 2 : 1;
  }
  return columns;
}

async function openScreen(page: Page, screen: string): Promise<void> {
  const res = await page.goto(screenFixturePath(screen));
  expect(res?.status(), `${FIXTURES}: the path of ${screen} loads`).toBe(200);
}

// The regions of the host-stopped screen: a relaunch dialog stands over them.
const STOPPED_HOME = ["sidebar", "header", "main-session", "needs-you", "stack-board", "rail"];

// What marks each screen that a host screen stays apart from.
async function expectNoOtherScreen(page: Page, screen: string, except: string[] = []) {
  const markers: Record<string, Locator> = {
    "plan-changed": page.locator('[data-region="plan"]'),
    relaunch: page.getByText("A session of this delivery is still open"),
    "relaunch-model": page.getByRole("dialog", { name: "Start the host again" }),
    "session-long": page.locator('[data-region="main-session"][data-state="long"]'),
    "session-outside": page.getByTestId("session-outside"),
    "host-stopped": page.locator('[data-region="main-session"][data-host="stopped"]'),
    nothing: page.getByTestId("needs-you-nothing"),
    "no-delivery": page.getByTestId("delivery-none"),
    version: page.getByTestId("delivery-version-message"),
  };
  for (const [other, marker] of Object.entries(markers)) {
    if (other === screen || except.includes(other)) continue;
    await expect(marker, `${FIXTURES}: the ${screen} screen holds no ${other} screen`).toHaveCount(
      0,
    );
  }
}

test.describe("the screens of the host session", () => {
  test("the host-stopped screen shows the sidebar, the header, the main session, the strip and the board in column 1, and the rail in column 2", async ({
    page,
  }) => {
    await openScreen(page, "host-stopped");
    await expect(page.getByTestId("v3-delivery-tab")).toBeVisible({ timeout: 20_000 });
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
    await expect(page.getByTestId("session-state")).toHaveText("Stopped");
    await expect(page.getByTestId("v3-header-phase")).toHaveText("host stopped");
    await expect(page.locator('[data-testid="needs-you-item"][data-kind="stopped"]')).toContainText(
      "The host session stopped",
    );
    await expectNoOtherScreen(page, "host-stopped");
  });

  test("the session-outside screen shows the sidebar, the header, the main session, the strip and the board in column 1, and the rail in column 2", async ({
    page,
  }) => {
    await openScreen(page, "session-outside");
    await expect(page.getByTestId("v3-delivery-tab")).toBeVisible({ timeout: 20_000 });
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
    const line = page.locator('[data-region="main-session"]');
    await expect(line.getByTestId("session-outside")).toHaveText("runs outside Roubo");
    await expect(line.getByRole("button")).toHaveCount(0);
    await expectNoOtherScreen(page, "session-outside");
  });

  test("the relaunch screen shows the dialog of a live session over the board of the stopped host", async ({
    page,
  }) => {
    await openScreen(page, "relaunch");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible({ timeout: 20_000 });
    await expect(dialog).toContainText("A session of this delivery is still open");
    await expect(dialog.getByRole("button", { name: "Open the terminal" })).toBeVisible();
    expect(await regionsOf(page)).toEqual([...STOPPED_HOME, "dialog"]);
    // The dialog stands over the host-stopped screen, so that one shows too.
    await expectNoOtherScreen(page, "relaunch", ["host-stopped"]);
  });

  test("the relaunch-model screen shows the dialog of the model over the board of the stopped host", async ({
    page,
  }) => {
    await openScreen(page, "relaunch-model");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible({ timeout: 20_000 });
    await expect(dialog).toContainText("Start the host again");
    await expect(dialog.getByRole("button", { name: "Start the host" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: /kernel/i })).toHaveCount(0);
    expect(await regionsOf(page)).toEqual([...STOPPED_HOME, "dialog"]);
    await expectNoOtherScreen(page, "relaunch-model", ["host-stopped"]);
  });

  test("the other screens hold no host-stopped and no session-outside screen", async ({ page }) => {
    // What shows once each screen is drawn. The two relaunch screens are not
    // here: their dialog stands over the host-stopped screen.
    const drawn: Record<string, Locator> = {
      "plan-changed": page.locator('[data-region="plan"]'),
      "session-long": page.locator('[data-region="main-session"][data-state="long"]'),
      nothing: page.getByTestId("needs-you-nothing"),
      "no-delivery": page.getByTestId("delivery-none"),
      version: page.getByTestId("delivery-version-message"),
    };
    for (const [screen, ready] of Object.entries(drawn)) {
      await openScreen(page, screen);
      await expect(ready.first(), `${FIXTURES}: the ${screen} screen shows`).toBeVisible({
        timeout: 20_000,
      });
      await expect(
        page.locator('[data-region="main-session"][data-host="stopped"]'),
        `${FIXTURES}: the ${screen} screen holds no host-stopped screen`,
      ).toHaveCount(0);
      await expect(
        page.getByTestId("session-outside"),
        `${FIXTURES}: the ${screen} screen holds no session-outside screen`,
      ).toHaveCount(0);
    }
  });
});

test.describe("DCB-TC-097 the relaunch of a stopped host", () => {
  let benchId: number | undefined;

  test.beforeEach(async ({ request }) => {
    benchId = undefined;
    await resetWithScenario(request, SCENARIO, NOW);
    // The overlay must be consented, or no agent can run the session. Its
    // manifest declares no permission category.
    const consent = await request.post(`/api/plugins/${AGENT_PLUGIN_ID}/consent`, {
      data: { acknowledgedCategories: [] },
    });
    expect(consent.status(), "consent the claude-code overlay").toBe(200);
    clearCapturedArgv();
  });

  test.afterEach(async ({ request }) => {
    // The stub idles: end its sessions so they do not outlive the run.
    if (benchId === undefined) return;
    for (const session of await benchSessions(request, PROJECT_ID, benchId)) {
      await request.delete(
        `/api/projects/${PROJECT_ID}/benches/${benchId}/terminals/${session.id}`,
      );
    }
  });

  test("DCB-TC-097 dcb_tc_097 start a stopped host again from the bench", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    let bench: ScriptedBench | undefined;
    let kernel: ScriptedKernel | undefined;
    let deliveryId = "";
    const stacks: ScriptedStack[] = [
      {
        id: "s1",
        layers: [
          scriptedLayer("WU-001", "open"),
          scriptedLayer("WU-002", "planned", { base: "WU-001" }),
        ],
      },
    ];

    await test.step("precondition: the host session in Roubo ended, and the last beat is 121 seconds old", async () => {
      await registerFixtureProject(request, {
        projectId: PROJECT_ID,
        gitInit: true,
        seedSpecs: [{ slug: KERNEL_SPEC_SLUG, testCases: TC_006_PLAN }],
      });
      const created = await request.post(`/api/projects/${PROJECT_ID}/benches`, {
        data: {
          variant: "specbench",
          focusedSpecPath: `.specifications/${KERNEL_SPEC_SLUG}`,
          delivery: { mode: "launch", kernel: "next", agentPluginId: AGENT_PLUGIN_ID },
        },
      });
      expect(created.status(), `${HOST}: create the Spec Bench`).toBe(201);
      const body = (await created.json()) as { id: number; workspacePath: string };
      benchId = body.id;
      const specFolder = path.join(body.workspacePath, ".specifications", KERNEL_SPEC_SLUG);
      await expect
        .poll(() => fs.existsSync(specFolder), {
          message: `${HOST}: the bench workspace holds the spec folder`,
          timeout: 20_000,
        })
        .toBe(true);
      bench = {
        projectId: PROJECT_ID,
        benchId: body.id,
        recordPath: path.join(specFolder, DELIVERY_RECORD_FILE),
      };

      // The host session that the bench launched starts, then ends.
      let first: SessionEntry[] = [];
      await expect
        .poll(
          async () => {
            first = await liveSessions(request, PROJECT_ID, body.id);
            return first.length;
          },
          { message: `${HOST}: the bench launches its host session`, timeout: 30_000 },
        )
        .toBe(1);
      for (const session of first) {
        const ended = await request.delete(
          `/api/projects/${PROJECT_ID}/benches/${body.id}/terminals/${session.id}`,
        );
        expect(ended.ok(), `${HOST}: the host session ends`).toBe(true);
      }
      await expect
        .poll(async () => (await liveSessions(request, PROJECT_ID, body.id)).length, {
          message: `${HOST}: no host session runs`,
          timeout: 20_000,
        })
        .toBe(0);
      clearCapturedArgv();

      kernel = new ScriptedKernel(bench, request);
      const record = kernel.recordOf(stacks);
      record.host = {
        ...record.host,
        yield: null,
        run_seen_at: new Date(Date.now() - 121_000).toISOString(),
      };
      kernel.write(record);
      deliveryId = record.delivery_id;
    });
    if (bench === undefined || kernel === undefined) throw new Error("no bench");
    const line = page.locator('[data-region="main-session"]');
    const strip = page.locator('[data-region="needs-you"]');
    const stoppedItem = strip.locator('[data-testid="needs-you-item"][data-kind="stopped"]');

    await test.step("1. open the Delivery tab: the line and the strip show the stopped host", async () => {
      await loadAppShell(page);
      const res = await page.goto(`/projects/${PROJECT_ID}/benches/${bench?.benchId}`);
      expect(res?.status()).toBe(200);
      await page.getByRole("tab", { name: "Delivery" }).click();
      await expect(page.getByTestId("v3-delivery-tab"), `${HOST}: the v3 tab shows`).toBeVisible({
        timeout: 20_000,
      });
      await expect(
        line.getByTestId("session-state"),
        `${HOST}: the line says that the host stopped`,
      ).toHaveText("Stopped");
      await expect(
        line.getByTestId("session-seen"),
        `${HOST}: the line names the age of the last beat`,
      ).toHaveText(/^last sign of life [23] min ago$/);
      await expect(stoppedItem, `${HOST}: the strip has the stopped host`).toContainText(
        "The host session stopped",
      );
      await expect(stoppedItem.getByRole("button", { name: "Start the host again" })).toBeVisible();
    });

    await test.step("2. press the relaunch: Roubo starts one session that names /product-dev:deliver-next", async () => {
      const resumed = page.waitForResponse(
        (res) => res.request().method() === "POST" && res.url().endsWith("/delivery/resume"),
      );
      await stoppedItem.getByRole("button", { name: "Start the host again" }).click();
      expect((await resumed).status(), `${HOST}: the relaunch is accepted`).toBe(202);
      // A prefix of plain text: the delivery id comes from the record, so it is
      // compared as text and never read as a pattern.
      const prompt = `Use the skill /product-dev:deliver-next to resume the delivery ${deliveryId} of the spec ${KERNEL_SPEC_SLUG}.`;
      await expect
        .poll(() => readCapturedArgv()?.at(-1)?.slice(0, prompt.length) ?? null, {
          message: `${HOST}: the session starts with its launch prompt`,
          timeout: 30_000,
        })
        .toBe(prompt);
      await expect
        .poll(async () => (await liveSessions(request, PROJECT_ID, bench?.benchId ?? -1)).length, {
          message: `${HOST}: one host session runs on the bench`,
          timeout: 20_000,
        })
        .toBe(1);
    });

    await test.step("3. the new host writes a beat: the line shows a live session, and the strip has no stopped host", async () => {
      const record = kernel?.recordOf(stacks);
      if (record === undefined) throw new Error("no kernel");
      kernel?.write({ ...record, host: { ...record.host, yield: null } });
      await expect(line, `${HOST}: the line shows a live session`).toHaveAttribute(
        "data-host",
        "live",
        { timeout: 20_000 },
      );
      await expect(line.getByTestId("session-state")).not.toHaveText("Stopped");
      await expect(line.getByRole("button", { name: "Open the terminal" })).toBeVisible();
      await expect(stoppedItem, `${HOST}: the strip has no stopped host`).toHaveCount(0);
      // The relaunch started one session, and the beat started no other.
      expect(await liveSessions(request, PROJECT_ID, bench?.benchId ?? -1)).toHaveLength(1);
    });
  });
});
