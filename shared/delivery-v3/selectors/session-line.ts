// The line "Main session" of the v3 Delivery tab (DCB-WU-004): what the host
// session does, what the kernel waits for and the last sign of life of the
// host.
//
// Each fact comes from the record and the session of the view, at `now`, the
// server time of the read. The line reads no event.
//
//   State     The state of the host session, as one sentence. The first
//             that holds: it asks for a permission, its delivery ended, it
//             stopped, it waits for the accept of a changed ledger, it is
//             paused, it waits for the final approval or for the confirmation
//             of the plan, it waits at its prompt, each of its agents waits for a
//             usage limit, a login or an outage (see ./unattended), it does the
//             same work for too long, or it runs.
//   Note      What the state means for the operator, such as `It can do no
//             new work until you answer`. A state with no note of its own
//             shows only what the kernel waits for.
//   Stopped   The host stopped when its last sign of life (`host.run_seen_at`)
//             is more than STOPPED_AFTER_SECONDS old, in each phase but
//             `wound_down` and `complete`. A live host beats each 30 seconds,
//             so four missed beats are a stop. The tab counts on from the
//             `now` of the view each second, so it shows the stop well inside
//             150 seconds (DCB-TC-100).
//   Work      Each agent of `host.agents` that runs or was lost, named by its
//             role and its unit (`coder of WU-007`, `verifier of the gate
//             WU-006`), with the time it has run.
//   Waits     What the kernel waits for: the open yield of `host.yield`, and
//             the wait of each layer (`layers[].wait`) by its reason. A yield
//             open for more than YIELD_WARN_AFTER_SECONDS shows a warning,
//             and the warning never calls the host stopped: a live host with
//             an old yield still beats (DCB-TC-099). One agent that runs for
//             more than LONG_WORK_AFTER_SECONDS shows the same warning. Each
//             of the two is the state of a host that runs and has no other
//             state: a paused delivery says that it is paused. A stopped
//             host and an ended delivery show no wait: the record keeps the
//             last ones, and no kernel waits. A delivery in auto mode goes on
//             past a yield, so its old yield gives no warning, and the time of an
//             agent that waits is no long work.
//   Cap       While the strip shows the item of the open cap (see ./open-cap),
//             a host that runs and has no other state names the units that
//             the cap holds: `The open cap holds WU-008`.
//   Seen      The last sign of life of the host: `alive 8 s ago` while it
//             runs, `last sign of life 4 min ago` once it stopped, and the
//             time it ended in a phase with no host.

import type { DeliveryV3Phase, DeliveryV3Record } from "../contract";
import type { DeliveryV3SessionView } from "../view";
import { ageText } from "../view";
import { selectWait } from "./board";
import { selectOpenCapPrompt } from "./open-cap";
import { utcClockText } from "./run-time";
import {
  goesOnAlone,
  pauseOf,
  pauseText,
  pausesText,
  pauseUntilText,
  selectPauses,
} from "./unattended";

/** The age of the last sign of life above which the host counts as stopped. */
export const STOPPED_AFTER_SECONDS = 120;

/** The age of an open yield above which the line shows a warning. */
export const YIELD_WARN_AFTER_SECONDS = 60 * 60;

/** The time one agent runs above which the line shows a warning. */
export const LONG_WORK_AFTER_SECONDS = 60 * 60;

/** The warning of a yield or a piece of work that is open too long. */
export const LONG_NOTE = "More than 60 min. This can be a long run or a stall.";

/** The phases in which no host runs, so an old sign of life is no stop. */
export const HOSTLESS_PHASES: readonly DeliveryV3Phase[] = ["wound_down", "complete"];

/** The seconds from `since` to `now`, or null when either is not a time. */
export function secondsBetween(since: string, now: string): number | null {
  const seconds = (Date.parse(now) - Date.parse(since)) / 1000;
  return Number.isNaN(seconds) ? null : seconds;
}

/** A span of time in words: `8 s`, `12 min`, `2 h 5 min`. */
export function durationText(since: string, now: string): string {
  const raw = secondsBetween(since, now);
  if (raw === null) return "an unknown time";
  const seconds = Math.max(0, Math.floor(raw));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest === 0 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 60)} h ${rest} min`;
}

/**
 * Whether the host of the record stopped at `now`: its last sign of life is
 * more than STOPPED_AFTER_SECONDS old, and the phase is one in which a host
 * runs.
 */
export function hostStopped(
  record: Pick<DeliveryV3Record, "phase" | "host">,
  now: string,
): boolean {
  if (HOSTLESS_PHASES.includes(record.phase)) return false;
  const age = secondsBetween(record.host.run_seen_at, now);
  return age !== null && age > STOPPED_AFTER_SECONDS;
}

export type HostState =
  | "asks"
  | "done"
  | "stopped"
  | "ledger"
  | "paused"
  | "approval"
  | "confirmation"
  | "idle"
  | "waits"
  | "long"
  | "running";

/** The tone of each state, for its status indicator. The text names it too. */
export const HOST_STATE_TONE: Record<HostState, "active" | "preparing" | "error" | "idle"> = {
  asks: "preparing",
  done: "idle",
  stopped: "error",
  ledger: "preparing",
  paused: "idle",
  approval: "preparing",
  confirmation: "preparing",
  idle: "idle",
  waits: "preparing",
  long: "preparing",
  running: "active",
};

export interface SessionWork {
  dispatch: string;
  unit: string | null;
  role: string | null;
  kind: DeliveryV3Record["host"]["agents"][number]["kind"];
  // The agent in words: `coder of WU-007`, `verifier of the gate WU-006`.
  agent: string;
  // True when the unit of the agent is a gate.
  gate: boolean;
  // True while the agent waits for a usage limit, a login or an outage.
  waits: boolean;
  since: string | null;
  // The time it has run: `12 min`, or null with no start time.
  age: string | null;
  // The whole piece of work in one line: `coder of WU-007 · 12 min`.
  text: string;
}

export interface SessionYield {
  id: string;
  items: number;
  since: string;
  age: string;
  text: string;
  // The warning of a yield open too long, or null.
  warning: string | null;
}

export interface SessionWaitGroup {
  reason: string;
  // False for a reason of a later minor, which reads by its name.
  known: boolean;
  text: string;
  // The units of the layers that wait for this reason, in record order.
  units: string[];
}

export interface SessionLineModel {
  state: HostState;
  stateText: string;
  tone: (typeof HOST_STATE_TONE)[HostState];
  stopped: boolean;
  // What the state means for the operator, or null.
  note: string | null;
  permissionMode: string | null;
  work: SessionWork[];
  yield: SessionYield | null;
  waits: SessionWaitGroup[];
  // True when the kernel waits for no yield and no layer waits.
  waitsNothing: boolean;
  // False for a stopped host and an ended delivery: no kernel waits.
  showsWaits: boolean;
  seen: { at: string; age: string; text: string };
}

function agentName(
  agent: DeliveryV3Record["host"]["agents"][number],
  gates: ReadonlySet<string>,
): string {
  const role = agent.role ?? "agent";
  if (agent.unit === null) return role;
  return gates.has(agent.unit) ? `${role} of the gate ${agent.unit}` : `${role} of ${agent.unit}`;
}

/** The units of the record that are gates, by their plan or by `gates`. */
export function gateUnitsOf(record: Pick<DeliveryV3Record, "plan" | "gates">): Set<string> {
  const gates = new Set(record.gates.map((gate) => gate.unit));
  for (const unit of record.plan.units) if (unit.kind === "gate") gates.add(unit.id);
  return gates;
}

/** Each agent that runs or was lost, with the time it has run. */
export function selectSessionWork(record: DeliveryV3Record, now: string): SessionWork[] {
  const gates = gateUnitsOf(record);
  return record.host.agents
    .filter((agent) => agent.kind !== "returned")
    .map((agent) => {
      const name = agentName(agent, gates);
      const age = agent.since === null ? null : durationText(agent.since, now);
      const parts = [name];
      const waits = pauseOf(agent) !== null;
      if (agent.kind === "lost") parts.push("lost");
      if (waits) parts.push("waits");
      if (age !== null) parts.push(age);
      return {
        dispatch: agent.dispatch,
        unit: agent.unit,
        role: agent.role,
        kind: agent.kind,
        agent: name,
        gate: agent.unit !== null && gates.has(agent.unit),
        waits,
        since: agent.since,
        age,
        text: parts.join(" · "),
      };
    });
}

/** The open yield of the host in words, with its warning, or null. */
export function selectSessionYield(
  record: Pick<DeliveryV3Record, "contract" | "mode" | "host">,
  now: string,
): SessionYield | null {
  const hostYield = record.host.yield;
  if (hostYield === null) return null;
  const age = durationText(hostYield.issued_at, now);
  const open = secondsBetween(hostYield.issued_at, now);
  const items = hostYield.items === 1 ? "1 item" : `${hostYield.items} items`;
  return {
    id: hostYield.id,
    items: hostYield.items,
    since: hostYield.issued_at,
    age,
    text: `the host to report ${items} of yield ${hostYield.id} · open ${age}`,
    warning:
      open !== null && open > YIELD_WARN_AFTER_SECONDS && !goesOnAlone(record)
        ? `Yield ${hostYield.id} is open for ${age}: the host still shows signs of life, but it has not reported its items`
        : null,
  };
}

/** The waits of the layers that are not merged, by reason, in record order. */
export function selectLayerWaits(record: DeliveryV3Record, now: string): SessionWaitGroup[] {
  const groups = new Map<string, SessionWaitGroup>();
  for (const stack of record.stacks) {
    for (const layer of stack.layers) {
      if (layer.state === "merged") continue;
      const wait = selectWait(record, layer.wait, now);
      if (wait === null) continue;
      // One reason has two texts: a decision waits for the operator or for the judge.
      const group = groups.get(wait.text);
      if (group === undefined) {
        groups.set(wait.text, {
          reason: wait.reason,
          known: wait.known,
          text: wait.text,
          units: [layer.unit],
        });
      } else {
        group.units.push(layer.unit);
      }
    }
  }
  return [...groups.values()];
}

function runsText(work: readonly SessionWork[]): string {
  const running = work.filter((piece) => piece.kind !== "lost" && !piece.waits).length;
  if (running === 0) return "No agent runs";
  return running === 1 ? "Runs 1 piece of work" : `Runs ${running} pieces of work`;
}

// The longest time that one agent runs, when it is above the limit.
function longWork(work: readonly SessionWork[], now: string): SessionWork | null {
  let longest: { piece: SessionWork; seconds: number } | null = null;
  for (const piece of work) {
    if (piece.kind === "lost" || piece.waits || piece.since === null) continue;
    const seconds = secondsBetween(piece.since, now);
    if (seconds === null || seconds <= LONG_WORK_AFTER_SECONDS) continue;
    if (longest === null || seconds > longest.seconds) longest = { piece, seconds };
  }
  return longest?.piece ?? null;
}

function hostState(
  record: DeliveryV3Record,
  session: DeliveryV3SessionView,
  stopped: boolean,
  work: readonly SessionWork[],
  hostYield: SessionYield | null,
  now: string,
): { state: HostState; text: string; note: string | null } {
  if (session.attention?.kind === "asks") {
    return {
      state: "asks",
      text: "Asks for a permission in the terminal",
      note: "It can do no new work until you answer",
    };
  }
  if (record.phase === "wound_down") {
    return {
      state: "done",
      text: "Ended after the wind-down",
      note: "The record keeps the state of each unit",
    };
  }
  if (record.phase === "complete") {
    return { state: "done", text: "The delivery is complete", note: null };
  }
  if (stopped)
    return { state: "stopped", text: "Stopped", note: "Last known work, from the record" };
  if (record.ledger.pending !== null) {
    return {
      state: "ledger",
      text:
        record.ledger.pending.error === null
          ? "Waits for you to accept the ledger"
          : "Waits for you to correct the ledger",
      note: "The work that runs can finish",
    };
  }
  if (record.phase === "paused") {
    return { state: "paused", text: "Paused", note: "The work that runs can finish" };
  }
  if (record.phase === "awaiting_approval") {
    return { state: "approval", text: "Waits for your final approval", note: null };
  }
  if (record.phase === "awaiting_confirmation") {
    return { state: "confirmation", text: "Waits for you to confirm the plan", note: null };
  }
  if (session.attention?.kind === "idle") {
    return { state: "idle", text: "Waits at its prompt", note: null };
  }
  const pauses = selectPauses(record);
  const [pause] = pauses;
  const works = work.some((piece) => piece.kind !== "lost" && !piece.waits);
  if (pause !== undefined && !works) {
    return { state: "waits", text: pauseText(pause), note: pauseUntilText(pause) };
  }
  const long = longWork(work, now);
  if (long !== null) {
    return { state: "long", text: `Same work for ${long.age ?? "a long time"}`, note: LONG_NOTE };
  }
  if (hostYield?.warning != null) {
    return { state: "long", text: `Same yield for ${hostYield.age}`, note: LONG_NOTE };
  }
  return {
    state: "running",
    text: runsText(work),
    note: pausesText(pauses) ?? capNote(record, now),
  };
}

/** What the open cap holds, `The open cap holds WU-008`, or null with no unit under it. */
function capNote(record: DeliveryV3Record, now: string): string | null {
  const held = selectOpenCapPrompt(record, now)?.held ?? [];
  return held.length === 0 ? null : `The open cap holds ${held.join(", ")}`;
}

/** The line "Main session" of the record and the session at `now`. */
export function selectSessionLine(
  record: DeliveryV3Record,
  session: DeliveryV3SessionView,
  now: string,
): SessionLineModel {
  const stopped = hostStopped(record, now);
  const work = selectSessionWork(record, now);
  const hostYield = selectSessionYield(record, now);
  const { state, text, note } = hostState(record, session, stopped, work, hostYield, now);
  const waits = selectLayerWaits(record, now);
  const seenAge = ageText(record.host.run_seen_at, now);
  // The run of a wound-down or complete delivery ended. A host session that
  // still asks for a permission keeps its state, but not the run.
  const ended = record.phase === "wound_down" || record.phase === "complete";
  const seenText = ended
    ? Number.isNaN(Date.parse(record.host.run_seen_at))
      ? "ended at an unknown time"
      : `ended at ${utcClockText(record.host.run_seen_at)}`
    : stopped
      ? `last sign of life ${seenAge}`
      : `alive ${seenAge}`;
  return {
    state,
    stateText: text,
    // A complete delivery keeps the dot of a delivery that works (DESIGN.md
    // Session line).
    tone: record.phase === "complete" ? "active" : HOST_STATE_TONE[state],
    stopped,
    note,
    permissionMode: record.host.permission_mode,
    work,
    yield: hostYield,
    waits,
    waitsNothing: hostYield === null && waits.length === 0,
    showsWaits: !stopped && !ended,
    seen: { at: record.host.run_seen_at, age: seenAge, text: seenText },
  };
}
