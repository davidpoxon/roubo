import { Router } from "express";
import type { RunningSession } from "@roubo/shared";
import * as benchManager from "../services/bench-manager.js";
import * as projectRegistry from "../services/project-registry.js";
import * as terminalService from "../services/terminal.js";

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
