import { expect, test, type APIRequestContext } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { DELIVERY_RECORD_FILE } from "@roubo/shared/delivery-bench";
import { clearCapturedArgv, readCapturedArgv } from "../agent-plugins/_support/argv-log.js";
import { loadAppShell, registerFixtureProject, resetWithScenario } from "./_support/scenario.js";
import {
  KERNEL_SPEC_SLUG,
  ScriptedKernel,
  scriptedLayer,
  type ScriptedBench,
  type ScriptedStack,
} from "./_support/scripted-kernel.js";
import { TC_006_PLAN } from "./_support/testbench-plan.js";

// The resume of a wound-down delivery of contract 3, in the BUILT app
// (DCB-WU-012).
//
// DCB-TC-105 is the authoritative `e2e_flow` journey of the resume after a
// wind-down: a Spec Bench launches its host session with the new core, the
// session ends, and a scripted stand-in for the kernel writes a record in the
// phase wound_down. The bench shows the phase and offers the resume. The
// resume writes one `resume` and starts one host session that names
// /product-dev:deliver-next; the new host then reads the control and writes
// the phase running.
//
// The session runs the `claude-code` overlay (see playwright.config.ts): its
// stub CLI writes its argv, with the launch prompt as the last positional, to
// AGENT_ARGV_LOG_PATH. The stub idles, so the session stays live until the
// spec ends it.
//
// Each step of the journey runs in a labelled `test.step`, so a failure names
// the step that diverged and the owning slice.

const SCENARIO = "default";
const NOW = "2026-12-15T09:00:00.000Z";
const PROJECT_ID = "dcb-tc-105-resume";
const AGENT_PLUGIN_ID = "claude-code";
const RESUME = "DCB-WU-012 resume after a wind-down";
const HOST = "DCB-WU-011 host session";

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

interface ViewControls {
  controls: Array<{ control_seq: number; kind: string }>;
  history: Array<{ control_seq: number; kind: string }>;
}

async function viewControls(
  request: APIRequestContext,
  bench: ScriptedBench,
): Promise<ViewControls> {
  const res = await request.get(
    `/api/projects/${bench.projectId}/benches/${bench.benchId}/delivery/view`,
  );
  expect(res.status(), `${RESUME}: the bench answers its view`).toBe(200);
  return (await res.json()) as ViewControls;
}

test.describe("DCB-TC-105 resume a delivery after a wind-down", () => {
  let benchId: number | undefined;

  test.beforeEach(async ({ request }) => {
    benchId = undefined;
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
    // The stub idles: end its sessions so they do not outlive the run.
    if (benchId === undefined) return;
    for (const session of await benchSessions(request, PROJECT_ID, benchId)) {
      await request.delete(
        `/api/projects/${PROJECT_ID}/benches/${benchId}/terminals/${session.id}`,
      );
    }
  });

  test("DCB-TC-105 dcb_tc_105 resume a delivery after a wind-down", async ({ page, request }) => {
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

    await test.step("precondition: the delivery is wound down, and no session is live", async () => {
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
      const record = kernel.recordOf(stacks, { phase: "wound_down" });
      record.host = { ...record.host, yield: null, agents: [] };
      record.timings = { ...record.timings, run_ended_at: record.updated_at };
      kernel.write(record);
      deliveryId = record.delivery_id;
    });
    if (bench === undefined || kernel === undefined) throw new Error("no bench");
    const header = page.getByTestId("v3-header");
    // The strip of a wound-down delivery has the resume as its first item.
    const bar = page.locator('[data-testid="needs-you-item"][data-kind="wound_down"]');

    await test.step("1. open the Delivery tab: the bench shows the phase, and offers a resume", async () => {
      await loadAppShell(page);
      const res = await page.goto(`/projects/${PROJECT_ID}/benches/${bench?.benchId}`);
      expect(res?.status()).toBe(200);
      await page.getByRole("tab", { name: "Delivery" }).click();
      await expect(page.getByTestId("v3-delivery-tab"), RESUME).toBeVisible({ timeout: 20_000 });
      await expect(header, RESUME).toHaveAttribute("data-phase", "wound_down");
      await expect(page.getByTestId("v3-header-phase"), RESUME).toHaveText("wound down");
      await expect(
        bar.getByRole("button", { name: "Resume and start the host" }),
        RESUME,
      ).toBeVisible();
    });

    await test.step("2. press the resume: the control store has one resume, and Roubo starts one host session", async () => {
      const sent = page.waitForResponse(
        (res) => res.request().method() === "POST" && res.url().endsWith("/delivery/v3/controls"),
      );
      await bar.getByRole("button", { name: "Resume and start the host" }).click();
      expect((await sent).status(), `${RESUME}: the resume is written`).toBe(201);
      const view = await viewControls(request, bench as ScriptedBench);
      expect(
        view.controls.map((control) => [control.control_seq, control.kind]),
        `${RESUME}: the control store has one resume`,
      ).toEqual([[1, "resume"]]);
      // A prefix of plain text: the delivery id comes from the record, so it is
      // compared as text and never read as a pattern.
      const prompt = `Use the skill /product-dev:deliver-next to resume the delivery ${deliveryId} of the spec ${KERNEL_SPEC_SLUG}.`;
      await expect
        .poll(() => readCapturedArgv()?.at(-1)?.slice(0, prompt.length) ?? null, {
          message: `${RESUME}: the host session starts with its launch prompt`,
          timeout: 30_000,
        })
        .toBe(prompt);
      await expect
        .poll(async () => (await liveSessions(request, PROJECT_ID, bench?.benchId ?? -1)).length, {
          message: `${RESUME}: one host session runs on the bench`,
          timeout: 20_000,
        })
        .toBe(1);
      await expect(bar.getByTestId("needs-you-resume-state"), RESUME).toHaveAttribute(
        "data-control-status",
        "sent",
      );
    });

    await test.step("3. the new host reads the control and writes running: the bench shows the delivery running, and the control as applied", async () => {
      const record = kernel?.recordOf(stacks, {
        phase: "running",
        controls: { handled_seq: 1, refused: [] },
      });
      if (record === undefined) throw new Error("no kernel");
      kernel?.write({ ...record, host: { ...record.host, yield: null } });
      await expect(header, RESUME).toHaveAttribute("data-phase", "running", { timeout: 20_000 });
      await expect(page.getByTestId("v3-header-phase"), RESUME).toHaveText("running");
      // The item of the strip goes, and Steer shows the resume as applied.
      await expect(bar, RESUME).toHaveCount(0);
      await page.getByTestId("v3-open-steer").click();
      await expect(
        page.getByTestId("lifecycle-bar").getByTestId("lifecycle-control"),
        RESUME,
      ).toHaveAttribute("data-control-status", "applied");
      // The resume started one session, and the record started no other.
      expect(await liveSessions(request, PROJECT_ID, bench?.benchId ?? -1)).toHaveLength(1);
      const view = await viewControls(request, bench as ScriptedBench);
      expect(view.history.filter((control) => control.kind === "resume")).toHaveLength(1);
    });
  });
});
