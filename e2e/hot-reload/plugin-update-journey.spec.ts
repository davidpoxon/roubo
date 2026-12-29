import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import type { Bench } from "@roubo/shared";
import { waitUntil } from "../agent-plugins/_support/tolerated-wait.js";
import { makeObserve, type JourneyStep } from "../component-plugins/_support/step-runner.js";
import { readBenches } from "../e2e-flow/_support/benches.js";
import { fetchPluginRecord, registerFixtureProject } from "../e2e-flow/_support/scenario.js";
import { noticeTexts } from "./_support/input-changes.js";
import {
  COMPOSE_FIXTURE,
  PLUGIN_ID,
  emptyFirstPartyCatalog,
  installPlugin,
  linkDockerSettings,
  startPluginSource,
  uninstallPlugin,
  type PluginSource,
} from "./plugin-update-source.js";

// HR-TC-012 (HR-US-005): the integration-level drift guard for the hot-reload
// journey "update a plugin while a bench uses it: containers and processes stay
// up". It runs against the BUILT app, with the server that Playwright started
// and never restarts.
//
// The assertions follow the authoritative e2e_flow steps of the case, one
// observation per expectation, and never a slice's implementation. Each
// observation routes through the FR-020 failure-output contract
// (../component-plugins/_support/step-runner.ts): a failure names the diverged
// step, the expected versus actual at that step, and the owning slice(s).
//
// The database is a real Redis container that the bench starts from the compose
// file of the fixture project, so the journey needs Docker. The test asks Docker
// itself which container runs and since when, and it queries Redis on the port of
// the bench. The plugin comes from a marketplace source that the test serves
// (./plugin-update-source.ts), so the install and the update take the path of a
// user: download, digest check, unpack, commit.

const observe = makeObserve("HR-TC-012");

const PROJECT_ID = "lantern";
const COMPONENT = "database";
const OLD_VERSION = "1.0.0";
const NEW_VERSION = "1.1.0";
const NOTICE_TEXT = `Plugin ${PLUGIN_ID} updated to ${NEW_VERSION}. 1 bench kept its components.`;
// A range of its own: the other worker can hold the default range of a fixture
// project, and this component listens on its port.
const PORT_BASE = 29400;

// The slices that block this journey, named by title: they are filed in a tracker
// this public repository does not link to (see step-runner.ts).
const SLICE = {
  pluginSwap: {
    title:
      "Plugin swap keeps bench resources, and removal is refused while a bench uses the plugin",
  },
  configWatch: {
    title:
      "Watch roubo.yaml per project: re-parse on save, keep last good, notify, mark running benches stale",
  },
  pluginsWatch: {
    title:
      "Watch ~/.roubo/plugins: register, swap, and unregister plugins live, inert until consent, converging with the marketplace path",
  },
} as const;

const STEPS: Record<string, JourneyStep> = {
  S001: {
    id: "S001",
    instruction: "With bench 2 active and its database container running, note the container id",
    owners: [SLICE.pluginSwap, SLICE.configWatch],
  },
  S002: {
    id: "S002",
    instruction: "Open Marketplace and click Update on 'database'",
    owners: [SLICE.pluginSwap, SLICE.pluginsWatch],
  },
  S003: {
    id: "S003",
    instruction: "Run a query through the bench's database component",
    owners: [SLICE.pluginSwap],
  },
};

function docker(...args: string[]): string {
  return execFileSync("docker", args, {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 20_000,
  }).trim();
}

function dockerAnswers(): boolean {
  try {
    docker("compose", "ls");
    return true;
  } catch {
    return false;
  }
}

/** Whether the container runs, and since when. A restart changes the text. */
function containerState(id: string | undefined): string {
  if (id === undefined) return "no container";
  try {
    return docker("inspect", "--format", "{{.State.Status}} since {{.State.StartedAt}}", id);
  } catch {
    return "removed";
  }
}

async function bench2(request: APIRequestContext): Promise<Bench | undefined> {
  return (await readBenches(request, PROJECT_ID)).find((bench) => bench.id === 2);
}

function describeBench(bench: Bench | undefined): string {
  if (bench === undefined) return "no bench 2";
  const database = bench.components[COMPONENT];
  return `bench 2 ${bench.status}, '${COMPONENT}' ${database?.status ?? "missing"}${database?.error ? ` (${database.error})` : ""}`;
}

/** Bind the one component of the fixture project to the plugin, and commit its compose file. */
function useDatabase(repoPath: string): void {
  const configFile = path.join(repoPath, ".roubo", "roubo.yaml");
  const saved = fs
    .readFileSync(configFile, "utf-8")
    .replace(
      /^ {2}app:\n {4}plugin:\n {6}id: process\n {4}config:\n {6}command: "true"\n/m,
      `  ${COMPONENT}:\n    plugin:\n      id: ${PLUGIN_ID}\n    config:\n      composeFile: docker-compose.yml\n      service: db\n`,
    )
    .replace(/^ports:\n {2}app:\n/m, `ports:\n  ${COMPONENT}:\n`);
  fs.copyFileSync(COMPOSE_FIXTURE, path.join(repoPath, "docker-compose.yml"));
  fs.writeFileSync(configFile, saved);
  for (const args of [
    ["add", "docker-compose.yml", ".roubo/roubo.yaml"],
    ["commit", "--quiet", "--no-gpg-sign", "--message", "Add the database"],
  ]) {
    execFileSync("git", args, { cwd: repoPath, stdio: "pipe" });
  }
}

/** Send commands to Redis in its inline form, and return its answer once it has `lines` lines. */
function queryRedis(port: number, commands: string[], lines: number): Promise<string> {
  return new Promise((resolve) => {
    let answer = "";
    const socket = net.connect(port, "127.0.0.1", () => {
      socket.write(commands.map((command) => `${command}\r\n`).join(""));
    });
    socket.setTimeout(5_000, () => socket.destroy(new Error("no full answer in 5 seconds")));
    socket.on("data", (chunk) => {
      answer += chunk.toString("utf-8");
      if (answer.split("\r\n").length > lines) socket.end();
    });
    socket.on("error", (err) => {
      answer += `error: ${err.message}`;
    });
    socket.on("close", () => resolve(answer));
  });
}

async function resetServer(request: APIRequestContext): Promise<void> {
  const res = await request.post("/test/__reset", { data: {} });
  expect(res.status(), "POST /test/__reset").toBe(200);
  await uninstallPlugin(request);
}

let source: PluginSource | undefined;
let benchStarted = false;

test.beforeEach(async ({ request }) => {
  await resetServer(request);
  source = await startPluginSource();
});

test.afterEach(async ({ request }) => {
  try {
    // The container is not a child of the server, so it would outlive the run.
    if (benchStarted) {
      await request.post(`/api/projects/${PROJECT_ID}/benches/2/stop`, { data: {} });
      docker("compose", "-p", `roubo-${PROJECT_ID}-bench-2`, "down", "--volumes");
    }
  } finally {
    benchStarted = false;
    await source?.stop();
    source = undefined;
    // The next spec file of this worker has the same server.
    await resetServer(request);
  }
});

test("HR-TC-012: an update of a plugin that a bench uses keeps the container of the bench, its status and its database (S001-S003) @container", async ({
  page,
  request,
}) => {
  // On a runner of CI a missing Docker is a failure, so that the case cannot go
  // unproven there.
  test.skip(
    !process.env.CI && !dockerAnswers(),
    "the database of HR-TC-012 needs Docker with the compose command",
  );
  // The first run on a machine downloads the Redis image.
  test.setTimeout(120_000);
  linkDockerSettings();

  // Precondition: "'database' is installed, consented".
  await emptyFirstPartyCatalog(request);
  await source?.release(request, OLD_VERSION);
  await installPlugin(request);

  // Precondition: "A project 'lantern' is registered", with a database component.
  const { repoPath } = await registerFixtureProject(request, {
    projectId: PROJECT_ID,
    gitInit: true,
    portBase: PORT_BASE,
  });
  useDatabase(repoPath);
  await expect
    .poll(async () => (await request.get(`/api/projects/${PROJECT_ID}/config`)).text(), {
      message: "precondition: the server applies the roubo.yaml with the database",
    })
    .toContain("docker-compose.yml");

  // Precondition: "Bench 2 is active with a database component". Bench 1 has
  // started nothing, so it is not one of the benches that the notice counts.
  for (const id of [1, 2]) {
    const created = await request.post(`/api/projects/${PROJECT_ID}/benches`, { data: {} });
    expect(((await created.json()) as Bench).id, "precondition: create the bench").toBe(id);
  }
  await expect
    .poll(async () => (await bench2(request))?.status, {
      message: "precondition: bench 2 is set up",
      timeout: 30_000,
    })
    .toBe("idle");
  benchStarted = true;
  const start = await request.post(`/api/projects/${PROJECT_ID}/benches/2/start`, { data: {} });
  expect(start.status(), "precondition: start bench 2").toBe(200);
  await expect
    .poll(async () => describeBench(await bench2(request)), {
      message: "precondition: bench 2 is active and its database runs",
      timeout: 90_000,
    })
    .toBe(`bench 2 active, '${COMPONENT}' running`);

  // Precondition: "a newer catalog version exists".
  await source?.release(request, NEW_VERSION);

  let containerId: string | undefined;
  let before = "";

  await test.step("S001: with bench 2 active and its database container running, note the container id", async () => {
    const bench = await bench2(request);
    containerId = bench?.components[COMPONENT]?.containerId;
    before = containerState(containerId);
    observe(
      STEPS.S001,
      "S001-O01",
      bench?.status === "active" && before.startsWith("running since "),
      "bench 2 is active and the database container that it names runs",
      `${describeBench(bench)}; container ${containerId}: ${before}`,
    );
  });

  await test.step("S002: open Marketplace and click Update on 'database'", async () => {
    const stream = page.waitForResponse((r) => r.url().includes("/api/notifications/stream"));
    await page.goto("/settings");
    await stream;

    // Each status that the server gives the bench from the consent to the end of
    // the step, for "stays active throughout".
    const statuses = new Set<string>();
    const readStatus = async () => {
      statuses.add((await bench2(request))?.status ?? "removed");
    };

    const consent = page.getByRole("dialog", { name: "Update Database?" });
    const update = async () => {
      await page.getByRole("tab", { name: "Marketplace", exact: true }).click({ timeout: 10_000 });
      await page
        .getByRole("article")
        .filter({ hasText: PLUGIN_ID })
        .getByRole("button", { name: "Update", exact: true })
        .click({ timeout: 10_000 });
      await consent
        .getByText("I understand this plugin runs with my privileges")
        .click({ timeout: 10_000 });
      await readStatus();
      await consent.getByRole("button", { name: "Update plugin" }).click({ timeout: 10_000 });
    };
    // A click that finds no control is a divergence of the step, so the first
    // observation reports it, with what the page shows.
    const missed = await update().then(
      () => "",
      async (err: Error) =>
        `${err.message}; the page shows ${await page.locator("body").innerText()}`,
    );

    const notice = page.getByRole("status").filter({ hasText: NOTICE_TEXT });
    await waitUntil(async () => {
      await readStatus();
      return missed !== "" || notice.isVisible();
    }, 15_000);
    const noticeShown = await notice.isVisible();
    observe(
      STEPS.S002,
      "S002-O01",
      noticeShown,
      `a notice reads '${NOTICE_TEXT}'`,
      missed || (await noticeTexts(page)),
    );

    // Watch for a container or a status that changes after the update.
    await waitUntil(async () => {
      await readStatus();
      return statuses.size > 1 || containerState(containerId) !== before;
    }, 1_500);
    const bench = await bench2(request);
    const after = containerState(containerId);
    const version = (await fetchPluginRecord(request, PLUGIN_ID))?.manifest?.version;
    const boundId = bench?.components[COMPONENT]?.containerId;
    observe(
      STEPS.S002,
      "S002-O02",
      after === before && boundId === containerId && version === NEW_VERSION,
      `under ${PLUGIN_ID} ${NEW_VERSION}, bench 2 has the same container ${containerId}: ${before}`,
      `under ${PLUGIN_ID} ${version}, bench 2 has container ${boundId}; container ${containerId}: ${after}`,
    );
    observe(
      STEPS.S002,
      "S002-O03",
      [...statuses].join() === "active",
      "the status of bench 2 is active throughout",
      `it was ${[...statuses].join(", then ")}`,
    );
  });

  await test.step("S003: run a query through the bench's database component", async () => {
    const port = (await bench2(request))?.ports[COMPONENT] ?? 0;
    // Redis answers `+OK` to the SET, and the length and the text to the GET.
    const answer = await queryRedis(port, ["SET hr-tc-012 kept", "GET hr-tc-012"], 3);
    observe(
      STEPS.S003,
      "S003-O01",
      answer === "+OK\r\n$4\r\nkept\r\n",
      `on port ${port}, the database stores a value and gives it back`,
      JSON.stringify(answer),
    );
  });
});
