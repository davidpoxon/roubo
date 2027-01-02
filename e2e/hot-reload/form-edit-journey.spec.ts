import fs from "node:fs";
import path from "node:path";
import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import { waitUntil } from "../agent-plugins/_support/tolerated-wait.js";
import { makeObserve, type JourneyStep } from "../component-plugins/_support/step-runner.js";
import { readBenches } from "../e2e-flow/_support/benches.js";
import { registerFixtureProject } from "../e2e-flow/_support/scenario.js";
import { enableTestBench, openCasesReview } from "../e2e-flow/_support/testbench-page.js";
import { TC_001_PLAN, TESTBENCH_SPEC_SLUG } from "../e2e-flow/_support/testbench-plan.js";
import { enableProcessPlugin, noticeTexts } from "./_support/input-changes.js";
import type { Bench } from "@roubo/shared";

// HR-TC-035 (HR-US-008): the integration-level drift guard for the hot-reload
// journey "an apply while editing a form refreshes only affected data and keeps
// the form text". It runs against the BUILT app.
//
// The assertions follow the authoritative e2e_flow steps of the case, and each
// one routes through the FR-020 failure-output contract
// (../component-plugins/_support/step-runner.ts): a failure names the diverged
// step, the expected versus actual at that step, and the owning slice(s).
//
// The case has a notes field and a log pane on one screen, and the app has them
// on two tabs of a TestBench that are never mounted together. So bench 2 is open
// in two pages: one holds the unsaved note, the other the scrolled log pane, and
// one save must leave both as they are. Each page has a browser context of its
// own, so that it does not open on the bench tab that the other one chose: a page
// reads that choice from localStorage, which the pages of one context share.
//
// The bench detail also reads some routes on a timer, with or without a save.
// TIMED_POLLS names them, and the network observation leaves them out.

const observe = makeObserve("HR-TC-035");

const PROJECT_ID = "lantern";
const BENCH_ID = 2;
const DETAIL_URL = `/projects/${PROJECT_ID}/benches/${BENCH_ID}`;
const NOTE = "draft note";
const NOTICE_TEXT = `Project ${PROJECT_ID}: roubo.yaml applied.`;
const NOTICE_BUDGET_MS = 2_000;
// An applied notice goes by itself after 8 s (INPUT_NOTICE_TIMEOUT_MS in
// client/src/lib/input-changed.ts), so a dismissal has to be faster than that.
const NOTICE_TIMEOUT_MS = 8_000;
const OLD_NAME = "Roubo E2E Fixture";
const NEW_NAME = "Lantern after the save";
const LOG_LINES = 120;
// Prints more lines than the log pane shows, then stays up and silent. A new
// line would scroll the pane to its end, which is not what the case is about.
const LOG_COMMAND = `seq -f 'hr-tc-035 line %g' 1 ${LOG_LINES}; exec sleep 300`;

const API_BENCH = `/api/projects/${PROJECT_ID}/benches/${BENCH_ID}`;
const PROJECTS = "/api/projects";
const RAW_CONFIG = `/api/projects/${PROJECT_ID}/config/raw`;
const BENCHES = ["/api/benches", `/api/projects/${PROJECT_ID}/benches`];
/** What the bench detail reads on a timer: the logs every 3 s, the others every 5 s. */
const TIMED_POLLS = [
  API_BENCH,
  `${API_BENCH}/tools`,
  `${API_BENCH}/terminals`,
  `${API_BENCH}/components/app/logs`,
  "/api/plugins",
];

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
} as const;

const STEPS: Record<string, JourneyStep> = {
  S001: {
    id: "S001",
    instruction:
      "Open bench 2's detail, scroll to the log pane, and type 'draft note' into the notes field without saving",
    owners: [SLICE.events],
  },
  S002: {
    id: "S002",
    instruction: "Save lantern/.roubo/roubo.yaml in an editor",
    owners: [SLICE.events, SLICE.configWatch],
  },
  S003: {
    id: "S003",
    instruction: "Click the notice's dismiss control",
    owners: [SLICE.events],
  },
};

interface ApiRequest {
  at: number;
  method: string;
  path: string;
}

/** One page on bench 2, with each API request and each navigation that it made. */
interface Viewer {
  label: string;
  page: Page;
  requests: ApiRequest[];
  navigations: string[];
}

async function openViewer(browser: Browser, label: string): Promise<Viewer> {
  // Wide enough for the notes rail to be beside the case, and not in a drawer.
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await context.newPage();
  const viewer: Viewer = { label, page, requests: [], navigations: [] };
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (!pathname.startsWith("/api/")) return;
    viewer.requests.push({ at: Date.now(), method: request.method(), path: pathname });
  });
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) viewer.navigations.push(frame.url());
  });
  const stream = page.waitForResponse((r) => r.url().includes("/api/notifications/stream"));
  const res = await page.goto(DETAIL_URL);
  expect(res?.status(), `GET ${DETAIL_URL} (${label})`).toBe(200);
  await stream;
  return viewer;
}

const isBenchesRead = ({ method, path: p }: ApiRequest) => method === "GET" && BENCHES.includes(p);

/** Not a read of projects, raw-config or benches, and not a timed poll of the page. */
function isUnexpected({ method, path: p }: ApiRequest): boolean {
  return method !== "GET" || ![PROJECTS, RAW_CONFIG, ...BENCHES, ...TIMED_POLLS].includes(p);
}

/**
 * Whether a save now can be told from the timers: the page has loaded all its
 * data, and its next timed read of the benches is 2 s or more away.
 */
function betweenPolls({ requests }: Viewer): boolean {
  const now = Date.now();
  const lastBenches = requests.filter(isBenchesRead).at(-1)?.at ?? 0;
  return now - lastBenches < 3_000 && !requests.some((r) => isUnexpected(r) && now - r.at < 1_000);
}

/** The requests that differ from what the save may cause, or "" when there are none. */
function refetchDivergence(requests: ApiRequest[]): string {
  const problems = requests.filter(isUnexpected).map((r) => `${r.method} ${r.path}`);
  const projects = requests.filter((r) => r.method === "GET" && r.path === PROJECTS);
  if (projects.length === 0) problems.push("no read of projects");
  // One refresh starts both reads, and no timed read of the benches is due then.
  const together = requests
    .filter(isBenchesRead)
    .some((b) => projects.some((p) => Math.abs(p.at - b.at) < 500));
  if (!together) problems.push("no read of benches with the read of projects");
  return problems.join(", ");
}

const noticeOn = (page: Page): Locator =>
  page.getByTestId("input-change-notices").getByRole("status").filter({ hasText: NOTICE_TEXT });

/** The text of the notes field, also when the field is gone. */
async function readNote(field: Locator): Promise<string> {
  return (await field.count()) === 1 ? JSON.stringify(await field.inputValue()) : "no notes field";
}

/** The scroll offset of the log pane and of each element around it. */
async function readScroll(line: Locator): Promise<string> {
  if ((await line.count()) !== 1) return "no log pane";
  const offsets = await line.evaluate((el) => {
    const tops: number[] = [];
    for (let node = el.parentElement; node !== null; node = node.parentElement) {
      tops.push(node.scrollTop);
    }
    return tops;
  });
  return offsets.join("/");
}

async function readBench(request: APIRequestContext): Promise<Bench | undefined> {
  return (await readBenches(request, PROJECT_ID)).find((bench) => bench.id === BENCH_ID);
}

/** Bench 2 as a running TestBench whose `app` component has filled its log. */
async function startBenchTwo(request: APIRequestContext): Promise<void> {
  const create = await request.post(`/api/projects/${PROJECT_ID}/benches`, {
    data: {
      variant: "testbench",
      focusedSpecPath: `.specifications/${TESTBENCH_SPEC_SLUG}/test-cases.json`,
    },
  });
  expect(create.status(), "precondition: POST a TestBench").toBe(201);
  expect(((await create.json()) as Bench).id, "precondition: the TestBench is bench 2").toBe(
    BENCH_ID,
  );
  await expect
    .poll(async () => (await readBench(request))?.status, {
      message: "precondition: bench 2 finishes setting up",
      timeout: 30_000,
    })
    .not.toBe("preparing");
  // A bench that was set up with auto-start on already starts its components.
  const startNeeded = (await readBench(request))?.components.app?.status === "stopped";
  const startStatus = startNeeded
    ? (await request.post(`${API_BENCH}/start`, { data: {} })).status()
    : 200;
  expect(startStatus, "precondition: POST start bench 2").toBe(200);
  await expect
    .poll(
      async () => {
        const bench = await readBench(request);
        return `${bench?.status}, app ${bench?.components.app?.status}`;
      },
      { message: "precondition: bench 2 is active", timeout: 30_000 },
    )
    .toBe("active, app running");
}

let viewers: Viewer[] = [];

test.beforeEach(async ({ request }) => {
  const res = await request.post("/test/__reset", { data: {} });
  expect(res.status(), "POST /test/__reset").toBe(200);
});

test.afterEach(async ({ request }) => {
  for (const { page } of viewers) await page.context().close();
  viewers = [];
  // Stop the bench, so its component does not outlive the test.
  if ((await readBench(request)) !== undefined) {
    await request.post(`${API_BENCH}/stop`, { data: {} });
  }
});

test("HR-TC-035: a roubo.yaml save while a note is being written refreshes only projects, raw-config and benches, and keeps the note and the scroll position (S001-S003)", async ({
  browser,
  request,
}) => {
  test.setTimeout(90_000);
  await enableTestBench(request);
  await enableProcessPlugin(request);
  const { repoPath } = await registerFixtureProject(request, {
    projectId: PROJECT_ID,
    gitInit: true,
    seedSpecs: [{ slug: TESTBENCH_SPEC_SLUG, testCases: TC_001_PLAN }],
    // Bench 1 only takes the first number, so it needs no worktree.
    seedBenches: [
      {
        assignedIssue: {
          number: 1,
          integrationId: "github-com",
          externalId: "acme/widgets#1",
          title: "The first bench",
        },
      },
    ],
  });
  const configFile = path.join(repoPath, ".roubo", "roubo.yaml");
  const original = fs.readFileSync(configFile, "utf-8");
  const withLogs = original.replace(
    'command: "true"\n',
    `command: ${JSON.stringify(LOG_COMMAND)}\n      shell: true\n`,
  );
  expect(withLogs, "precondition: the fixture has an 'app' command to replace").not.toBe(original);
  fs.writeFileSync(configFile, withLogs);
  await expect
    .poll(async () => (await request.get(`/api/projects/${PROJECT_ID}/config`)).text(), {
      message: "precondition: the project has the 'app' command that fills the log",
      timeout: 10_000,
    })
    .toContain("hr-tc-035 line");
  await startBenchTwo(request);

  const [notes, logs] = await Promise.all([
    openViewer(browser, "the page with the note"),
    openViewer(browser, "the page with the log pane"),
  ]);
  viewers = [notes, logs];
  const noteField = notes.page.getByRole("textbox", { name: "Add a note" });
  // The line of the log whose parent is the pane that scrolls.
  const logLine = logs.page.getByText("hr-tc-035 line 1", { exact: true });
  let scrollBefore = "";

  await test.step("S001: open bench 2's detail, scroll to the log pane, and type 'draft note' into the notes field", async () => {
    await logs.page.getByRole("tab", { name: "Components" }).click();
    await logs.page.getByRole("button", { name: "Logs", exact: true }).click();
    await expect(
      logs.page.getByText(`hr-tc-035 line ${LOG_LINES}`, { exact: true }),
      "the log pane shows the output of 'app'",
    ).toBeVisible();
    // Neither end of the pane, so that a jump to the start and one to the end both show.
    const pane = await logLine.locator("..").evaluate((el) => {
      el.scrollIntoView({ block: "nearest" });
      el.scrollTop = 400;
      return { top: el.scrollTop, end: el.scrollHeight - el.clientHeight };
    });
    scrollBefore = await readScroll(logLine);
    observe(
      STEPS.S001,
      "S001-O01",
      pane.top > 0 && pane.top < pane.end,
      "the log pane of bench 2 is scrolled to a place between its start and its end",
      `scrolled to ${pane.top} of ${pane.end}`,
    );

    await openCasesReview(notes.page);
    await notes.page.getByTestId("case-row").filter({ hasText: TC_001_PLAN.cases[0].id }).click();
    await noteField.pressSequentially(NOTE);
    const note = await readNote(noteField);
    observe(
      STEPS.S001,
      "S001-O02",
      note === JSON.stringify(NOTE),
      `the notes field of bench 2 reads '${NOTE}', and the note is not saved`,
      note,
    );
  });

  let shownAt: (number | null)[] = [];
  let navigationsBefore: number[] = [];

  await test.step("S002: save lantern/.roubo/roubo.yaml in an editor", async () => {
    // Two timers of 5 s always leave a stretch of 2.5 s or more with no read, so
    // this wait ends within one period of the timers.
    await waitUntil(async () => viewers.every(betweenPolls), 12_000);
    navigationsBefore = viewers.map(({ navigations }) => navigations.length);
    const requestsBefore = viewers.map(({ requests }) => requests.length);
    const savedAt = Date.now();
    fs.writeFileSync(configFile, withLogs.replace(OLD_NAME, NEW_NAME));

    shownAt = await Promise.all(
      viewers.map(({ page }) =>
        noticeOn(page)
          .waitFor({ state: "visible", timeout: 5_000 })
          .then(
            () => Date.now(),
            () => null,
          ),
      ),
    );
    for (const [i, { label, page }] of viewers.entries()) {
      const shown = shownAt[i];
      observe(
        STEPS.S002,
        "S002-O01",
        shown !== null && shown - savedAt <= NOTICE_BUDGET_MS,
        `within ${NOTICE_BUDGET_MS} ms a notice reads '${NOTICE_TEXT}' on ${label}`,
        shown === null
          ? `after 5000 ms: ${await noticeTexts(page)}`
          : `the notice showed after ${shown - savedAt} ms`,
      );
    }

    // The new name in the title bar shows that the page has drawn the new data.
    await waitUntil(async () => {
      const drawn = await Promise.all(
        viewers.map(({ page }) =>
          page.getByRole("heading", { name: NEW_NAME }).first().isVisible(),
        ),
      );
      return drawn.every(Boolean);
    }, 2_000);
    // Then watch for a request that the save must not cause.
    const sinceSave = () => viewers.map(({ requests }, i) => requests.slice(requestsBefore[i]));
    await waitUntil(async () => sinceSave().flat().some(isUnexpected), 1_000);

    const note = await readNote(noteField);
    observe(
      STEPS.S002,
      "S002-O02",
      note === JSON.stringify(NOTE),
      `the notes field still reads '${NOTE}'`,
      note,
    );

    const scrollAfter = await readScroll(logLine);
    observe(
      STEPS.S002,
      "S002-O03",
      scrollAfter === scrollBefore,
      `the scroll position is unchanged (${scrollBefore}, from the log pane outward)`,
      scrollAfter,
    );

    for (const [i, requests] of sinceSave().entries()) {
      const divergence = refetchDivergence(requests);
      observe(
        STEPS.S002,
        "S002-O04",
        divergence === "",
        `${viewers[i].label} reads projects and benches again, and nothing else but raw-config and its timed polls`,
        `${divergence}; since the save: ${requests.map((r) => `${r.method} ${r.path} +${r.at - savedAt} ms`).join(", ") || "no request"}`,
      );
    }
  });

  await test.step("S003: click the notice's dismiss control", async () => {
    for (const [i, { label, page, navigations }] of viewers.entries()) {
      const notice = noticeOn(page);
      const clicked = await notice
        .getByRole("button", { name: "Dismiss" })
        .click({ timeout: 2_000 })
        .then(
          () => true,
          () => false,
        );
      await waitUntil(async () => (await notice.count()) === 0, 2_000);
      const gone = (await notice.count()) === 0;
      const age = Date.now() - (shownAt[i] ?? 0);
      observe(
        STEPS.S003,
        "S003-O01",
        clicked && gone && age < NOTICE_TIMEOUT_MS,
        `the click takes the notice off ${label}, before it goes by itself after ${NOTICE_TIMEOUT_MS} ms`,
        `${clicked ? "clicked" : "no dismiss control to click"}; ${gone ? "gone" : "still shown"} ${age} ms after it showed`,
      );

      const moved = navigations.slice(navigationsBefore[i]);
      observe(
        STEPS.S003,
        "S003-O02",
        moved.length === 0 && new URL(page.url()).pathname === DETAIL_URL,
        `${label} did not navigate from ${DETAIL_URL}`,
        `at ${page.url()}; navigations since the save: ${moved.join(", ") || "none"}`,
      );
    }
  });
});
