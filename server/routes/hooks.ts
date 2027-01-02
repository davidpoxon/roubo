import { Router } from "express";
import * as terminalService from "../services/terminal.js";
import * as notificationService from "../services/notification.js";
import * as benchManager from "../services/bench-manager.js";

const router = Router();

/** What a report of an agent says of its session, read from the event of the agent. */
interface AgentReport {
  type: string | undefined;
  // The ids of the tasks in flight and of the scheduled wakeups of the session. Each of
  // them wakes the agent, so a session that has one waits for it and not for the user.
  // Only the report of the end of a turn has such a list, which can be empty. Undefined
  // in each other report, and when the session has work but none of it has an id.
  work: string[] | undefined;
}

// The fields of an event that list such work. They are data of the event, so an agent
// that gives the same list another name adds it here.
const WORK_FIELDS = ["background_tasks", "session_crons"];

function readReport(event: unknown): AgentReport {
  if (typeof event !== "object" || event === null) return { type: undefined, work: undefined };
  const fields = event as Record<string, unknown>;
  const lists = WORK_FIELDS.map((name) => fields[name]).filter((list) => Array.isArray(list));
  const entries: unknown[] = lists.flat();
  // An entry with no id cannot be told from a later one, so it holds back no alert.
  const work = entries.flatMap((entry) => {
    const id = (entry as { id?: unknown } | null)?.id;
    return typeof id === "string" ? [id] : [];
  });
  // Work with no id at all is not the same as no work, which an empty list says.
  const saysWork = lists.length > 0 && (entries.length === 0 || work.length > 0);
  const type = fields.notification_type;
  return {
    type: typeof type === "string" ? type : undefined,
    work: saysWork ? work : undefined,
  };
}

/**
 * The report in a notifier payload: the event JSON of the agent, which the
 * notifier forwards as a string. A payload that is not a JSON object says nothing.
 */
function readPayload(payload: unknown): AgentReport {
  if (typeof payload !== "string") return readReport(payload);
  try {
    return readReport(JSON.parse(payload));
  } catch {
    return readReport(undefined);
  }
}

// The endpoint every `http-hook` agent descriptor POSTs its waiting events to.
// The path is a stable published contract that shipped plugin manifests already
// carry, so it keeps its name; nothing about the handler is agent-specific.
//
// The body is the event of the agent, unchanged. Its `notification_type` sets
// the attention of the session: a permission request asks, an idle prompt is
// idle (DCB-FR-054, see NOTIFICATION_TYPE_ATTENTION in the terminal service).
// Its `background_tasks` and `session_crons`, which the report of the end of a turn
// has, say that the session waits for its own work. Each notification raises the alert
// of today, but an idle one of the host of a live delivery of contract 3 (DCB-FR-055),
// the end of a turn of that host, and one of a session that waits for its own work
// (see noteWaitingNotification).
router.post("/claude-notification", (req, res) => {
  const { session_id } = req.body as { session_id?: unknown };

  if (!session_id || typeof session_id !== "string") {
    res.status(400).json({ error: "Missing or invalid session_id" });
    return;
  }

  const session = terminalService.getSession(session_id);
  if (!session) {
    // `session_id` is request-controlled, so it is passed as a console argument
    // rather than interpolated into the format string (js/tainted-format-string).
    console.warn("[hooks] rejected notification for unknown session %s", session_id);
    res.status(404).json({ error: "Session not found" });
    return;
  }

  // Agent-generic correlation (AP-FR-013): eligibility is the session's own
  // live-and-hook-wired state, not the name of the command it runs. This is
  // what rejects a forged or expired token: an exited session, or one restored
  // from disk after a restart, is still addressable by id but is no longer live
  // (AP-TC-084).
  if (!terminalService.isHookNotificationEligible(session_id)) {
    console.warn(
      "[hooks] rejected notification for session %s: not a live hook-wired agent session",
      session_id,
    );
    res.status(400).json({ error: "Session is not a live hook-wired agent session" });
    return;
  }

  const parsed = terminalService.parseBenchKey(session.benchKey);
  if (!parsed) {
    res.status(500).json({ error: "Invalid bench key format" });
    return;
  }

  const bench = benchManager.getBench(parsed.projectId, parsed.benchId);
  if (!bench) {
    res.status(404).json({ error: "Bench not found" });
    return;
  }

  try {
    const { type, work } = readReport(req.body);
    if (terminalService.noteWaitingNotification(bench, session_id, type, work)) {
      notificationService.createNotification(bench, "agent-waiting", session_id, {
        origin: "hook",
      });
    } else {
      notificationService.noteHookReport(session_id);
    }
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    return;
  }

  res.json({ status: "ok" });
});

/**
 * The receiving end of the `spawned-notifier` notification wiring (#1113).
 *
 * One agent-generic endpoint rather than a route per agent: the body carries a
 * correlation token, core trades it for the session that registered it at
 * launch, and nothing here knows which agent spawned the notifier. `payload` is
 * the event JSON the agent appended to the notifier's argv, as a string. Its
 * `notification_type`, `background_tasks` and `session_crons`, when the event has
 * them, are read as the handler above reads them (DCB-FR-054); each other field is
 * ignored, because the signal is the arrival, not the contents.
 *
 * Unauthenticated for the same reason its sibling is: the live correlation token
 * is the bearer, and it is spent the moment the session's PTY exits.
 */
router.post("/agent-notification", (req, res) => {
  const { token, payload } = req.body as { token?: unknown; payload?: unknown };

  if (!token || typeof token !== "string") {
    res.status(400).json({ error: "Missing or invalid token" });
    return;
  }

  const session = terminalService.resolveNotifierSession(token);
  if (!session) {
    // The token is request-controlled, so it is passed as a console argument
    // rather than interpolated into the format string (js/tainted-format-string).
    console.warn("[hooks] rejected notification for unknown correlation token %s", token);
    res.status(404).json({ error: "Correlation token not found" });
    return;
  }

  if (!terminalService.isNotifierNotificationEligible(token)) {
    console.warn(
      "[hooks] rejected notification for token %s: not a live notifier-wired agent session",
      token,
    );
    res.status(400).json({ error: "Token does not name a live notifier-wired agent session" });
    return;
  }

  const parsed = terminalService.parseBenchKey(session.benchKey);
  if (!parsed) {
    res.status(500).json({ error: "Invalid bench key format" });
    return;
  }

  const bench = benchManager.getBench(parsed.projectId, parsed.benchId);
  if (!bench) {
    res.status(404).json({ error: "Bench not found" });
    return;
  }

  try {
    // A turn-complete event is the agent handing control back, which is the same
    // user-facing state a waiting hook reports, so it reuses that notification
    // type rather than minting one the client has no rendering for.
    const { type, work } = readPayload(payload);
    if (terminalService.noteWaitingNotification(bench, session.id, type, work)) {
      notificationService.createNotification(bench, "agent-waiting", session.id, {
        origin: "hook",
      });
    } else {
      notificationService.noteHookReport(session.id);
    }
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    return;
  }

  res.json({ status: "ok" });
});

export default router;
