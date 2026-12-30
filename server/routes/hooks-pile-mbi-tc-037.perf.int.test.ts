/**
 * MBI-TC-037: a new card is on the screen within 200 ms of the hook POST, at p95 of 20
 * samples.
 *
 * The clock runs from the POST of an agent hook to the frame after the first one in which
 * the card is visible. So a sample holds the hook route, the notification stream, the
 * client and the paint. The card fades in, and the clock does not wait for the end of that.
 * The first card brings the live bench with its terminal, so it and a card that comes under
 * it have their own samples.
 *
 * The server runs in the process of this test, with a production build of the client that
 * the test makes, and a headless Chromium shows the page. Each agent is `cat` in a real
 * terminal, which prints nothing. The desktop window itself is not measured.
 *
 * Gated by RUN_PERF_HARNESS=1, as each performance harness.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Browser, Page } from "@playwright/test";
import type { Bench } from "@roubo/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "../test/fake-network.js";
import { allowConsole } from "../../shared/test/console.js";
import { p95 } from "../../shared/test/stats.js";
import { makePersistedBench } from "../test/fixtures.js";
import { HTTP_HOOK } from "../test/live-agents.js";
import { writePlugin } from "../test/live-plugins.js";
import { projectFolder, saveJson, useLiveServer, writeProject } from "../test/live-server.js";
import { waitFor } from "../test/waits.js";
import { upsertConsent } from "../services/plugin-consent-state.js";

const client = vi.hoisted(() => ({ dist: "" }));
vi.mock("../clientDist.js", () => ({ resolveClientDist: () => client.dist }));

const RUN = process.env.RUN_PERF_HARNESS === "1";
const BUDGET_MS = 200;
const SAMPLES = 20;
const WARMUPS = 5;
const PROJECT = "demo";
const AGENT = "acme-agent";
const CLIENT = path.join(import.meta.dirname, "..", "..", "client");
const PILE = "Benches that need a response";

/** Make the production build of the client. The test sets NODE_ENV, and React reads it. */
function buildClient(): void {
  client.dist = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-client-dist-"));
  const vite = path.join(CLIENT, "..", "node_modules", "vite", "bin", "vite.js");
  execFileSync(
    process.execPath,
    [vite, "build", "--outDir", client.dist, "--emptyOutDir", "--logLevel", "error"],
    { cwd: CLIENT, env: { ...process.env, NODE_ENV: "production" } },
  );
}

/** Start the browser that `npx playwright install` put in the home of the user. */
async function launchBrowser(): Promise<Browser> {
  // The home of a test file is a throwaway one, and Playwright looks below it.
  const caches = { darwin: "Library/Caches", linux: ".cache" }[process.platform as string];
  if (caches !== undefined) {
    process.env.PLAYWRIGHT_BROWSERS_PATH ??= path.join(
      os.userInfo().homedir,
      caches,
      "ms-playwright",
    );
  }
  const { chromium } = await import("@playwright/test");
  return chromium.launch();
}

type Timed = Window & { cardPaintedAt: Promise<number> };

/** In the page: from now on, look in each frame for card `count` of the pile. */
function watchForCard([pile, count]: [string, number]): void {
  const isVisible = (): boolean => {
    const title = [...document.querySelectorAll("h2")].find((h2) => h2.textContent === pile);
    const cards = title ? document.querySelectorAll(`[aria-labelledby="${title.id}"] > li`) : [];
    const card = cards[count - 1];
    return card !== undefined && Number(getComputedStyle(card).opacity) > 0;
  };
  (window as unknown as Timed).cardPaintedAt = new Promise((resolve) => {
    const look = (): void => {
      // The frame with the card is on the screen when the next one starts.
      requestAnimationFrame(isVisible() ? () => resolve(Date.now()) : look);
    };
    look();
  });
}

// A run without the gate starts no server and no browser.
describe.runIf(RUN)("MBI-TC-037: the time from a hook POST to a card of the pile", () => {
  beforeAll(buildClient, 60_000);
  const server = useLiveServer(({ plugins, stateFile }) => {
    const plugin = writePlugin(path.join(plugins, AGENT), "agent-scripted", {
      id: AGENT,
      kind: "agent",
    });
    const descriptor = {
      schemaVersion: 1,
      kind: "agent-launch",
      command: "cat",
      args: [],
      capabilities: { notification: HTTP_HOOK },
    };
    saveJson(path.join(plugin, "launch.json"), { requests: [], descriptor });
    upsertConsent(AGENT, []);
    saveJson(stateFile("projects.json"), { projects: [writeProject(PROJECT)] });
    const benches = [1, 2].map((id) => {
      const workspacePath = path.join(projectFolder(PROJECT), `bench-${id}`);
      fs.mkdirSync(workspacePath);
      return makePersistedBench({ id, projectId: PROJECT, workspacePath });
    });
    saveJson(stateFile("state.json"), { benches });
  });
  let browser: Browser | undefined;
  let page: Page;
  let terminalLines: string[];
  const allowTerminalLines = () => allowConsole("info", /^\{"event":"terminal\./);
  beforeAll(async () => {
    browser = await launchBrowser();
    // The animation of a card runs, as for most users.
    page = await browser.newPage({ reducedMotion: "no-preference" });
  }, 60_000);
  afterAll(async () => {
    // A test that failed can leave a terminal on the page, and it ends here.
    allowTerminalLines();
    await browser?.close();
    fs.rmSync(client.dist, { recursive: true, force: true });
  });
  beforeEach(() => {
    terminalLines = allowTerminalLines();
    allowConsole("info", /^\[notifications\] stack-(raise|drop) /);
  });

  async function send<T>(method: string, route: string, body?: object): Promise<T> {
    const response = await fetch(`${server.origin}/api${route}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    expect(response.ok, `${method} ${route}: ${text}`).toBe(true);
    return (text ? JSON.parse(text) : undefined) as T;
  }
  const benchRoute = (id: number) => `/projects/${PROJECT}/benches/${id}`;

  it("shows a card within 200 ms at p95, as the first card and under another one", async () => {
    const launch = (id: number) =>
      send<{ sessionId: string }>("POST", `${benchRoute(id)}/terminals`, { agentPluginId: AGENT });
    const agents = [await launch(1), await launch(2)];
    const cards = page.getByRole("list", { name: PILE }).getByRole("listitem");

    /** Let the agent of bench `id` ask, and tell how long card `id` took. */
    const ask = async (id: number): Promise<number> => {
      await page.evaluate(watchForCard, [PILE, id] as [string, number]);
      const postedAt = Date.now();
      await send("POST", "/hooks/claude-notification", {
        session_id: agents[id - 1].sessionId,
        notification_type: "permission_prompt",
      });
      return (await page.evaluate(() => (window as unknown as Timed).cardPaintedAt)) - postedAt;
    };
    const dismissAll = async (): Promise<void> => {
      for (const { id, notifications } of await send<Bench[]>("GET", "/benches")) {
        for (const wait of notifications) {
          await send("DELETE", `${benchRoute(id)}/notifications/${wait.id}`);
        }
      }
      await cards.first().waitFor({ state: "detached" });
    };

    await page.goto(server.origin);
    await page.getByRole("link", { name: /^Bench 2/ }).waitFor();
    const samples = { "first card": [] as number[], "card under it": [] as number[] };
    for (let i = 0; i < WARMUPS + SAMPLES; i++) {
      const first = await ask(1);
      // The second card comes when the bench of the first one is there.
      await page.getByRole("textbox", { name: "Terminal input" }).waitFor({ state: "attached" });
      const second = await ask(2);
      await dismissAll();
      if (i < WARMUPS) continue;
      samples["first card"].push(first);
      samples["card under it"].push(second);
    }
    // The server logs the end of the last terminal of the page a moment after the card is gone.
    await page.close();
    const sockets = (event: string) =>
      terminalLines.filter((line) => line.includes(`"terminal.socket-${event}"`)).length;
    await waitFor(() => sockets("detached") === sockets("attached"));

    const results = Object.entries(samples).map(([surface, times]) => ({
      kind: "perf-evidence",
      tc: "MBI-TC-037",
      surface,
      samples: times.length,
      p95Ms: p95(times),
      worstMs: Math.max(...times),
      budgetMs: BUDGET_MS,
    }));
    for (const result of results) process.stdout.write(`${JSON.stringify(result)}\n`);
    for (const { surface, samples: count, p95Ms } of results) {
      expect(count, surface).toBe(SAMPLES);
      expect(p95Ms, surface).toBeLessThanOrEqual(BUDGET_MS);
    }
  }, 120_000);
});
