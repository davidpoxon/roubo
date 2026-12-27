import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import type { PersistedProjects } from "@roubo/shared";
import { waitUntil } from "../agent-plugins/_support/tolerated-wait.js";
import { makeObserve, type JourneyStep } from "../component-plugins/_support/step-runner.js";
import { loadAppShell, resetWithScenario } from "../e2e-flow/_support/scenario.js";
import { WORKER_SERVER } from "../worker-servers.js";
import { noticeTexts } from "./_support/input-changes.js";

// HR-TC-026 (HR-US-007): the integration-level drift guard for the hot-reload
// journey "hand-add a project to projects.json and see it in the cut list". It
// runs against the BUILT app, with the server that Playwright started and never
// restarts. The project is added by an edit of projects.json from outside the
// app, and nothing in the app is asked to register it.
//
// The assertions follow the authoritative e2e_flow steps of the case, one
// observation per expectation, and never a slice's implementation. Each
// observation routes through the FR-020 failure-output contract
// (../component-plugins/_support/step-runner.ts): a failure names the diverged
// step, the expected versus actual at that step, and the owning slice(s).
//
// `~` is the home directory of the server under test, which the run made and
// removes. So the project is at ~/Developer/lantern-2, as in the case. The
// projects.json is the one of a server that is not the released app: its state
// is in ~/.roubo-dev/<the name of its checkout> (server/services/state.ts).

const observe = makeObserve("HR-TC-026");

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const FIXTURE = path.join(REPO_ROOT, "e2e", "fixtures", "hot-reload-projects-json");
const PROJECTS_FILE = path.join(
  WORKER_SERVER.home,
  ".roubo-dev",
  path.basename(REPO_ROOT),
  "projects.json",
);

const PROJECT_ID = "lantern-2";
const DISPLAY_NAME = "Lantern 2";
const REPO_PATH = path.join(WORKER_SERVER.home, "Developer", PROJECT_ID);
const CONFIG_FILE = path.join(REPO_PATH, ".roubo", "roubo.yaml");

// The issues of the scenario, which the roubo.yaml of the fixture names as its
// source.
const SCENARIO = "cut-list-refresh";
const NOW = "2026-05-21T13:00:00.000Z";
const ISSUE_TITLES = ["Flatten the bench top", "Chop the dog-hole grid", "Fit the leg vise"];

const REGISTERED_NOTICE = "Project lantern-2 registered from ~/Developer/lantern-2.";
const APPLIED_NOTICE = "Project lantern-2: roubo.yaml applied.";
const WAIT_MS = 5_000;

// The slices of this journey, named by title: they are filed in a tracker this
// public repository does not link to (see step-runner.ts).
const SLICE = {
  events: {
    title:
      "input-changed event on the server stream and a non-blocking client notice with targeted refresh",
  },
  configWatch: {
    title:
      "Watch roubo.yaml per project: re-parse on save, keep last good, notify, mark running benches stale",
  },
  stateFiles: {
    title: "Watch ~/.roubo state files: apply hand edits, suppress the app's own writes",
  },
  projectLifecycle: {
    title: "Project add, remove, and re-path propagate to every view and re-arm the watchers",
  },
} as const;

const STEPS = {
  S001: {
    id: "S001",
    instruction:
      "Append a valid project entry for ~/Developer/lantern-2 to ~/.roubo/projects.json and save",
    owners: [SLICE.stateFiles, SLICE.projectLifecycle, SLICE.events],
  },
  S002: {
    id: "S002",
    instruction: "Open the cut list",
    owners: [SLICE.projectLifecycle, SLICE.events],
  },
  S003: {
    id: "S003",
    instruction: "Save lantern-2/.roubo/roubo.yaml",
    owners: [SLICE.projectLifecycle, SLICE.configWatch, SLICE.events],
  },
} satisfies Record<string, JourneyStep>;

/** Wait for a notice that reads exactly `text`, and report the step when none shows. */
async function observeNotice(page: Page, step: JourneyStep, text: string): Promise<void> {
  const notice = page.getByTestId("input-change-notices").getByText(text, { exact: true });
  let shown = false;
  await waitUntil(async () => (shown = await notice.first().isVisible()), WAIT_MS);
  observe(
    step,
    `${step.id}-O01`,
    shown,
    `a notice reads '${text}'`,
    `after ${WAIT_MS} ms: ${await noticeTexts(page)}`,
  );
}

test.beforeEach(async ({ request }) => {
  // The reset empties projects.json, so only the edit of the journey can register
  // the project.
  await resetWithScenario(request, SCENARIO, NOW, { plugins: ["e2e-stub"] });
  fs.cpSync(FIXTURE, REPO_PATH, { recursive: true });
});

test.afterEach(async ({ request }) => {
  // Unregister first, so that no watch stays on a folder that is removed.
  const removed = await request.delete(`/api/projects/${PROJECT_ID}?force=true`);
  fs.rmSync(REPO_PATH, { recursive: true, force: true });
  expect([204, 404], `DELETE /api/projects/${PROJECT_ID}`).toContain(removed.status());
});

test("HR-TC-026: a project added to projects.json by hand registers, lists its issues and has its roubo.yaml watched (S001-S003)", async ({
  page,
}) => {
  // The app is open before the edit, so each change has to reach it in place.
  const stream = page.waitForResponse((r) => r.url().includes("/api/notifications/stream"));
  await loadAppShell(page);
  await stream;

  await test.step("S001: append a project entry for ~/Developer/lantern-2 to projects.json and save", async () => {
    const saved = JSON.parse(fs.readFileSync(PROJECTS_FILE, "utf-8")) as PersistedProjects;
    const projects = [...saved.projects, { id: PROJECT_ID, repoPath: REPO_PATH }];
    fs.writeFileSync(PROJECTS_FILE, `${JSON.stringify({ ...saved, projects }, null, 2)}\n`);
    await observeNotice(page, STEPS.S001, REGISTERED_NOTICE);
  });

  await test.step("S002: open the cut list", async () => {
    // The case has one observation here, that the issues are listed. The way
    // there is a precondition, so its id cannot be read as one of the case.
    const project = page
      .getByRole("navigation")
      .getByRole("button", { name: DISPLAY_NAME, exact: true });
    let inSidebar = false;
    await waitUntil(async () => (inSidebar = await project.isVisible()), WAIT_MS);
    observe(
      STEPS.S002,
      "S002-pre",
      inSidebar,
      `the open page lists '${DISPLAY_NAME}' in its sidebar with no reload`,
      `after ${WAIT_MS} ms the sidebar reads: ${await page.getByRole("navigation").allInnerTexts()}`,
    );
    await project.click();

    let missing = ISSUE_TITLES;
    await waitUntil(async () => {
      const visible = await Promise.all(
        ISSUE_TITLES.map((title) => page.getByText(title, { exact: true }).first().isVisible()),
      );
      missing = ISSUE_TITLES.filter((_, index) => !visible[index]);
      return missing.length === 0;
    }, WAIT_MS);
    observe(
      STEPS.S002,
      "S002-O01",
      missing.length === 0,
      `the cut list lists the lantern-2 issues: ${ISSUE_TITLES.join(", ")}`,
      `after ${WAIT_MS} ms ${page.url()} does not list: ${missing.join(", ")}`,
    );
  });

  await test.step("S003: save lantern-2/.roubo/roubo.yaml", async () => {
    const yaml = fs.readFileSync(CONFIG_FILE, "utf-8");
    fs.writeFileSync(
      CONFIG_FILE,
      yaml.replace(`displayName: ${DISPLAY_NAME}`, "displayName: Lantern Two"),
    );
    await observeNotice(page, STEPS.S003, APPLIED_NOTICE);
  });
});
