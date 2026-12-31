import { Router } from "express";
import * as benchManager from "../services/bench-manager.js";
import * as projectRegistry from "../services/project-registry.js";
import * as terminalService from "../services/terminal.js";

/** One agent session or terminal whose process runs now. */
export interface RunningSession {
  projectId: string;
  projectName: string;
  benchId: number;
  /** The name that the app shows for the bench, such as `Bench 3`. */
  benchName: string;
  sessionId: string;
  kind: "agent" | "terminal";
  label: string;
}

const router = Router();

router.get("/", (_req, res) => {
  const running = benchManager.getBenches().flatMap(({ projectId, id: benchId }) => {
    const project = projectRegistry.getProject(projectId);
    const projectName = project?.config?.project?.displayName ?? projectId;
    return terminalService
      .getSessions(projectId, benchId)
      .filter((session) => session.status === "live")
      .map((session): RunningSession => ({
        projectId,
        projectName,
        benchId,
        benchName: `Bench ${benchId}`,
        sessionId: session.id,
        kind: session.agentPluginId === undefined ? "terminal" : "agent",
        label: session.label,
      }));
  });
  res.json(running);
});

export default router;
