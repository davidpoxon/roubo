import { lastPty } from "../test/fake-pty.js";
import { openAgentSession, openSession, useLiveTerminal } from "../test/live-terminal.js";
import request from "supertest";
import { expect, it } from "vitest";
import router from "./running-sessions.js";
import { appWith } from "../test/app.js";
import { useScriptedAgent } from "../test/live-agents.js";
import { useLiveProjects } from "../test/live-projects.js";

const live = useLiveProjects();
const agent = useScriptedAgent({ id: "acme-agent", name: "Acme" });
useLiveTerminal();
const app = appWith("/api/running-sessions", router);

const list = () => request(app).get("/api/running-sessions").expect(200);

it("PU-TC-019 lists each running agent session and terminal of all benches, and none that ended", async () => {
  const project = { displayName: "Lantern" };
  live.addProject("lantern", { project: { name: "lantern", ...project } });
  live.addProject("other", { ports: { backend: { base: 6000 } } });
  const first = live.addBench({ id: 1, projectId: "lantern", workspacePath: live.dir });
  const second = live.addBench({ id: 2, projectId: "other", workspacePath: live.dir });

  const agents = [
    await openAgentSession(first, agent.id),
    await openAgentSession(second, agent.id),
  ];
  const terminal = openSession(second);
  const terminalPty = lastPty();

  const inFirst = {
    projectId: "lantern",
    projectName: "Lantern",
    benchId: 1,
    benchName: "Bench 1",
  };
  const inSecond = {
    projectId: "other",
    projectName: "Test Project",
    benchId: 2,
    benchName: "Bench 2",
  };
  const [one, two] = agents.map(({ session }) => session);
  expect((await list()).body).toEqual([
    { ...inFirst, sessionId: one.id, kind: "agent", label: one.label },
    { ...inSecond, sessionId: two.id, kind: "agent", label: two.label },
    { ...inSecond, sessionId: terminal.id, kind: "terminal", label: terminal.label },
  ]);

  for (const pty of [...agents.map(({ pty }) => pty), terminalPty]) {
    pty._emit("exit", { exitCode: 0 });
  }
  expect((await list()).body).toEqual([]);
});
