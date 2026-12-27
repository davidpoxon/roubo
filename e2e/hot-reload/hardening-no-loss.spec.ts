import { expect, test, type APIRequestContext } from "@playwright/test";
import type { Bench } from "@roubo/shared";
import {
  CLAUDE_PLUGIN_ID,
  consentAgent,
  waitForAvailableAgents,
} from "../agent-plugins/_support/agent-env.js";
import { listSessions, readBenches } from "../e2e-flow/_support/benches.js";
import {
  IDLE_BENCH,
  noticesOf,
  openPage,
  PROJECT_ID,
  setUpProject,
  SURFACES,
  tearDownProject,
  untilTrue,
} from "./hardening-surfaces.js";

// HR-TC-039 (HR-NFR-005): a change of each input leaves a terminal, an agent
// session and a component of a running bench as they were. One bench holds all
// three while each input changes in turn, and after each change the shell of the
// terminal answers with the same process id and has its scrollback, the agent
// session has the same id and is live, and the component is the same process.
//
// The component is one of the plugin that the test updates. HR-TC-012 has the
// update of a plugin whose component is a container.

const MARK = "the-scrollback-stays";

/** What a person who opens the terminal now sees, and then types. */
class TerminalView {
  private text = "";
  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener("message", ({ data }) => {
      const frame = JSON.parse(String(data)) as { type: string; lines?: string[]; data?: string };
      if (frame.type === "replay") this.text += (frame.lines ?? []).join("");
      if (frame.type === "output") this.text += frame.data ?? "";
    });
  }

  static async open(baseURL: string, sessionId: string): Promise<TerminalView> {
    const url = new URL(`/ws/terminal/${sessionId}`, baseURL.replace(/^http/, "ws"));
    const view = new TerminalView(new WebSocket(url));
    await untilTrue(
      `the terminal ${sessionId} opens`,
      async () => view.socket.readyState === WebSocket.OPEN,
    );
    return view;
  }

  type(line: string): void {
    this.socket.send(JSON.stringify({ type: "input", data: `${line}\r` }));
  }

  /** Wait until the terminal shows `pattern`, and answer the match. */
  async shows(pattern: RegExp): Promise<RegExpExecArray> {
    let match: RegExpExecArray | null = null;
    await untilTrue(
      `the terminal shows ${pattern}`,
      async () => (match = pattern.exec(this.text)) !== null,
    );
    if (match === null) throw new Error(`the terminal does not show ${pattern}`);
    return match;
  }

  close(): void {
    this.socket.close();
  }
}

/** Open the terminal, and answer the process id that its shell gives for itself. */
async function shellPid(baseURL: string, sessionId: string, question: string): Promise<string> {
  const view = await TerminalView.open(baseURL, sessionId);
  try {
    // The shell puts the parts together, so the typed line does not match.
    view.type(`echo ${question}"="$$"."`);
    return (await view.shows(new RegExp(`${question}=(\\d+)\\.`)))[1];
  } finally {
    view.close();
  }
}

async function scrollbackHasMark(baseURL: string, sessionId: string): Promise<void> {
  const view = await TerminalView.open(baseURL, sessionId);
  try {
    await view.shows(new RegExp(MARK));
  } finally {
    view.close();
  }
}

/** True while a process with this id runs. */
function runs(pid: number | undefined): boolean {
  try {
    return pid !== undefined && process.kill(pid, 0);
  } catch {
    return false;
  }
}

/** A new bench with its component started. */
async function startBench(request: APIRequestContext): Promise<number> {
  const created = await request.post(`/api/projects/${PROJECT_ID}/benches`, { data: {} });
  expect(created.status(), `POST a bench of ${PROJECT_ID}`).toBe(201);
  const { id } = (await created.json()) as Bench;
  const read = async () => (await readBenches(request, PROJECT_ID)).find((b) => b.id === id);
  await untilTrue("the bench is set up", async () => {
    const status = (await read())?.status;
    return status !== undefined && status !== "preparing";
  });
  // A bench that was set up with the auto-start on is already starting.
  if ((await read())?.components.web?.status === "stopped") {
    await request.post(`/api/projects/${PROJECT_ID}/benches/${id}/start`, { data: {} });
  }
  await untilTrue("the component runs", async () => {
    const web = (await read())?.components.web;
    return web?.status === "running" && runs(web.pid);
  });
  return id;
}

async function openSession(
  request: APIRequestContext,
  benchId: number,
  data: object,
): Promise<string> {
  const opened = await request.post(`/api/projects/${PROJECT_ID}/benches/${benchId}/terminals`, {
    data,
  });
  expect(opened.status(), `POST a session of bench ${benchId}`).toBe(201);
  return ((await opened.json()) as { sessionId: string }).sessionId;
}

test.beforeEach(() => test.setTimeout(90_000));
test.afterEach(({ request }) => tearDownProject(request));

test("HR-TC-039: a change of each input keeps the terminal, the agent session and the component", async ({
  page,
  request,
  baseURL,
}) => {
  if (baseURL === undefined) throw new Error("the project has no baseURL");
  const configFile = await setUpProject(request, [CLAUDE_PLUGIN_ID]);
  await consentAgent(request, CLAUDE_PLUGIN_ID);
  await waitForAvailableAgents(request, [CLAUDE_PLUGIN_ID]);
  const benchId = await startBench(request);
  expect(benchId, "the bench is not the idle one").toBe(IDLE_BENCH + 1);
  const terminal = await openSession(request, benchId, {});
  const agent = await openSession(request, benchId, { agentPluginId: CLAUDE_PLUGIN_ID });

  /** Each of the three, as it is now. */
  async function live(question: string) {
    const bench = (await readBenches(request, PROJECT_ID)).find(({ id }) => id === benchId);
    const web = bench?.components.web;
    const sessions = await listSessions(request, { projectId: PROJECT_ID, benchId });
    return {
      shell: await shellPid(baseURL as string, terminal, question),
      sessions: sessions.map(({ id, status }) => ({ id, status })).sort(byId),
      web: { status: web?.status, pid: web?.pid, runs: runs(web?.pid) },
    };
  }

  const before = await live("before");
  expect(before).toMatchObject({
    sessions: [
      { id: terminal, status: "live" },
      { id: agent, status: "live" },
    ].sort(byId),
    web: { status: "running", runs: true },
  });
  const first = await TerminalView.open(baseURL, terminal);
  first.type(`echo ${MARK}`);
  await first.shows(new RegExp(MARK));
  first.close();
  await openPage(page, `/projects/${PROJECT_ID}/benches/${benchId}`);

  for (const surface of SURFACES) {
    await test.step(`a change of ${surface.name}`, async () => {
      surface.save(1, configFile);
      await expect(noticesOf(page, surface.notice(1))).toBeVisible({ timeout: 10_000 });

      expect(await live(`after-${surface.name}`), `after a change of ${surface.name}`).toEqual(
        before,
      );
      await scrollbackHasMark(baseURL, terminal);
    });
  }
});

function byId(a: { id: string }, b: { id: string }): number {
  return a.id.localeCompare(b.id);
}
