import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import * as pty from "node-pty";
import type { WebSocket } from "ws";
import type {
  Bench,
  TerminalSession,
  PersistedTerminalSession,
  AgentLaunchFailure,
  ResolvedTheme,
  SessionUnexpectedExit,
} from "@roubo/shared";
import type {
  AgentPosture,
  WaitingDetectionSpec,
} from "@roubo/shared/agent-launch-descriptor-schema";
import { REDRAW_WINDOW_MS, createTerminalDataReader, type TerminalDataKind } from "@roubo/shared";
import { AgentPostureSchema } from "@roubo/shared/agent-launch-descriptor-schema";
import { atomicWrite, getRouboDir } from "./state.js";
import { AgentCommandNotFoundError, getLoginShell, resolveAgentCommand } from "./env.js";
import { ensureNotifierInstalled } from "./agent-notifier.js";
import * as notificationService from "./notification.js";
import * as benchManager from "./bench-manager.js";
import { broadcastDeliveryFrame } from "./sse.js";
import { resolveTemplate, type ResolvedTemplateContext } from "./config-parser.js";
import {
  collectWorkspaceWrites,
  executeWorkspaceWrites,
  joinShellCommand,
  resolveWriteTemplates,
} from "./agent-launch-executor.js";
import {
  prepareAgentLaunch,
  type AgentConfigLayers,
  type LaunchPermissions,
} from "./agent-launch-pipeline.js";
import {
  AgentLaunchFailureError,
  classifyLaunchExit,
  classifySessionExit,
  compatibilityNotice,
  hostInstallBrokenFailure,
  missingBinaryFailure,
  workspaceUnavailableFailure,
  type AgentLaunchContextInfo,
} from "./agent-launch-failure.js";
import type { AgentVersionProbeResult } from "./agent-version-probe.js";
import { withSpawnHelperDiagnosis } from "./pty-preflight.js";
import { themeEnvHint } from "./launch-theme.js";
import { UUID_RE, assertSafeIdentifier, resolveWithin } from "../lib/safe-path.js";

const MAX_BUFFER_CHUNKS = 5000;
/** Cap on the child's own bytes kept for the early-exit classifier (see registerSession). */
const PTY_CAPTURE_LIMIT = 8192;
const FLUSH_DEBOUNCE_MS = 500;
const QUIESCENCE_DEBOUNCE_MS = 2000;
// An agent TUI redraws continuously while it's working, so a short debounce
// would fire false positives between streamed chunks. The longer window is
// purely a fallback for the waiting states a hook doesn't cover (e.g. an
// in-terminal question the agent never reports). A hook-driven agent plugin can
// override it with `capabilities.waitingDetection.quiescenceFallbackMs`.
const HOOK_QUIESCENCE_FALLBACK_MS = 8000;
// How long a session that ended its turn with work of its own in flight raises no
// waiting notification. No agent says whether a task ends by itself, so a dev server
// looks the same as a watch of the checks of a pull request: without a limit, it
// would hide a finished turn for as long as it runs.
const BACKGROUND_WAIT_LIMIT_MS = 15 * 60_000;
// What tells the work of an agent from the repaint of its screen, after the agent reported
// a wait (isRepaintOfWait): output that goes on for the limit, with no longer pause in it.
// Measured on live sessions of Claude Code 2.1.358: the repaint comes in bursts of 0.8
// seconds at most, and the next one 2.2 to 10 seconds later, so a window of time after the
// report does not cover it. An agent that works draws its screen ten times a second, or
// once a second when the user asked for reduced motion.
const REPAINT_PAUSE_MS = 1500;
const REPAINT_LIMIT_MS = 3000;
// Host-internal env vars that must not leak into bench sessions (issue #877).
// The packaged app sets ROUBO_PRODUCTION on its own process and publishes its
// bound ROUBO_PORT back into process.env; with ROUBO_PRODUCTION inherited, a dev
// or e2e server started inside a bench resolves state to the real ~/.roubo and
// mutates it at boot while the app is running. Both are consumed server-side
// only, so bench terminals never need them.
const HOST_INTERNAL_ENV_KEYS = new Set(["ROUBO_PRODUCTION", "ROUBO_PORT"]);
// The port `{{port}}` resolves to when the server has not published its bound
// port yet. It is exactly why ROUBO_PORT is stripped from every child env above:
// core tells the agent the port, the agent never inherits it.
const DEFAULT_ROUBO_PORT = "3335";

/**
 * The environment every bench PTY starts from: the server's own env minus the
 * host-internal keys, plus the theme hint when the theme is known (#1383).
 */
function basePtyEnv(appTheme: ResolvedTheme | undefined): Record<string, string> {
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        (e): e is [string, string] => e[1] !== undefined && !HOST_INTERNAL_ENV_KEYS.has(e[0]),
      ),
    ),
    ...themeEnvHint(appTheme),
  };
}

class CircularBuffer<T> {
  private items: (T | undefined)[];
  private head = 0;
  private count = 0;

  constructor(private capacity: number) {
    this.items = new Array(capacity);
  }

  push(item: T): void {
    const index = (this.head + this.count) % this.capacity;
    if (this.count === this.capacity) {
      this.head = (this.head + 1) % this.capacity;
    } else {
      this.count++;
    }
    this.items[index] = item;
  }

  toArray(): T[] {
    const result: T[] = [];
    for (let i = 0; i < this.count; i++) {
      result.push(this.items[(this.head + i) % this.capacity] as T);
    }
    return result;
  }

  get length(): number {
    return this.count;
  }

  static from<T>(items: T[], capacity: number): CircularBuffer<T> {
    const buf = new CircularBuffer<T>(capacity);
    // If items exceed capacity, only keep the most recent
    const start = Math.max(0, items.length - capacity);
    for (let i = start; i < items.length; i++) {
      buf.push(items[i]);
    }
    return buf;
  }
}
const PING_INTERVAL_MS = 30_000;
const PONG_TIMEOUT_MS = 10_000;
// How long the PTY keeps the size of a viewer that left. A page that reloads or
// lost its connection is back within it: the client connects again after 1.2
// seconds at most.
const RESTORE_SIZE_DELAY_MS = 2_000;
const MAX_CLI_PROMPT_LENGTH = 100_000;
const SESSIONS_DIR = path.join(getRouboDir(), "terminal-sessions");

// One socket attached to a session, with its own heartbeat. A session takes
// several viewers at once, such as the bench's Terminal tab open in two
// windows.
interface Viewer {
  pingTimer: ReturnType<typeof setInterval> | null;
  pongDeadline: ReturnType<typeof setTimeout> | null;
  // How many `resize-applied` frames went to this socket. The viewer sends back
  // how many it has seen, which shows a frame that was still on its way.
  resizesSent: number;
  // Whether the user cannot see the viewer: it is in a hidden panel or tab, or its
  // page is in the background. A viewer says so itself, and is visible until then.
  hidden: boolean;
  // Tells the input of the user from what the terminal of the viewer sends for a
  // look or a query. It gets each `input` message of the socket, in order.
  readData: (data: string) => TerminalDataKind;
}

interface PtySize {
  cols: number;
  rows: number;
}

interface InternalSession {
  session: TerminalSession;
  pty: pty.IPty | null;
  // Every socket attached to the session. Each gets the replay and the live
  // output, and any of them can send input; one closing leaves the others and
  // the session as they are.
  viewers: Map<WebSocket, Viewer>;
  // The size that each attached viewer sent last, the newest one at the end. Before
  // them are the sizes that a viewer only told and never sent. A viewer in a hidden
  // panel may have done neither.
  sizes: Map<WebSocket, PtySize>;
  // Set while the PTY keeps the size of a viewer that left (scheduleRestoreSize).
  restoreSizeTimer: ReturnType<typeof setTimeout> | null;
  buffer: CircularBuffer<string>;
  // How many chunks were written into the PTY as input: what a viewer typed
  // through its socket and what core wrote with writeToSession, without what its
  // terminal sends for a look or a query (TerminalDataKind). Only the count is
  // kept, never the input itself, because typed input can hold a secret that the
  // terminal never echoed. A test can read it to show that no input was typed into
  // a session (SB-FR-022). It is kept in memory only, so a session restored after a
  // restart has null: its input count is not known.
  inputCount: number | null;
  exitCode: number | null;
  quiescenceTimer: ReturnType<typeof setTimeout> | null;
  // Timestamps used to gate quiescence-driven notifications: we only re-notify
  // for an idle window when fresh PTY output has arrived since the last
  // notification, from quiescence or from a hook. Cleared when output or input
  // drops a notification, so the next idle window can notify again. A redraw and a
  // repaint (isRepaintOfWait) are no fresh output here: after the user dismissed a wait,
  // each would else raise that wait again.
  lastOutputAt: number | null;
  lastNotifiedAt: number | null;
  // When the program last got a new size, a report of a look, such as a focus report
  // or a scroll of the mouse, or text of core that the user has yet to submit. It can
  // answer each one with a redraw, and that output does not end a wait (isRedraw).
  redrawAskedAt: number | null;
  // Whether a viewer can lack what the program got at that time: several viewers were
  // attached, of which one can be gone when the redraw comes, or core wrote the text
  // (isRedrawToMark).
  redrawUnseen: boolean;
  // Set from a report of a wait that raised a notification until the wait ends. It has the
  // first and the last time of the output since then that goes on with no long pause, or
  // null when there is none.
  reportedWait: { output: { since: number; last: number } | null } | null;
  // Whether the user clicked since the last report of a wait, in a program that does
  // not show whether the click was an answer. Output that is no redraw then says that
  // it was, and ends the attention too.
  clickMayAnswer: boolean;
  // Notification wiring resolved once at launch from the agent's declared
  // capabilities (AP-FR-013). Core reads these instead of sniffing the command
  // name, so a hook POST correlates on live session identity and the quiescence
  // debounce is the agent's declared one.
  //
  // `hookNotification` is true when the agent POSTs waiting events to core's
  // hook endpoint (`capabilities.notification.kind === "http-hook"`).
  // `waitingDetection` is the agent's declared detection spec, absent when
  // the agent declares none.
  hookNotification: boolean;
  // The resolved correlation token for a `spawned-notifier` (#1113) or
  // `file-notifier` (#1264) agent, absent for every other session. Unlike the http-hook path, whose
  // `correlation.source: "agent-native"` makes the session id itself the token,
  // this token is whatever the plugin's `correlation.template` resolved to, so
  // it is registered in `notifierTokens` and traded back for this session when
  // the spawned program calls home.
  notifierCorrelation?: string;
  waitingDetection?: WaitingDetectionSpec;
  // Set when this session's PTY exit was classified as a launch failure
  // (AP-FR-015). Replayed to every WebSocket that attaches afterwards, so the
  // error panel survives a reconnect rather than only reaching whoever happened
  // to be listening at the moment the process died.
  launchFailure?: AgentLaunchFailure;
  // Set just before Roubo itself kills this session's PTY (tab closed, bench torn
  // down, app quit). The PTY's exit arrives afterwards, and this is the only thing
  // that tells it apart from the agent dying on its own: the exit handler records,
  // logs and raises an unexpected-exit notice for nothing on a deliberate end. The
  // caller's own exit hook is unaffected, so a closed tab still raises what it
  // always did.
  deliberateEnd?: boolean;
  // What the session asks of the operator, from the type of its last waiting
  // notification (DCB-FR-054), or null when nothing is known. Kept in memory
  // only: a session restored after a restart is not live, so it asks nothing.
  attention: SessionAttention | null;
  // Whether the agent has sent a notification of a type that the table of
  // NOTIFICATION_TYPE_ATTENTION holds. Only then does a quiet terminal of a
  // live v3 host raise no alert (DCB-FR-055): without the type, an idle
  // session and a permission request look equal.
  sendsNotificationType: boolean;
  // Set while the session ended its turn but waits for its own background work, which
  // wakes it (noteWaitingNotification). `work` holds the ids of that work. `timer` runs
  // until BACKGROUND_WAIT_LIMIT_MS is over, and is null after that: the wait then holds
  // back no notification.
  backgroundWait: { work: readonly string[]; timer: ReturnType<typeof setTimeout> | null } | null;
  // The ids of the work that outlasted the limit: a notification was raised while it was
  // still in flight. Such work, like a dev server, holds back no notification again.
  outlastedWork: Set<string>;
}

const sessions = new Map<string, InternalSession>();
// Correlation token -> session id, for the two notifier wirings only. The
// http-hook path needs no such registry: its token IS the session id.
const notifierTokens = new Map<string, string>();
const flushTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** Drop a removed session's correlation token so it can never be traded again. */
function forgetNotifierToken(internal: InternalSession): void {
  const token = internal.notifierCorrelation;
  if (token !== undefined && notifierTokens.get(token) === internal.session.id) {
    notifierTokens.delete(token);
  }
}

/**
 * Whether a correlation token is currently held by a session that is still live.
 *
 * A registration only conflicts while the incumbent can actually be notified.
 * The map keeps an exited session's entry until that session record is destroyed,
 * so presence in the map is not ownership: the same liveness test
 * `isNotifierNotificationEligible` applies decides who really holds it.
 */
function isNotifierTokenHeldByLiveSession(token: string): boolean {
  const ownerId = notifierTokens.get(token);
  if (ownerId === undefined) return false;
  const owner = sessions.get(ownerId);
  if (!owner) return false;
  return owner.pty !== null && owner.exitCode === null;
}

function ensureSessionsDir() {
  fs.mkdirSync(SESSIONS_DIR, { recursive: true });
}

function sessionFilePath(id: string): string {
  // Terminal session ids are server-generated UUIDs (randomUUID), but they reach this
  // module via WebSocket URLs too. Regex-validate so CodeQL recognises the sanitizer
  // before the id flows into resolveWithin.
  assertSafeIdentifier(id, UUID_RE, "sessionId");
  return resolveWithin(SESSIONS_DIR, `${id}.json`);
}

function benchKey(projectId: string, benchId: number): string {
  return `${projectId}:${benchId}`;
}

export function parseBenchKey(key: string): { projectId: string; benchId: number } | null {
  const colonIdx = key.indexOf(":");
  if (colonIdx === -1) return null;
  const benchId = parseInt(key.slice(colonIdx + 1), 10);
  if (isNaN(benchId)) return null;
  return { projectId: key.slice(0, colonIdx), benchId };
}

/**
 * `displayName` is the agent's own name, taken from its plugin manifest. When it
 * is supplied the label is generic: nothing here knows which agent it is
 * labelling (AP-FR-011). Without one the session is a plain shell terminal.
 */
function generateLabel(
  projectName: string,
  benchId: number,
  command?: string,
  displayName?: string,
): string {
  const benchSessions = Array.from(sessions.values()).filter(
    (s) => s.session.benchKey.endsWith(`:${benchId}`) && s.session.command === command,
  );
  const index = benchSessions.length + 1;
  if (displayName) {
    return `${displayName} ${index} - ${projectName} #${benchId}`;
  }
  return `Terminal ${index} - ${projectName} #${benchId}`;
}

/** Write one chunk of input into a live session's PTY, and count it. */
function writeInput(internal: InternalSession, data: string): void {
  if (!internal.pty) return;
  internal.pty.write(data);
  if (internal.inputCount !== null) internal.inputCount += 1;
}

function persistSession(id: string): void {
  const internal = sessions.get(id);
  if (!internal) return;

  ensureSessionsDir();
  const data: PersistedTerminalSession = {
    session: internal.session,
    buffer: internal.buffer.toArray(),
    persistedAt: new Date().toISOString(),
    ...(internal.launchFailure !== undefined && { launchFailure: internal.launchFailure }),
  };
  try {
    atomicWrite(sessionFilePath(id), JSON.stringify(data, null, 2));
  } catch {
    // Best-effort persistence: don't crash if disk write fails
  }
}

function deletePersistedSession(id: string): void {
  try {
    fs.unlinkSync(sessionFilePath(id));
  } catch {
    // File may not exist
  }
}

function scheduleBufferFlush(id: string): void {
  const existing = flushTimers.get(id);
  if (existing) clearTimeout(existing);

  flushTimers.set(
    id,
    setTimeout(() => {
      flushTimers.delete(id);
      persistSession(id);
    }, FLUSH_DEBOUNCE_MS),
  );
}

function cancelBufferFlush(id: string): void {
  const timer = flushTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    flushTimers.delete(id);
  }
}

// Whether output that arrives now is the redraw that a new size, a report of a look
// or unsubmitted text of core caused. It says nothing about the wait of the session: a
// look at a terminal must not end it. That matters most for a quiet host (isQuietHost), whose dropped
// permission request nothing raises again.
function isRedraw({ redrawAskedAt }: InternalSession): boolean {
  return redrawAskedAt !== null && Date.now() - redrawAskedAt < REDRAW_WINDOW_MS;
}

function noteRedrawAsked(internal: InternalSession, { byCore = false } = {}): void {
  internal.redrawAskedAt = Date.now();
  internal.redrawUnseen = byCore || internal.viewers.size > 1;
}

// Notes output that arrives now, and says whether it is only the repaint of the prompt
// that an agent does after it reported a wait. The repaint comes right after the report
// and again many seconds later, so its time tells nothing. An agent that works keeps its
// output coming, so output that goes on is work, also with no input of the user. A turn
// that is shorter than the limit keeps the wait: its own report takes over from there.
// Output after an unclear click can be the answer to it, so it is no repaint.
function isRepaintOfWait({ reportedWait, clickMayAnswer }: InternalSession): boolean {
  if (reportedWait === null || clickMayAnswer) return false;
  const now = Date.now();
  const { output } = reportedWait;
  const goesOn = output !== null && now - output.last <= REPAINT_PAUSE_MS;
  const since = goesOn ? output.since : now;
  reportedWait.output = { since, last: now };
  return now - since < REPAINT_LIMIT_MS;
}

// Whether a viewer must be told that output which arrives now is a redraw, so that
// it keeps its "Waiting for your input" strip as the server keeps the notification.
// Only the viewer that sent a look knows of it, and none knows of text that core
// wrote or of a repaint after a report. It is not told once the wait is over.
function isRedrawToMark(internal: InternalSession): boolean {
  if (internal.reportedWait !== null) return true;
  const unseen = internal.redrawUnseen || internal.viewers.size > 1;
  return unseen && internal.lastNotifiedAt !== null && isRedraw(internal);
}

// Best-effort dismissal of session-scoped waiting notifications. Called from
// onData whenever fresh PTY output arrives so an agent tab indicator clears
// the moment the agent resumes work, and an idle shell's indicator clears the
// moment output starts flowing again. Called once more when the process exits,
// because an ended session waits for nothing.
function dismissWaitingNotificationsForSession(
  internal: InternalSession,
  reason: "output" | "exit",
): void {
  const parsed = parseBenchKey(internal.session.benchKey);
  if (!parsed) return;
  try {
    const bench = benchManager.getBench(parsed.projectId, parsed.benchId);
    if (!bench) return;
    // Cheap pre-check so the hot output path doesn't allocate a filtered array
    // when there's nothing to dismiss. An exit goes on, because it also ends
    // what the notification service keeps for the session.
    if (
      reason === "output" &&
      !bench.notifications.some(
        (n) =>
          n.sourceSessionId === internal.session.id &&
          notificationService.WAITING_NOTIFICATION_TYPES.has(n.type),
      )
    ) {
      return;
    }
    if (notificationService.dismissWaitingForSession(bench, internal.session.id, reason)) {
      // The notification cycle has been reset; allow the next idle window to
      // re-notify even though the WS may rearm without further output changes.
      internal.lastNotifiedAt = null;
    }
  } catch {
    // Best-effort: don't break terminal output on notification errors
  }
}

// Best-effort dismissal of the notifications of a session that got input, from a
// viewer or from core: the wait that they report is answered.
function dismissNotificationsOnInput(internal: InternalSession): void {
  // Cancel the quiescence timer so active typing doesn't trigger a notification.
  cancelQuiescenceCheck(internal);
  endBackgroundWait(internal);
  // Reset the notify-gate so the next idle window can fire a fresh notification
  // instead of being suppressed by the reconnect/quiescence guards.
  internal.lastNotifiedAt = null;
  internal.reportedWait = null;
  // Only a live process can be "engaged with". The socket stays open after the
  // PTY exits, so a keystroke into a dead terminal would otherwise clear the
  // notices that record how it died, including an unexpected exit that is
  // meant to stay until dismissed from the bench view.
  const parsed = internal.exitCode === null ? parseBenchKey(internal.session.benchKey) : null;
  if (!parsed) return;
  try {
    const bench = benchManager.getBench(parsed.projectId, parsed.benchId);
    if (bench) notificationService.dismissBySession(bench, internal.session.id);
  } catch {
    // Best-effort: don't break terminal input on notification errors
  }
}

/**
 * The idle window after which a session is treated as waiting on the user.
 *
 * Descriptor-driven first (AP-FR-013): a `quiescence-only` agent gets exactly
 * the debounce it declared, and a `hook-driven` one gets its declared fallback
 * (quiescence is only a safety net behind its hook). An agent declaring no
 * waiting detection falls back on its wiring: a notification-wired one (a plugin
 * declaring any `notification.kind`: `http-hook`, `spawned-notifier`, or
 * `file-notifier`) gets the same 8000ms fallback window, and anything else gets
 * the generic terminal debounce. A notifier agent counts because its own signal
 * fires on turn completion only, so quiescence is its fallback rather than its
 * primary mechanism, exactly as it is for a hook.
 */
function resolveQuiescenceDebounce(internal: InternalSession): number {
  const spec = internal.waitingDetection;
  if (spec?.kind === "quiescence-only") return spec.debounceMs;
  if (spec?.kind === "hook-driven") return spec.quiescenceFallbackMs ?? HOOK_QUIESCENCE_FALLBACK_MS;
  return isNotificationWiredSession(internal)
    ? HOOK_QUIESCENCE_FALLBACK_MS
    : QUIESCENCE_DEBOUNCE_MS;
}

/** Whether the agent signals core itself, by hook POST or by spawned notifier. */
function isNotificationWiredSession(internal: InternalSession): boolean {
  return internal.hookNotification || internal.notifierCorrelation !== undefined;
}

/**
 * Whether a quiescent session is an agent (`agent-waiting`) rather than a plain
 * terminal (`terminal-waiting`). An agent that declares neither notification
 * wiring nor waiting detection launches as a plain terminal session, which is
 * exactly what the descriptor schema says absence means.
 */
function isAgentWaitingSession(internal: InternalSession): boolean {
  return isNotificationWiredSession(internal) || internal.waitingDetection !== undefined;
}

// ── Session attention (DCB-FR-054, DCB-FR-055) ──

/** What a session asks of the operator: a permission or an answer, or nothing (idle). */
export type SessionAttentionKind = "asks" | "idle";

export interface SessionAttention {
  kind: SessionAttentionKind;
  // When the session began to ask or to be idle, ISO 8601.
  since: string;
}

/**
 * The attention that the type of a waiting notification gives a session. The
 * agent plugin passes the event of its agent on unchanged, so the hook handler
 * reads the type from it. The names are data in this one table and not a test
 * of an agent name: an agent whose events use another name for the same state
 * adds a row. Each other type, and a notification with no type, gives no
 * attention, so its session keeps the alert of today.
 */
export const NOTIFICATION_TYPE_ATTENTION: Readonly<Record<string, SessionAttentionKind>> = {
  permission_prompt: "asks",
  elicitation_dialog: "asks",
  elicitation_url_dialog: "asks",
  agent_needs_input: "asks",
  idle_prompt: "idle",
  agent_completed: "idle",
};

/** The attention of a notification type, or null for each other type or none. */
export function attentionOfNotificationType(type: unknown): SessionAttentionKind | null {
  if (typeof type !== "string" || !Object.hasOwn(NOTIFICATION_TYPE_ATTENTION, type)) return null;
  return NOTIFICATION_TYPE_ATTENTION[type] ?? null;
}

/**
 * Whether a session hosts a live delivery of contract 3 on its bench: the
 * session `bench.deliverySessionId` while the record is of contract 3 and its
 * phase is not `wound_down` or `complete`. The record service owns the answer,
 * and the server sets it at start (see server/index.ts), so this service reads
 * no record file itself. Until then, no session is such a host, and each keeps
 * the alerts of today.
 */
export type LiveDeliveryHostCheck = (bench: Bench, sessionId: string) => boolean;

let liveDeliveryHostCheck: LiveDeliveryHostCheck | null = null;

export function setLiveDeliveryHostCheck(check: LiveDeliveryHostCheck | null): void {
  liveDeliveryHostCheck = check;
}

function isLiveDeliveryHost(bench: Bench, sessionId: string): boolean {
  if (liveDeliveryHostCheck === null || bench.deliverySessionId !== sessionId) return false;
  try {
    return liveDeliveryHostCheck(bench, sessionId);
  } catch {
    // A host that cannot be told keeps the alerts of today, so no permission
    // request goes silent.
    return false;
  }
}

/** The attention of a live session, or null when it asks nothing that is known. */
export function getSessionAttention(sessionId: string): SessionAttention | null {
  const internal = sessions.get(sessionId);
  if (internal === undefined || internal.pty === null || internal.exitCode !== null) return null;
  return internal.attention;
}

// Sets the attention of a session. A change of the attention of the delivery
// session of a bench sends the delivery frame `record`, so the Delivery tab
// reads its view again at once.
function setAttention(
  internal: InternalSession,
  kind: SessionAttentionKind | null,
  bench?: Bench,
): void {
  const before = internal.attention;
  if (kind === null) {
    if (before === null) return;
    internal.attention = null;
  } else {
    // A repeat of the same state keeps the time it began.
    if (before?.kind === kind) return;
    internal.attention = { kind, since: new Date().toISOString() };
  }
  const parsed = parseBenchKey(internal.session.benchKey);
  if (!parsed) return;
  try {
    const owner = bench ?? benchManager.getBench(parsed.projectId, parsed.benchId);
    if (owner?.deliverySessionId !== internal.session.id) return;
    broadcastDeliveryFrame(parsed.projectId, parsed.benchId, 0, "record");
  } catch {
    // Best-effort: the tab reads its view on an interval as well.
  }
}

// ── Background work of the agent ──

function holdsBackAlert({ backgroundWait }: InternalSession): boolean {
  return backgroundWait !== null && backgroundWait.timer !== null;
}

function endBackgroundWait(internal: InternalSession): void {
  if (internal.backgroundWait?.timer) clearTimeout(internal.backgroundWait.timer);
  internal.backgroundWait = null;
}

// Starts the wait for the work in flight, from now also when one was on.
function beginBackgroundWait(internal: InternalSession, work: readonly string[]): void {
  endBackgroundWait(internal);
  const wait: NonNullable<InternalSession["backgroundWait"]> = {
    work,
    timer: setTimeout(() => {
      wait.timer = null;
      // Raises the notification now when the session is quiet. An agent that works at
      // this moment keeps its output coming, and reports the end of that turn itself.
      scheduleQuiescenceCheck(internal.session.id);
    }, BACKGROUND_WAIT_LIMIT_MS),
  };
  internal.backgroundWait = wait;
}

// Notes that a notification was raised after the limit of the wait.
function endOutlastedWait(internal: InternalSession): void {
  for (const id of internal.backgroundWait?.work ?? []) internal.outlastedWork.add(id);
  endBackgroundWait(internal);
}

/**
 * Takes one waiting notification of a session, from its hook or its notifier,
 * and says whether it raises the alert of today (DCB-FR-054, DCB-FR-055).
 *
 * The type of the notification sets the attention of the session (see
 * NOTIFICATION_TYPE_ATTENTION). A later notification replaces it, so one with
 * no type, or of a type the table does not hold, clears it. The report of a turn
 * that ends beside an open request does not, as the last paragraph says.
 *
 * Each notification raises the alert, with two exceptions. The first is an idle
 * notification of the host of a live delivery of contract 3, and the end of a turn of
 * that host when its agent sends the type (isQuietHost). An idle host
 * waits for the kernel, not for the operator, and the strip of the Delivery
 * tab says what waits for the operator. A permission request of that host
 * still raises the alert, and so does each other notification with no type, because
 * without the type an idle session and a permission request look equal.
 *
 * The second is a session that waits for its own background work. `work` has
 * the ids of the tasks in flight and of the scheduled wakeups that the report of
 * the end of a turn lists, and it is undefined for each other notification. Each of
 * them wakes the agent, so nothing is asked of the user. Such a report raises no
 * alert, and neither does an idle notification or a quiet terminal after it, until
 * the limit BACKGROUND_WAIT_LIMIT_MS. Each
 * other notification ends that wait, and so do input and the end of the session.
 * While the session asks something, a report that lists work raises the alert and
 * keeps the attention: the request can come from a subagent in the background and is
 * still open.
 */
export function noteWaitingNotification(
  bench: Bench,
  sessionId: string,
  type: unknown,
  work?: readonly string[],
): boolean {
  const kind = attentionOfNotificationType(type);
  const internal = sessions.get(sessionId);
  let raises = !(kind === "idle" && isLiveDeliveryHost(bench, sessionId));
  if (internal !== undefined) {
    const endsTurn = type === undefined && work !== undefined;
    const listsWork = endsTurn && work.length > 0;
    const stillAsks = listsWork && internal.attention?.kind === "asks";
    if (kind === "idle") {
      if (holdsBackAlert(internal)) raises = false;
      else if (raises) endOutlastedWait(internal);
    } else if (listsWork && !stillAsks && work.some((id) => !internal.outlastedWork.has(id))) {
      beginBackgroundWait(internal, work);
      raises = false;
    } else {
      endBackgroundWait(internal);
      if (endsTurn && !stillAsks && isQuietHost(internal, bench)) raises = false;
    }
    if (endsTurn && !raises) {
      // The agent reports the end of another turn, so a wait from before it is over, also
      // when the turn was too short to end that wait by its output (isRepaintOfWait).
      internal.reportedWait = null;
      dismissWaitingNotificationsForSession(internal, "output");
      internal.lastNotifiedAt = null;
    }
    if (kind !== null) internal.sendsNotificationType = true;
    if (!stillAsks) {
      setAttention(internal, kind, bench);
      internal.clickMayAnswer = false;
    }
    // This alert covers the output so far, so the quiescence fallback raises no
    // second one for the same wait once the user has dismissed it.
    if (raises) {
      internal.lastNotifiedAt = internal.lastOutputAt ?? 0;
      // A quiet host can be idle when the report does not say what it is, so its next
      // output ends that wait, and only its requests stay through the repaint.
      const holds = kind === "asks" || stillAsks || !isQuietHost(internal, bench);
      internal.reportedWait = holds ? { output: null } : null;
    }
  }
  return raises;
}

// Whether the quiescence fallback of a session raises no alert: the session
// is the hook-wired host of a live delivery of contract 3, and its agent has
// sent the type of a notification. Its hook then reports a permission request
// as one, so a quiet terminal is an idle host. An agent that sends no type,
// or that has another wiring, keeps the fallback of today, so none of its
// permission requests goes silent.
function isQuietHost(internal: InternalSession, bench: Bench): boolean {
  return (
    internal.hookNotification &&
    internal.sendsNotificationType &&
    isLiveDeliveryHost(bench, internal.session.id)
  );
}

function scheduleQuiescenceCheck(id: string): void {
  const internal = sessions.get(id);
  if (!internal) return;

  if (internal.quiescenceTimer) clearTimeout(internal.quiescenceTimer);

  const debounce = resolveQuiescenceDebounce(internal);

  internal.quiescenceTimer = setTimeout(() => {
    internal.quiescenceTimer = null;
    // Guard: session may have been destroyed or exited since the timer was set
    if (!sessions.has(id)) return;
    if (internal.pty === null || internal.exitCode !== null) return;
    // The session waits for its own work. The limit of that wait checks again.
    if (holdsBackAlert(internal)) return;
    // Skip if no fresh output has arrived since the last notification we
    // created for this session. This is what makes a WS reconnect a no-op
    // after a user dismissal: without it, every reconnect would re-fire.
    if (
      internal.lastNotifiedAt !== null &&
      (internal.lastOutputAt ?? 0) <= internal.lastNotifiedAt
    ) {
      return;
    }

    const parsed = parseBenchKey(internal.session.benchKey);
    if (!parsed) return;
    try {
      const bench = benchManager.getBench(parsed.projectId, parsed.benchId);
      if (bench && !isQuietHost(internal, bench)) {
        const type = isAgentWaitingSession(internal) ? "agent-waiting" : "terminal-waiting";
        notificationService.createNotification(bench, type, internal.session.id, {
          label: internal.session.label,
        });
        internal.lastNotifiedAt = Date.now();
        endOutlastedWait(internal);
      }
    } catch {
      // Best-effort: don't break terminal output on notification errors
    }
  }, debounce);
}

function cancelQuiescenceCheck(internal: InternalSession): void {
  if (internal.quiescenceTimer) {
    clearTimeout(internal.quiescenceTimer);
    internal.quiescenceTimer = null;
  }
}

function clearViewerTimers(viewer: Viewer): void {
  if (viewer.pingTimer) {
    clearInterval(viewer.pingTimer);
    viewer.pingTimer = null;
  }
  if (viewer.pongDeadline) {
    clearTimeout(viewer.pongDeadline);
    viewer.pongDeadline = null;
  }
}

function clearTimers(internal: InternalSession): void {
  for (const viewer of internal.viewers.values()) clearViewerTimers(viewer);
  cancelQuiescenceCheck(internal);
  endBackgroundWait(internal);
  cancelRestoreSize(internal);
}

// Closes every socket attached to the session.
function closeViewers(internal: InternalSession): void {
  for (const ws of internal.viewers.keys()) {
    try {
      ws.close();
    } catch {
      // WebSocket may be already closed
    }
  }
  internal.viewers.clear();
  internal.sizes.clear();
}

/**
 * Writes the one log line of a socket that attached to a session or left it, as
 * a single JSON object. `viewers` is the number of sockets after the change.
 */
function logViewerChange(
  event: "terminal.socket-attached" | "terminal.socket-detached",
  { session, viewers }: InternalSession,
): void {
  console.info(
    JSON.stringify({
      event,
      sessionId: session.id,
      benchKey: session.benchKey,
      viewers: viewers.size,
      at: new Date().toISOString(),
    }),
  );
}

/**
 * Open a plain login-shell session in a bench workspace.
 *
 * This is the shell path and nothing else. Every agent launch goes through
 * `createAgentSession`, which reads a plugin's launch descriptor: since #1114
 * core assembles no agent argv, resolves no agent binary, and writes no
 * agent-specific settings file of its own.
 */
export function createSession(
  projectId: string,
  benchId: number,
  workspacePath: string,
  projectName: string,
  // The app theme at spawn, hinted to the shell's programs (#1383).
  appTheme?: ResolvedTheme,
): TerminalSession {
  const id = randomUUID();
  const key = benchKey(projectId, benchId);
  const label = generateLabel(projectName, benchId);

  const shell = getLoginShell();

  let ptyProcess;
  try {
    // `-l` makes this a real login shell, so zsh reads /etc/zprofile (and with
    // it path_helper), ~/.zprofile and ~/.zlogin, matching Terminal.app (#1154).
    ptyProcess = pty.spawn(shell, ["-l"], {
      name: "xterm-256color",
      cols: 80,
      rows: 24,
      cwd: workspacePath,
      env: basePtyEnv(appTheme),
    });
  } catch (err) {
    // A spawn throw is usually node-pty's own helper rather than the shell, so
    // carry the diagnosis when there is one (#1103).
    throw new Error(
      withSpawnHelperDiagnosis(
        `Failed to spawn terminal (shell: ${shell}, cwd: ${workspacePath}): ${(err as Error).message}`,
      ),
      { cause: err },
    );
  }

  const session: TerminalSession = {
    id,
    benchKey: key,
    label,
    createdAt: new Date().toISOString(),
    status: "live",
  };

  registerSession(session, ptyProcess, {});

  return session;
}

/**
 * Put a freshly spawned PTY under session management: buffering, debounced
 * persistence, waiting-notification dismissal, quiescence scheduling, and exit
 * tracking. Shared by the shell `createSession` and the descriptor-driven
 * `createAgentSession` so both get identical session semantics.
 */
interface RegisterSessionOptions {
  onExit?: (sessionId: string) => void;
  /** The agent POSTs waiting events to core's hook endpoint. */
  hookNotification?: boolean;
  /**
   * The resolved correlation token a `spawned-notifier` or `file-notifier`
   * agent's notifier program will quote back (#1113, #1264). Registered here so the token, minted at launch
   * from the same template context as the carrier argv, is the one core looks up.
   */
  notifierCorrelation?: string;
  /** The agent's declared waiting-detection spec, when it declares one. */
  waitingDetection?: WaitingDetectionSpec;
  /**
   * Arms launch-failure classification for an agent session (AP-FR-015). Absent
   * for the built-in shell path, which has no plugin to attribute a failure to.
   */
  launchContext?: AgentLaunchContextInfo;
  /** A non-blocking compatibility notice written into the scrollback at byte zero. */
  notice?: string;
}

/**
 * Log an agent's unexpected death and raise the bench notice for it. Done here,
 * not in the caller's exit hook, so an auto-launched session (which supplies no
 * hook) is covered too.
 */
function announceUnexpectedExit(internal: InternalSession, exit: SessionUnexpectedExit): void {
  const { session } = internal;
  const how =
    exit.signal !== null
      ? `${exit.signal}${exit.exitCode !== null ? ` (exit ${exit.exitCode})` : ""}`
      : `exit code ${exit.exitCode}`;
  console.warn(
    "[terminal] agent session %s on bench %s ended unexpectedly: %s",
    session.id,
    session.benchKey,
    `${how} after ${Math.round(exit.timeToExitMs / 1000)}s`,
  );

  const parsed = parseBenchKey(session.benchKey);
  if (!parsed) return;
  try {
    const bench = benchManager.getBench(parsed.projectId, parsed.benchId);
    if (bench) {
      notificationService.createNotification(
        bench,
        "agent-exited-unexpectedly",
        session.id,
        { label: session.label },
        undefined,
        exit,
      );
    }
  } catch {
    // Best-effort: don't break session teardown on notification errors
  }
}

function registerSession(
  session: TerminalSession,
  ptyProcess: pty.IPty,
  opts: RegisterSessionOptions = {},
): void {
  const id = session.id;
  // Time-to-exit is measured from here rather than from the request, so the 5s
  // early-exit window covers the child's own life and not the descriptor RPC
  // that preceded it.
  const spawnedAt = Date.now();
  // A correlation template is plugin-authored and only validated as non-empty,
  // so a plugin could declare a constant rather than something session-derived.
  // Refuse a token another live session already owns: two sessions sharing one
  // token would let either agent's notifier raise notifications against the
  // other. The launch itself is unaffected; that session simply falls back on
  // quiescence, which is the pre-#1113 behaviour.
  //
  // Liveness, not mere presence: a session record outlives its PTY so the
  // scrollback stays readable, and its token is spent the moment the PTY exits
  // (isNotifierNotificationEligible). Testing `has` alone would let a dead
  // session hold a constant token for the rest of the process, so every later
  // launch declaring it would silently lose the wiring for no benefit.
  let notifierCorrelation = opts.notifierCorrelation;
  if (notifierCorrelation !== undefined && isNotifierTokenHeldByLiveSession(notifierCorrelation)) {
    console.warn(
      "[terminal] ignoring a correlation token already registered to another session for session %s",
      id,
    );
    notifierCorrelation = undefined;
  }
  const internal: InternalSession = {
    session,
    pty: ptyProcess,
    viewers: new Map(),
    sizes: new Map(),
    restoreSizeTimer: null,
    buffer: new CircularBuffer(MAX_BUFFER_CHUNKS),
    inputCount: 0,
    exitCode: null,
    quiescenceTimer: null,
    lastOutputAt: null,
    lastNotifiedAt: null,
    redrawAskedAt: null,
    redrawUnseen: false,
    reportedWait: null,
    clickMayAnswer: false,
    hookNotification: opts.hookNotification === true,
    ...(notifierCorrelation !== undefined && { notifierCorrelation }),
    ...(opts.waitingDetection !== undefined && { waitingDetection: opts.waitingDetection }),
    attention: null,
    sendsNotificationType: false,
    backgroundWait: null,
    outlastedWork: new Set(),
  };
  const onExit = opts.onExit;

  sessions.set(id, internal);
  if (notifierCorrelation !== undefined) notifierTokens.set(notifierCorrelation, id);

  // The notice is pushed BEFORE any PTY output so it reads as a preamble to the
  // session rather than as something the agent said (AP-TC-072, AP-TC-074).
  if (opts.notice) {
    internal.buffer.push(`\x1b[33m${opts.notice}\x1b[0m\r\n\r\n`);
  }

  // The child's OWN bytes, accumulated separately from `internal.buffer` because
  // that buffer also carries the host's compatibility notice above. Feeding the
  // notice to the classifier would count Roubo's own words as agent output, which
  // both prints our warning back to the user under "Captured agent output" and
  // flips a zero-output missing-binary exit into a launch-failure, since the
  // three-signal rule keys on the output being nonempty.
  //
  // Capped because this only ever feeds the early-exit classifier: `captureOutput`
  // truncates at 4096 bytes anyway, and a healthy session must not accumulate its
  // whole transcript twice.
  let ptyOutput = "";

  // Buffer all PTY output (WS forwarding happens in handleWebSocket)
  ptyProcess.onData((data) => {
    internal.buffer.push(data);
    if (ptyOutput.length < PTY_CAPTURE_LIMIT) ptyOutput += data;
    const redraw = isRedraw(internal) || isRepaintOfWait(internal);
    if (!redraw) internal.lastOutputAt = Date.now();
    // Debounced flush: coalesces rapid output, also catches idle sessions
    scheduleBufferFlush(id);
    // Fresh output means this session is not currently waiting on the user.
    // Clear any pending agent-waiting/terminal-waiting notification so the tab
    // indicator (and any OS notification state) tracks the live session state.
    // A redraw is no such sign, and neither is the repaint after a reported wait.
    if (!redraw) {
      internal.reportedWait = null;
      dismissWaitingNotificationsForSession(internal, "output");
      // The program went on after the click, so the click was the answer.
      if (internal.clickMayAnswer) {
        setAttention(internal, null);
        endBackgroundWait(internal);
      }
      internal.clickMayAnswer = false;
    }
    // Schedule a quiescence check: if no further output arrives within the
    // debounce window the session is likely waiting for input. Agent sessions
    // use a longer window as a fallback for waiting events the hook misses;
    // hook-driven notifications still fire immediately.
    scheduleQuiescenceCheck(id);
  });

  // Track exit
  ptyProcess.onExit(({ exitCode, signal }) => {
    internal.exitCode = exitCode;
    internal.session.status = "ended";
    internal.session.exitCode = exitCode;
    cancelQuiescenceCheck(internal);
    endBackgroundWait(internal);
    // An ended session asks nothing.
    setAttention(internal, null);
    dismissWaitingNotificationsForSession(internal, "exit");
    // Classified before persistence and before the caller's onExit hook, so
    // whatever runs next already sees the verdict. This registration is made at
    // session creation, ahead of handleWebSocket's own onExit listener, and
    // node-pty fires listeners in registration order: by the time the socket
    // sends its exit frame, `internal.launchFailure` is populated.
    //
    // A deliberate end is not classified at all: the exit that follows Roubo's
    // own kill says nothing about the agent, and the session is already gone from
    // the map, so nobody could see a verdict anyway.
    if (opts.launchContext && !internal.deliberateEnd) {
      const exit = {
        exitCode,
        ...(signal !== undefined && { signal }),
        timeToExitMs: Date.now() - spawnedAt,
      };
      internal.launchFailure = classifyLaunchExit(opts.launchContext, {
        ...exit,
        output: ptyOutput,
      });
      // The late counterpart of the launch failure above: the agent started fine
      // and died on its own. Persisted with the session so it survives a restart.
      internal.session.unexpectedExit = classifySessionExit(opts.launchContext, {
        ...exit,
        endedAt: new Date().toISOString(),
      });
    }
    persistSession(id);
    if (internal.session.unexpectedExit) {
      // The specific notice supersedes the caller's plain "agent exited" hook
      // (the only thing `onExit` raises), so the user sees one notice, not two.
      announceUnexpectedExit(internal, internal.session.unexpectedExit);
      return;
    }
    try {
      onExit?.(id);
    } catch {
      /* best-effort */
    }
  });

  persistSession(id);
}

export interface CreateAgentSessionOptions {
  projectId: string;
  benchId: number;
  workspacePath: string;
  projectName: string;
  /** The `agent`-kind plugin whose descriptor drives this launch. */
  agentPluginId: string;
  /** The two launch-time config layers above the stored app and project ones. */
  layers?: AgentConfigLayers;
  /**
   * The project's permissions model (AP-FR-016). Handed to the plugin so its
   * descriptor can carry the posture and, for a plugin declaring the rules
   * capability, the allow/ask/deny rules into the bench workspace at session
   * start (AP-TC-078, AP-TC-097).
   */
  permissions?: LaunchPermissions;
  initialInput?: string;
  /**
   * The app theme at spawn (#1383). It becomes the `COLORFGBG` hint in the PTY
   * env and the launch context's `appTheme`, so the plugin can map it to its
   * agent's own theme mechanism.
   */
  appTheme?: ResolvedTheme;
  /**
   * Env core itself hands the session, layered over the descriptor's env. A
   * Spec Bench passes its delivery launch descriptor this way (SB-FR-002). The
   * host-internal keys stay withheld here too.
   */
  env?: Record<string, string>;
  onAgentExit?: (sessionId: string) => void;
}

/**
 * What the launch actually did with the initial prompt (the resolved jig
 * content), reported back so the caller never has to guess (AP-FR-012,
 * AP-FR-018).
 *
 * `mode` echoes the descriptor's declared injection capability, and is `"none"`
 * when the descriptor declares none. Core injects nothing then, so a caller that
 * meant to deliver jig content must neither claim it was injected nor fall back
 * to writing it into the PTY afterwards: an agent that declares no injection
 * capability launches with nothing injected, by design.
 */
export interface AgentPromptInjection {
  mode: "argv-positional" | "none";
  /** The prompt reached argv: `mode` is declared AND a prompt was supplied. */
  injected: boolean;
}

export interface AgentSessionLaunch {
  session: TerminalSession;
  promptInjection: AgentPromptInjection;
  /** The pre-spawn version probe, when the agent declared one (AP-FR-014). */
  compatibility?: AgentVersionProbeResult;
}

/**
 * Open a PTY session from a plugin-supplied `AgentLaunchDescriptor` (AP-FR-011).
 *
 * The ordering is the whole design. The session id is minted FIRST, before the
 * plugin is asked for anything, because the plugin receives it in its launch
 * context, the descriptor's argv embeds it as `{{sessionId}}`, and an http-hook
 * notification carrier writes it into a workspace settings file. One mint keeps
 * all three pointing at the same real session. Then, in order: resolve the
 * descriptor's templates, execute its workspace writes (path-validated,
 * core-side, and before the spawn so an escaping path aborts the launch rather
 * than leaving a half-configured agent running), then spawn.
 *
 * argv reaches `pty.spawn` as an array and is never joined into a shell string,
 * so shell metacharacters anywhere in the four-layer config, including a
 * free-form extra-arguments field, arrive at the agent as literal argv elements
 * (AP-NFR-001, AP-TC-083).
 */
export async function createAgentSession(
  opts: CreateAgentSessionOptions,
): Promise<AgentSessionLaunch> {
  const id = randomUUID();

  const prepared = await prepareAgentLaunch({
    pluginId: opts.agentPluginId,
    projectId: opts.projectId,
    benchId: opts.benchId,
    workspacePath: opts.workspacePath,
    sessionId: id,
    ...(opts.initialInput !== undefined && { initialPrompt: opts.initialInput }),
    ...(opts.layers !== undefined && { layers: opts.layers }),
    ...(opts.permissions !== undefined && { permissions: opts.permissions }),
    ...(opts.appTheme !== undefined && { appTheme: opts.appTheme }),
  });

  const { descriptor } = prepared;
  const notification = descriptor.capabilities?.notification;
  const port = process.env.ROUBO_PORT || DEFAULT_ROUBO_PORT;
  // A spawned-notifier or file-notifier agent spawns a program core has to
  // supply, so the program is installed BEFORE templates resolve: `{{notifier}}`
  // is an absolute path and there is nothing to point at until it exists (issues
  // #1113, #1264). The endpoint it POSTs to is baked in at that write, for the
  // same reason the hook URL is baked into the Claude settings write: ROUBO_PORT
  // never reaches a child.
  const notifierPath =
    notification?.kind === "spawned-notifier" || notification?.kind === "file-notifier"
      ? installNotifier(port)
      : undefined;
  const ctx: ResolvedTemplateContext = {
    ports: {},
    portHttps: {},
    workspace: opts.workspacePath,
    components: {},
    sessionId: id,
    port,
    ...(notifierPath !== undefined && { notifier: notifierPath }),
  };

  // A posture binding has two carriers, argv and workspace writes, and a
  // descriptor may use either. Both are applied here so the posture the
  // effective config selected is never half-applied: dropping the argv half
  // while honouring the file half would launch a session whose real permissions
  // disagree with the resolved config.
  const posture = readPosture(prepared.effectiveConfig);
  const postureBinding = posture
    ? descriptor.capabilities?.permissions?.postures[posture]
    : undefined;

  const command = resolveTemplate(descriptor.command, ctx);
  const args = descriptor.args.map((arg) => resolveTemplate(arg, ctx));
  for (const arg of postureBinding?.args ?? []) {
    args.push(resolveTemplate(arg, ctx));
  }
  // The spawned-notifier carrier rides argv, so its contribution is appended here
  // and, like the posture args, ahead of the positional prompt (#1113). The
  // http-hook carrier rides a workspace write instead and contributes nothing to
  // argv, which is why this is the only notification arm with an argv branch.
  //
  // The correlation token is resolved from the SAME ctx, so whatever the carrier
  // argv tells the agent to quote back is exactly what core registers.
  let notifierCorrelation: string | undefined;
  if (notification?.kind === "spawned-notifier" && notifierPath !== undefined) {
    for (const arg of notification.carrier.args) {
      args.push(resolveTemplate(arg, ctx));
    }
    notifierCorrelation = resolveTemplate(notification.correlation.template, ctx);
  }
  // The file-notifier carrier contributes nothing to argv (#1264). Its
  // registration rides a workspace write, and the agent runs the hook command
  // it finds there through a shell, so the carrier args are resolved from the
  // same ctx, shell-quoted, and joined into the one string `{{notifierCommand}}`
  // stands for in that write. The single-pass substitution never re-scans what
  // it inserted, so a resolved value cannot smuggle in a second placeholder.
  // The correlation token comes from the same ctx, exactly as above.
  if (notification?.kind === "file-notifier" && notifierPath !== undefined) {
    ctx.notifierCommand = joinShellCommand(
      notification.carrier.args.map((arg) => resolveTemplate(arg, ctx)),
    );
    notifierCorrelation = resolveTemplate(notification.correlation.template, ctx);
  }
  // The initial prompt is positional, so it stays last, after every flag. The
  // descriptor's declared limit is capped by core's own MAX_CLI_PROMPT_LENGTH:
  // a plugin can ask for a shorter prompt than core would allow, never a longer
  // one (AP-FR-012).
  const promptInjection: AgentPromptInjection = {
    mode: descriptor.initialPrompt?.mode ?? "none",
    injected: false,
  };
  if (descriptor.initialPrompt?.mode === "argv-positional" && opts.initialInput) {
    const limit = Math.min(descriptor.initialPrompt.maxLength ?? Infinity, MAX_CLI_PROMPT_LENGTH);
    args.push(opts.initialInput.slice(0, limit));
    promptInjection.injected = true;
  }
  const cwd = descriptor.cwd ? resolveTemplate(descriptor.cwd, ctx) : opts.workspacePath;

  // A bench whose worktree hasn't been created yet (still provisioning, or
  // provisioning failed) has a real `workspacePath` string with nothing on disk
  // at it. Caught here, before any workspace write (which could otherwise
  // `mkdirSync` the directory into existence) or the spawn: node-pty's
  // exec-failure signature for a missing cwd is indistinguishable from a
  // missing binary (see workspaceUnavailableFailure), so this is the one point
  // that can still tell the two apart and report the real cause.
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
    throw new AgentLaunchFailureError(
      workspaceUnavailableFailure(
        { agentPluginId: opts.agentPluginId, agentName: prepared.manifest.name, command },
        cwd,
      ),
    );
  }

  // Workspace writes run BEFORE the spawn: a descriptor whose relPath escapes
  // the bench workspace aborts the whole batch (and this launch) with nothing
  // written anywhere (AP-NFR-001, AP-TC-082).
  //
  // A file-notifier whose program could not be installed drops its registration
  // write along with the rest of the wiring, rather than registering a hook
  // command that points at nothing.
  let writes = collectWorkspaceWrites(descriptor, posture ? { posture } : {});
  if (notification?.kind === "file-notifier" && notifierPath === undefined) {
    const carrierWrite = notification.carrier.workspaceWrite;
    writes = writes.filter((write) => write !== carrierWrite);
  }
  executeWorkspaceWrites(opts.workspacePath, resolveWriteTemplates(writes, ctx));

  const env = basePtyEnv(opts.appTheme);
  // Descriptor env is additive, layered on AFTER the host-internal strip so a
  // plugin can neither reinstate nor observe the keys core withholds. The strip
  // above only filters `process.env`, so the layering re-checks each descriptor
  // key against the same set: `env` is an unrestricted record in the descriptor
  // schema, and without this a descriptor declaring ROUBO_PRODUCTION would hand
  // the child the very key #877 removed, pointing a bench-started dev server at
  // the real ~/.roubo state (AP-NFR-001). It is also layered on after the theme
  // hint, so a plugin that knows its agent better can override `COLORFGBG`.
  for (const [key, value] of Object.entries(descriptor.env ?? {})) {
    if (HOST_INTERNAL_ENV_KEYS.has(key)) continue;
    env[key] = resolveTemplate(value, ctx);
  }
  // Core's own env goes on last and is never template-resolved: it is data, not
  // a template a plugin wrote.
  for (const [key, value] of Object.entries(opts.env ?? {})) {
    if (HOST_INTERNAL_ENV_KEYS.has(key)) continue;
    env[key] = value;
  }
  // Prepended AFTER the descriptor's env layering so a descriptor cannot displace
  // it: a carrier naming the notifier by bare name has to resolve to the program
  // core just installed and to nothing else (#1113). The directory holds
  // that one fixed-name program, so leading the PATH costs nothing else.
  if (notifierPath !== undefined) {
    const notifierDir = path.dirname(notifierPath);
    env.PATH = env.PATH ? `${notifierDir}${path.delimiter}${env.PATH}` : notifierDir;
  }

  // A descriptor's command is a bare name far more often than a path, so it is
  // resolved through the well-known-install-location fallback before it reaches
  // the PTY (#1056). This runs OUTSIDE the try below
  // so an unresolvable command surfaces its own error, which names every location
  // tried, instead of being rewrapped as an opaque spawn failure. The child's own
  // PATH is used for the probe, since descriptor env may have changed it, and the
  // manifest's own `agentInstallLocations` supply the fallback candidates for
  // this agent's CLI when it declared any (#1115).
  const launchContext: AgentLaunchContextInfo = {
    agentPluginId: opts.agentPluginId,
    agentName: prepared.manifest.name,
    command,
    ...(prepared.compatibility !== undefined && { compatibility: prepared.compatibility }),
    // The plugin's declared install step, so a missing CLI names how to install
    // it, both here and when the spawned child exits as unrunnable (APCC-NFR-003).
    ...(prepared.manifest.agentInstallGuidance !== undefined && {
      installGuidance: prepared.manifest.agentInstallGuidance,
    }),
  };

  let binary: string;
  try {
    binary = resolveAgentCommand(command, env.PATH, prepared.manifest.agentInstallLocations);
  } catch (err) {
    // The one launch-failure class that is knowable before the spawn. Raised as
    // a structured failure rather than a bare Error so the caller answers with
    // install guidance instead of opening a terminal that dies on its own
    // (AP-TC-058).
    if (err instanceof AgentCommandNotFoundError) {
      throw new AgentLaunchFailureError(missingBinaryFailure(launchContext, err.message));
    }
    throw err;
  }
  launchContext.command = binary;

  let ptyProcess;
  try {
    ptyProcess = pty.spawn(binary, args, {
      name: "xterm-256color",
      cols: 80,
      rows: 24,
      cwd,
      env,
    });
  } catch (err) {
    // The launch-failure spike: a spawn throw means node-pty's own spawn helper is unusable,
    // in which case EVERY spawn fails including known-good binaries. That is a
    // Roubo install problem, so it is attributed to the host rather than blamed
    // on the agent plugin. When the helper's executable bit is the cause (#1103)
    // the guidance names the one-line `chmod` fix instead of stopping at the
    // generic "reinstall Roubo".
    throw new AgentLaunchFailureError(
      hostInstallBrokenFailure(
        launchContext,
        withSpawnHelperDiagnosis(
          `Failed to spawn agent session (command: ${binary}, cwd: ${cwd}): ${(err as Error).message}`,
        ),
      ),
    );
  }

  const session: TerminalSession = {
    id,
    benchKey: benchKey(opts.projectId, opts.benchId),
    label: generateLabel(opts.projectName, opts.benchId, command, prepared.manifest.name),
    createdAt: new Date().toISOString(),
    command,
    status: "live",
    agentPluginId: opts.agentPluginId,
  };

  // Notification wiring comes straight off the descriptor: an http-hook agent
  // is the only kind whose hook POSTs core will honour, a spawned-notifier or
  // file-notifier one is reachable only through the correlation token resolved
  // above, and
  // whichever waiting detection it declared drives the quiescence debounce
  // (AP-FR-013, #1113).
  const capabilities = descriptor.capabilities;
  // Above the tested ceiling, and a probe that could not decide, both launch:
  // agents ship weekly, so neither may block. They are surfaced as an in-terminal
  // notice and returned to the caller (AP-TC-072, AP-TC-074, AP-TC-100 S002).
  const notice = prepared.compatibility
    ? compatibilityNotice(prepared.manifest.name, prepared.compatibility)
    : undefined;
  registerSession(session, ptyProcess, {
    hookNotification: capabilities?.notification?.kind === "http-hook",
    ...(notifierCorrelation !== undefined && { notifierCorrelation }),
    ...(capabilities?.waitingDetection !== undefined && {
      waitingDetection: capabilities.waitingDetection,
    }),
    ...(opts.onAgentExit !== undefined && { onExit: opts.onAgentExit }),
    launchContext,
    ...(notice !== undefined && { notice }),
  });

  return {
    session,
    promptInjection,
    ...(prepared.compatibility !== undefined && { compatibility: prepared.compatibility }),
  };
}

/**
 * Install the notifier program, or give up on the wiring (#1113).
 *
 * Best-effort for the same reason the built-in hook settings write is: a
 * notification carrier is a convenience, not the launch. A disk that refuses the
 * write costs the turn-complete signal and nothing else, and the caller drops
 * the whole wiring rather than pointing the agent at a program that is not
 * there, leaving the session on quiescence exactly as it was before #1113.
 */
function installNotifier(port: string): string | undefined {
  try {
    return ensureNotifierInstalled(port);
  } catch (err) {
    console.warn("Failed to install the agent notifier program:", err);
    return undefined;
  }
}

/**
 * The permission posture the effective config selects, when it selects a valid
 * one. Core never interprets it beyond picking the descriptor's matching posture
 * binding; the posture vocabulary is the descriptor schema's, not core's.
 */
function readPosture(effectiveConfig: Record<string, unknown>): AgentPosture | undefined {
  const parsed = AgentPostureSchema.safeParse(effectiveConfig.posture);
  return parsed.success ? parsed.data : undefined;
}

export function getSession(sessionId: string): TerminalSession | undefined {
  return sessions.get(sessionId)?.session;
}

/**
 * How many input chunks were written into a session's PTY: what a viewer
 * typed through its socket and what core wrote with writeToSession. What a
 * terminal sends for a look or a query does not count (TerminalDataKind). The input
 * itself is never kept.
 * Undefined when no such session exists, or when the count is not known because
 * the session was restored after a restart: the count is kept in memory only.
 */
export function getSessionInputCount(sessionId: string): number | undefined {
  return sessions.get(sessionId)?.inputCount ?? undefined;
}

export function getSessions(projectId: string, benchId: number): TerminalSession[] {
  const key = benchKey(projectId, benchId);
  return Array.from(sessions.values())
    .filter((s) => s.session.benchKey === key)
    .map((s) => s.session);
}

export function isLiveSession(sessionId: string): boolean {
  const internal = sessions.get(sessionId);
  return internal !== undefined && internal.pty !== null;
}

/**
 * Whether a hook POST quoting this session id may raise a waiting notification
 * (AP-FR-013, AP-FR-018).
 *
 * Two conditions, both required. The session must still be live, which is what
 * expires a correlation token: an exited session and one restored from disk
 * after a server restart both keep their record so their scrollback survives,
 * and a POST quoting either is a forged or stale token rather than a live agent
 * asking for attention (AP-TC-084). And its agent must actually be hook-wired:
 * for a plugin agent that is a property of the launch descriptor rather than of
 * the command name, so no plugin is privileged by what its binary happens to be
 * called. A plain shell session has no descriptor and is never eligible.
 */
export function isHookNotificationEligible(sessionId: string): boolean {
  const internal = sessions.get(sessionId);
  if (!internal) return false;
  return internal.pty !== null && internal.exitCode === null && internal.hookNotification;
}

/**
 * The session a spawned notifier's correlation token belongs to (#1113).
 *
 * The `spawned-notifier` counterpart to addressing a session by its own id. That
 * shortcut is what `correlation.source: "agent-native"` buys the http-hook path:
 * the agent already knows the Roubo session id, so the id IS the token. An agent
 * with no session-id concept of its own cannot do that, so the token is whatever
 * the plugin's `correlation.template` resolved to at launch and core has to hold
 * the mapping.
 */
export function resolveNotifierSession(token: string): TerminalSession | undefined {
  const sessionId = notifierTokens.get(token);
  if (sessionId === undefined) return undefined;
  return sessions.get(sessionId)?.session;
}

/**
 * Whether a notifier POST quoting this correlation token may raise a
 * notification (#1113).
 *
 * The same three-part rule `isHookNotificationEligible` applies, read through
 * the token: the token must be registered, the session it names must still be
 * live, and that session must be the one that registered it. A token outlives
 * nothing: the session record survives an exit so its scrollback stays readable,
 * but the token it carried is spent the moment the PTY does (AP-TC-084).
 */
export function isNotifierNotificationEligible(token: string): boolean {
  const sessionId = notifierTokens.get(token);
  if (sessionId === undefined) return false;
  const internal = sessions.get(sessionId);
  if (!internal) return false;
  return (
    internal.pty !== null && internal.exitCode === null && internal.notifierCorrelation === token
  );
}

export function destroySession(sessionId: string): boolean {
  const internal = sessions.get(sessionId);
  if (!internal) return false;

  internal.deliberateEnd = true;
  clearTimers(internal);
  cancelBufferFlush(sessionId);

  if (internal.pty) {
    try {
      internal.pty.kill();
    } catch {
      // Process may have already exited
    }
  }

  closeViewers(internal);

  forgetNotifierToken(internal);
  sessions.delete(sessionId);
  deletePersistedSession(sessionId);
  return true;
}

export function destroyBenchSessions(projectId: string, benchId: number): void {
  const key = benchKey(projectId, benchId);
  for (const [id, internal] of sessions) {
    if (internal.session.benchKey === key) {
      internal.deliberateEnd = true;
      clearTimers(internal);
      cancelBufferFlush(id);
      if (internal.pty) {
        try {
          internal.pty.kill();
        } catch {
          /* ignore */
        }
      }
      closeViewers(internal);
      forgetNotifierToken(internal);
      sessions.delete(id);
      deletePersistedSession(id);
    }
  }
}

export function destroyAllSessions(): void {
  // Persist all live sessions before killing (so scrollback survives restart)
  for (const [id, internal] of sessions) {
    internal.deliberateEnd = true;
    if (internal.pty) {
      internal.session.status = "ended";
      persistSession(id);
    }
    clearTimers(internal);
    cancelBufferFlush(id);
    if (internal.pty) {
      try {
        internal.pty.kill();
      } catch {
        /* ignore */
      }
    }
    closeViewers(internal);
  }
  sessions.clear();
  notifierTokens.clear();
}

// Drops each waiting notification that the state file kept: no session outlives
// the server, so none of them waits any more. It goes by the benches and not by
// the session files, because a file can be missing or corrupt.
function dropWaitingAfterRestart(): void {
  try {
    for (const bench of benchManager.getBenches()) {
      for (const { type, sourceSessionId } of [...bench.notifications]) {
        if (sourceSessionId === undefined) continue;
        if (!notificationService.WAITING_NOTIFICATION_TYPES.has(type)) continue;
        notificationService.dismissWaitingForSession(bench, sourceSessionId, "restart");
      }
    }
  } catch {
    // Best-effort: don't stop the start of the server on notification errors
  }
}

export function loadPersistedSessions(): void {
  dropWaitingAfterRestart();
  ensureSessionsDir();

  let files: string[];
  try {
    files = fs.readdirSync(SESSIONS_DIR).filter((f) => f.endsWith(".json"));
  } catch {
    return;
  }

  for (const file of files) {
    try {
      const raw = fs.readFileSync(path.join(SESSIONS_DIR, file), "utf-8");
      const persisted: PersistedTerminalSession = JSON.parse(raw);
      // A file of another shape, such as one of a later build, cannot be read either:
      // the write below would put an empty scrollback over the one in the file.
      if (
        typeof persisted.session.id !== "string" ||
        typeof persisted.session.benchKey !== "string" ||
        !Array.isArray(persisted.buffer)
      ) {
        throw new Error("not a session file");
      }

      // Mark as ended: the PTY is gone after a server restart
      persisted.session.status = "ended";

      const internal: InternalSession = {
        session: persisted.session,
        pty: null,
        viewers: new Map(),
        sizes: new Map(),
        restoreSizeTimer: null,
        buffer: CircularBuffer.from(persisted.buffer, MAX_BUFFER_CHUNKS),
        // The input count is never written to disk, so it is not known here.
        inputCount: null,
        exitCode: persisted.session.exitCode ?? null,
        quiescenceTimer: null,
        lastOutputAt: null,
        lastNotifiedAt: null,
        redrawAskedAt: null,
        redrawUnseen: false,
        reportedWait: null,
        clickMayAnswer: false,
        // A restored session has no PTY and no live agent behind it, so its
        // correlation token is spent: a hook POST quoting it is rejected
        // (AP-TC-084). Nothing is re-derived from the descriptor here because
        // there is nothing left to notify about.
        hookNotification: false,
        // So a reconnect after a restart still shows why the session ended.
        ...(persisted.launchFailure !== undefined && { launchFailure: persisted.launchFailure }),
        attention: null,
        sendsNotificationType: false,
        backgroundWait: null,
        outlastedWork: new Set(),
      };

      sessions.set(persisted.session.id, internal);

      // Re-persist with corrected status
      persistSession(persisted.session.id);
    } catch {
      // The file stays on disk as it is. The log does not take the error, because
      // the message of JSON.parse quotes the file, which holds terminal output.
      // The path is in the text itself, because the app log does not fill in `%s`.
      console.warn(
        `[terminal] skipped a session file that cannot be read: ${path.join(SESSIONS_DIR, file)}`,
      );
    }
  }
}

/**
 * Resize the PTY of a session and tell the size to its viewers, except to
 * `informed`, which has it already. `restored` marks a size that no viewer sent
 * just now. Throws when the PTY refuses the size, and then tells nobody.
 */
function applySize(
  internal: InternalSession,
  { cols, rows }: PtySize,
  { informed, restored }: { informed?: WebSocket; restored?: true } = {},
): void {
  if (!internal.pty) return;
  // A program is told of a size only when it differs, so the same one again
  // causes no redraw.
  const changed = internal.pty.cols !== cols || internal.pty.rows !== rows;
  internal.pty.resize(cols, rows);
  if (changed) noteRedrawAsked(internal);
  const frame = JSON.stringify({ type: "resize-applied", cols, rows, restored });
  for (const [socket, viewer] of internal.viewers) {
    if (socket === informed || socket.readyState !== socket.OPEN) continue;
    socket.send(frame);
    viewer.resizesSent += 1;
  }
}

function cancelRestoreSize(internal: InternalSession): void {
  if (internal.restoreSizeTimer) clearTimeout(internal.restoreSizeTimer);
  internal.restoreSizeTimer = null;
}

/**
 * Restore the size a moment after a viewer left. Its page can reload or connect
 * again, and the program would else redraw for another viewer and back. A size
 * that a viewer sends in that time ends the wait. A viewer that only attaches
 * does not, because one in the background sends no size. Each viewer that leaves
 * starts the wait again, because it can be the one in use. So does one that tells its
 * size without sending it.
 */
function scheduleRestoreSize(internal: InternalSession): void {
  cancelRestoreSize(internal);
  if (internal.sizes.size === 0) return;
  internal.restoreSizeTimer = setTimeout(() => {
    internal.restoreSizeTimer = null;
    restoreSize(internal);
  }, RESTORE_SIZE_DELAY_MS);
}

/**
 * Give the PTY the size of an attached viewer, after one has left or has told its size.
 * Without it, the output stays drawn for a viewer that is gone.
 *
 * Only the viewers that the user can see count, or all of them when he can see
 * none. The PTY keeps its size when one of them has it. Otherwise it gets the size
 * that one of them sent last, or one that a viewer only told when there is none.
 */
function restoreSize(internal: InternalSession): void {
  const { pty, sizes, viewers } = internal;
  if (!pty || internal.exitCode !== null) return;
  const all = [...sizes].reverse();
  const visible = all.filter(([ws]) => !viewers.get(ws)?.hidden);
  const candidates = visible.length > 0 ? visible : all;
  const holder = candidates.find(([, { cols, rows }]) => pty.cols === cols && pty.rows === rows);
  const next = holder ?? candidates.at(0);
  if (!next) return;
  const [ws, size] = next;
  // Deleted first, so that the size goes to the end.
  sizes.delete(ws);
  sizes.set(ws, size);
  if (holder) return;
  try {
    applySize(internal, size, { restored: true });
  } catch {
    // The process can be gone before its exit event, and the PTY then refuses.
  }
}

export function handleWebSocket(sessionId: string, ws: WebSocket): void {
  const internal = sessions.get(sessionId);
  if (!internal) {
    ws.close(4004, "Session not found");
    return;
  }

  // A live session takes the socket as one more viewer; a viewer already
  // attached stays open, keeps its own heartbeat and keeps its output. The
  // session's pending quiescence check goes on: it belongs to the session, and a
  // viewer that comes or goes does not cancel it. Only output that follows, such
  // as a repaint after a resize, starts it again.
  const viewer: Viewer = {
    pingTimer: null,
    pongDeadline: null,
    resizesSent: 0,
    hidden: false,
    readData: createTerminalDataReader(),
  };

  // Send buffered output replay
  ws.send(
    JSON.stringify({
      type: "replay",
      lines: internal.buffer.toArray(),
      exitCode: internal.exitCode ?? undefined,
      // A failure that already happened is replayed, so a reconnect (or a tab
      // opened after the fact) still shows the error panel rather than a bare
      // exit code (AP-NFR-003: never a silent dead terminal).
      launchFailure: internal.launchFailure,
      // Likewise for an agent that died after launch, which survives a restart.
      unexpectedExit: internal.session.unexpectedExit,
      // The PTY's current size. A viewer that cannot fit its container yet (a
      // hidden panel) sizes its terminal to this before it parses the replay,
      // so output drawn for the PTY is not parsed at the emulator's default
      // 80x24 and left garbled once the panel is shown (#1661).
      ...(internal.pty && { cols: internal.pty.cols, rows: internal.pty.rows }),
      // Whether an attached viewer has given a size. A viewer in a background page,
      // or in a card that the pile shows by itself, sends its own only when none has,
      // so that it does not take the PTY from the viewer in use. Left out when false.
      ...(internal.pty && internal.sizes.size > 0 && { sizedByView: true }),
    }),
  );

  // Ghost session: replay then close
  if (!internal.pty) {
    ws.close(4410, "Session ended");
    return;
  }
  internal.viewers.set(ws, viewer);
  logViewerChange("terminal.socket-attached", internal);

  // Arm the session's quiescence timer when none is pending, for sessions whose
  // waiting state is not hook-driven. The session keeps one timer, shared by all
  // its viewers. If the shell is already idle at a prompt no new PTY output will
  // arrive, so the onData handler won't reschedule: we do it here to ensure a
  // waiting terminal still notifies. A hook-wired agent is skipped because its
  // hook, not the attach, is what says it is waiting.
  //
  // Skip the arm when we have already notified for the current idle window
  // (no fresh output since lastNotifiedAt). Without this, each attach after a
  // user dismissal would fire a fresh notification for the same unchanged idle
  // state. scheduleQuiescenceCheck applies the same guard inside the timer
  // callback as a second line of defence.
  if (
    internal.quiescenceTimer === null &&
    !internal.hookNotification &&
    (internal.lastNotifiedAt === null || (internal.lastOutputAt ?? 0) > internal.lastNotifiedAt)
  ) {
    scheduleQuiescenceCheck(sessionId);
  }

  // Send live pty output to WebSocket
  const dataHandler = internal.pty.onData((data) => {
    if (ws.readyState === ws.OPEN) {
      const redraw = isRedrawToMark(internal) || undefined;
      ws.send(JSON.stringify({ type: "output", data, redraw }));
    }
  });

  const exitHandler = internal.pty.onExit(({ exitCode }) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(
        JSON.stringify({
          type: "exit",
          code: exitCode,
          launchFailure: internal.launchFailure,
          unexpectedExit: internal.session.unexpectedExit,
        }),
      );
    }
  });

  // Ping/pong heartbeat
  viewer.pingTimer = setInterval(() => {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: "ping" }));
      if (viewer.pongDeadline) clearTimeout(viewer.pongDeadline);
      viewer.pongDeadline = setTimeout(() => {
        // No pong received: drop the socket, so a client that is still there
        // reconnects. `terminate` and not `close`: a severed peer never answers
        // the closing handshake, and `ws` then holds the socket for 30 seconds
        // more before it gives up.
        ws.terminate();
      }, PONG_TIMEOUT_MS);
    }
  }, PING_INTERVAL_MS);

  // Handle messages from WebSocket
  ws.on("message", (rawData) => {
    try {
      const msg = JSON.parse(rawData.toString());
      if (msg.type === "input" && typeof msg.data === "string") {
        // A report of a look, such as that the terminal gained focus or that the
        // mouse moved over it, and a reply to a query go to the process only:
        // they are no answer of the user and no input.
        const kind = viewer.readData(msg.data);
        if (kind !== "input") {
          if (kind !== "reply") noteRedrawAsked(internal);
          if (kind === "unclear") internal.clickMayAnswer = true;
          internal.pty?.write(msg.data);
          return;
        }
        writeInput(internal, msg.data);
        // The operator answered in the terminal, so the session no longer asks
        // (DCB-TC-101), and no longer sits idle.
        if (internal.exitCode === null) setAttention(internal, null);
        dismissNotificationsOnInput(internal);
      } else if (
        msg.type === "resize" &&
        typeof msg.cols === "number" &&
        typeof msg.rows === "number"
      ) {
        // The PTY has one size, so with several viewers the last size sent
        // wins. Each client re-sends its own size when its terminal becomes
        // active, is shown again, takes focus or gets input from the user, so
        // the viewer in use holds it.
        // The other viewers are told the new size and take it, so each one
        // parses output at the size it is drawn for (#1661).
        //
        // The sender is told too when its resize crossed a frame that was still
        // on its way to it: it takes that older size on arrival, and would keep
        // it while the PTY has the size it sent. A viewer leaves `resizesSeen`
        // out while it has seen none.
        if (internal.pty) {
          const size = { cols: msg.cols, rows: msg.rows };
          const seen = typeof msg.resizesSeen === "number" ? msg.resizesSeen : 0;
          const crossed = seen !== viewer.resizesSent;
          applySize(internal, size, crossed ? {} : { informed: ws });
          cancelRestoreSize(internal);
          // Deleted first, so that the size goes to the end.
          internal.sizes.delete(ws);
          internal.sizes.set(ws, size);
        }
      } else if (msg.type === "view" && typeof msg.hidden === "boolean") {
        // What the viewer says of itself, which resizes nothing now. It gives a size
        // when it has that of another viewer: the size that fits its container. The
        // one that it sent before is then out of date. A viewer that has sent none was
        // not in use, so its size goes before those of the others.
        viewer.hidden = msg.hidden;
        if (typeof msg.cols === "number" && typeof msg.rows === "number") {
          const size = { cols: msg.cols, rows: msg.rows };
          if (internal.sizes.has(ws)) internal.sizes.set(ws, size);
          else internal.sizes = new Map([[ws, size], ...internal.sizes]);
          // The viewer that the PTY had its size from can be gone or hidden.
          scheduleRestoreSize(internal);
        }
      } else if (msg.type === "pong") {
        if (viewer.pongDeadline) {
          clearTimeout(viewer.pongDeadline);
          viewer.pongDeadline = null;
        }
      }
    } catch {
      // Ignore malformed messages
    }
  });

  // A viewer leaving ends neither the session nor another viewer. When the PTY
  // had its size, the PTY gets that of a remaining viewer a moment later. The
  // pending quiescence check goes on, also when the last viewer leaves: a
  // session that nobody looks at is the one whose wait must be raised
  // (MBI-FR-022).
  ws.on("close", () => {
    dataHandler.dispose();
    exitHandler.dispose();
    clearViewerTimers(viewer);
    internal.viewers.delete(ws);
    internal.sizes.delete(ws);
    scheduleRestoreSize(internal);
    // Logged also when the session was destroyed, which empties `viewers`
    // before its sockets close: each attach line has its detach line.
    logViewerChange("terminal.socket-detached", internal);
  });
}

export function hasSession(sessionId: string): boolean {
  return sessions.has(sessionId);
}

/**
 * Write input into a session. It ends the wait of the session only when it submits
 * something, which a carriage return does. Text without one, such as a jig while
 * `jigs.autoExecute` is off, stays in the prompt until the user has read and submitted
 * it, and its echo ends no wait either.
 */
export function writeToSession(sessionId: string, data: string): boolean {
  const internal = sessions.get(sessionId);
  if (!internal?.pty) return false;
  writeInput(internal, data);
  if (data.includes("\r")) dismissNotificationsOnInput(internal);
  else noteRedrawAsked(internal, { byCore: true });
  return true;
}
