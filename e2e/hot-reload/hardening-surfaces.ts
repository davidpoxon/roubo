// The set-up of the hardening specs (HR-TC-039, HR-TC-048): a project with an
// idle bench and a component of a plugin that the user put in the plugins folder,
// and one change of each input that Roubo watches, made on disk from outside the
// app. HR-TC-036 (server/services/input-notice-copy.int.test.ts) owns the words of
// each notice. Here a notice only tells that the change arrived.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import type { PersistedProjects, PersistedState } from "@roubo/shared";
import { waitUntil } from "../agent-plugins/_support/tolerated-wait.js";
import { destroyAllSessions, readBenches } from "../e2e-flow/_support/benches.js";
import { registerFixtureProject } from "../e2e-flow/_support/scenario.js";
import { WORKER_SERVER } from "../worker-servers.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
/** The state directory of the server. The packaged app has a link to its own here. */
const STATE_DIR = path.join(WORKER_SERVER.home, ".roubo-dev", path.basename(REPO_ROOT));
const PROCESS_PLUGIN = path.join(REPO_ROOT, "e2e", "fixtures", "bundled-overlays", "process");

export const PROJECT_ID = "lantern";
/** The bench that no test starts. It comes with the project. */
export const IDLE_BENCH = 1;
const ADDED_PROJECT = "lantern-2";
const ADDED_REPO = path.join(WORKER_SERVER.home, "Developer", ADDED_PROJECT);
/** A copy of the Process plugin, so that an update of it is one of a plugin in use. */
const WEB_PLUGIN = "hr-web";
const WEB_PLUGIN_DIR = path.join(WORKER_SERVER.plugins, WEB_PLUGIN);
/** A plugin that no project uses. */
const SPARE_PLUGIN = "e2e-stub-5";

const stateFile = (name: string) => path.join(STATE_DIR, name);
const readJson = <T>(name: string): T => JSON.parse(fs.readFileSync(stateFile(name), "utf-8")) as T;
// With tabs, so that the bytes are never the ones that the app writes itself.
const writeJson = (name: string, value: unknown) =>
  fs.writeFileSync(stateFile(name), `${JSON.stringify(value, null, "\t")}\n`);

function configYaml(id: string, seconds: number, portBase: number): string {
  return `project:
  name: ${id}
  displayName: Lantern
  type: web
layout:
  type: single-repo
components:
  web:
    plugin:
      id: ${WEB_PLUGIN}
    config:
      command: sleep ${seconds}
ports:
  web:
    base: ${portBase}
benches:
  max: 5
`;
}

function writeWebPlugin(description: string): void {
  const manifest = fs.readFileSync(path.join(PROCESS_PLUGIN, "roubo-plugin.yaml"), "utf-8");
  fs.writeFileSync(
    path.join(WEB_PLUGIN_DIR, "roubo-plugin.yaml"),
    manifest
      .replace(/^id: .*$/m, `id: ${WEB_PLUGIN}`)
      .replace(/^description: .*$/m, `description: ${description}`),
  );
}

export interface Surface {
  name: string;
  /** Make change number `n`, from 1. Each one differs from the one before it. */
  save(n: number, configFile: string): void;
  /** The start of the notice of change number `n`. */
  notice(n: number): string;
}

const isOdd = (n: number) => n % 2 === 1;

/** Each input that Roubo watches, in the order of HR-TC-039. */
export const SURFACES: readonly Surface[] = [
  {
    name: "project-config",
    // A new command, so that a bench that runs is out of date and still runs.
    save: (n, configFile) => fs.writeFileSync(configFile, configYaml(PROJECT_ID, 300 + n, 39_100)),
    notice: () => `Project ${PROJECT_ID}: roubo.yaml applied.`,
  },
  {
    name: "plugin",
    save: (n) => writeWebPlugin(`Copy ${n}.`),
    notice: () => `Plugin ${WEB_PLUGIN} updated.`,
  },
  {
    name: "settings",
    // The set-up saves "dark".
    save: (n) =>
      writeJson("settings.json", {
        ...readJson<object>("settings.json"),
        theme: isOdd(n) ? "light" : "dark",
      }),
    notice: () => "Settings applied: theme.",
  },
  {
    name: "projects",
    save: (n) => {
      const saved = readJson<PersistedProjects>("projects.json");
      const others = saved.projects.filter(({ id }) => id !== ADDED_PROJECT);
      const added = isOdd(n) ? [{ id: ADDED_PROJECT, repoPath: ADDED_REPO }] : [];
      writeJson("projects.json", { ...saved, projects: [...others, ...added] });
    },
    notice: (n) => `Project ${ADDED_PROJECT} ${isOdd(n) ? "registered from" : "unregistered."}`,
  },
  {
    name: "bench-state",
    save: (n) => {
      const saved = readJson<PersistedState>("state.json");
      const benches = saved.benches.map((bench) =>
        bench.projectId === PROJECT_ID && bench.id === IDLE_BENCH
          ? { ...bench, branch: `saved/${n}` }
          : bench,
      );
      writeJson("state.json", { ...saved, benches });
    },
    notice: () => `Bench state applied: bench ${IDLE_BENCH} on ${PROJECT_ID}.`,
  },
  {
    name: "consent",
    save: (n) => {
      const saved = readJson<{ plugins: Record<string, object> }>("plugins-consent.json");
      const consentedAt = new Date(Date.UTC(2026, 0, n)).toISOString();
      const record = { ...saved.plugins[WEB_PLUGIN], consentedAt };
      writeJson("plugins-consent.json", {
        ...saved,
        plugins: { ...saved.plugins, [WEB_PLUGIN]: record },
      });
    },
    notice: () => "Plugin consent applied.",
  },
  {
    name: "plugin-state",
    // The reset of the set-up disables it.
    save: (n) => {
      const saved = readJson<{ plugins: object }>("plugins-state.json");
      const state = isOdd(n) ? "enabled" : "disabled";
      writeJson("plugins-state.json", {
        ...saved,
        plugins: { ...saved.plugins, [SPARE_PLUGIN]: state },
      });
    },
    notice: (n) => `Plugin ${SPARE_PLUGIN} ${isOdd(n) ? "enabled" : "disabled"}.`,
  },
  {
    name: "env",
    save: (n) => fs.writeFileSync(stateFile(".env"), `HR_HARDENING=${n}\n`),
    notice: () => "Environment file applied: 1 key changed.",
  },
  {
    // The keyring of a server under test is a map in its memory.
    name: "auth",
    save: (n) => writeJson("auth.json", { githubToken: `hardening-${n}` }),
    notice: () => "GitHub credentials applied.",
  },
];

/** The notices of the page that start with this text. */
export const noticesOf = (page: Page, text: string): Locator =>
  page.getByTestId("input-change-notices").getByRole("status").filter({ hasText: text });

/** Open a page of the app, with the stream that its notices come on. */
export async function openPage(page: Page, url: string): Promise<void> {
  const stream = page.waitForResponse((res) => res.url().includes("/api/notifications/stream"));
  const res = await page.goto(url);
  expect(res?.status(), `GET ${url}`).toBe(200);
  await stream;
}

/** Wait until `read` answers true, or fail with `what`. */
export async function untilTrue(
  what: string,
  read: () => Promise<boolean>,
  timeoutMs = 10_000,
): Promise<void> {
  let held = false;
  await waitUntil(async () => (held = await read()), timeoutMs);
  expect(held, `precondition: ${what}`).toBe(true);
}

/** The theme from before the set-up. A reset keeps the settings, so the tear-down puts it back. */
let themeBefore: string | undefined;

/** Save a theme, as Settings does. The other settings stay as they are. */
async function saveTheme(request: APIRequestContext, theme: string): Promise<void> {
  const saved = await request.put("/api/settings", { data: { theme } });
  expect(saved.status(), `PUT /api/settings (theme = ${theme})`).toBe(200);
}

/**
 * Reset the server, and register the project with its idle bench and the plugin of
 * its `web` component. `plugins` run beside it. Answers the path of its roubo.yaml.
 */
export async function setUpProject(
  request: APIRequestContext,
  plugins: string[] = [],
): Promise<string> {
  const reset = await request.post("/test/__reset", { data: { plugins } });
  expect(reset.status(), "POST /test/__reset").toBe(200);
  const settings = await request.get("/api/settings");
  themeBefore = ((await settings.json()) as { theme: string }).theme;
  await saveTheme(request, "dark");

  fs.mkdirSync(WEB_PLUGIN_DIR, { recursive: true });
  const runtime = pathToFileURL(path.join(PROCESS_PLUGIN, "index.mjs")).href;
  fs.writeFileSync(path.join(WEB_PLUGIN_DIR, "index.mjs"), `import ${JSON.stringify(runtime)};\n`);
  writeWebPlugin("The first copy.");
  await untilTrue(`the plugin ${WEB_PLUGIN} is registered and has its consent`, async () => {
    const consent = await request.post(`/api/plugins/${WEB_PLUGIN}/consent`, {
      data: { acknowledgedCategories: [] },
    });
    return consent.ok();
  });

  const { repoPath } = await registerFixtureProject(request, {
    projectId: PROJECT_ID,
    gitInit: true,
    seedBenches: [
      {
        assignedIssue: {
          number: 1,
          integrationId: "github-com",
          externalId: "1",
          title: "A bench that nobody starts",
        },
      },
    ],
  });
  const configFile = path.join(repoPath, ".roubo", "roubo.yaml");
  fs.writeFileSync(configFile, configYaml(PROJECT_ID, 300, 39_100));
  await untilTrue("the project has its 'web' component", async () => {
    const res = await request.get(`/api/projects/${PROJECT_ID}/config`);
    const { config } = (await res.json()) as { config?: { components?: object } };
    return Object.keys(config?.components ?? {}).join() === "web";
  });

  fs.mkdirSync(path.join(ADDED_REPO, ".roubo"), { recursive: true });
  fs.writeFileSync(
    path.join(ADDED_REPO, ".roubo", "roubo.yaml"),
    configYaml(ADDED_PROJECT, 300, 39_800),
  );
  return configFile;
}

/** Stop what the test started, and take back each file that a reset leaves. */
export async function tearDownProject(request: APIRequestContext): Promise<void> {
  const projects = (await (await request.get("/api/projects")).json()) as { id: string }[];
  if (projects.some(({ id }) => id === PROJECT_ID)) {
    for (const { id: benchId } of await readBenches(request, PROJECT_ID)) {
      await destroyAllSessions(request, { projectId: PROJECT_ID, benchId });
      await request.post(`/api/projects/${PROJECT_ID}/benches/${benchId}/stop`, { data: {} });
    }
  }
  await request.delete(`/api/projects/${ADDED_PROJECT}?force=true`);
  if (themeBefore !== undefined) await saveTheme(request, themeBefore);
  await request.delete(`/api/plugins/${WEB_PLUGIN}`);
  for (const file of [WEB_PLUGIN_DIR, ADDED_REPO, stateFile("auth.json"), stateFile(".env")]) {
    fs.rmSync(file, { recursive: true, force: true });
  }
}
