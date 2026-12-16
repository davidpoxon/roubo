// The line "Main session" of the v3 Delivery tab (DCB-WU-004): what the host
// session does, what the kernel waits for and the last sign of life of the
// host.
//
// Each fact comes from the record and the session of the view, at `now`, the
// server time of the read. The line reads no event.
//
//   State     The state of the host session, as text: it asks for a
//             permission, its delivery is done, it stopped, it waits at its
//             prompt, or it runs.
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
//             an old yield still beats (DCB-TC-099).

import type { DeliveryV3Phase, DeliveryV3Record } from "../contract";
import type { DeliveryV3SessionView } from "../view";
import { ageText, phaseLabel } from "../view";
import { selectWait } from "./board";

/** The age of the last sign of life above which the host counts as stopped. */
export const STOPPED_AFTER_SECONDS = 120;

/** The age of an open yield above which the line shows a warning. */
export const YIELD_WARN_AFTER_SECONDS = 60 * 60;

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

export type HostState = "asks" | "done" | "stopped" | "idle" | "running";

/** The tone of each state, for its status indicator. The text names it too. */
export const HOST_STATE_TONE: Record<HostState, "active" | "preparing" | "error" | "idle"> = {
  asks: "preparing",
  done: "idle",
  stopped: "error",
  idle: "preparing",
  running: "active",
};

export interface SessionWork {
  dispatch: string;
  unit: string | null;
  role: string | null;
  kind: DeliveryV3Record["host"]["agents"][number]["kind"];
  // The agent in words: `coder of WU-007`, `verifier of the gate WU-006`.
  agent: string;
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
  permissionMode: string | null;
  work: SessionWork[];
  yield: SessionYield | null;
  waits: SessionWaitGroup[];
  // True when the kernel waits for no yield and no layer waits.
  waitsNothing: boolean;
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
      if (agent.kind === "lost") parts.push("lost");
      if (age !== null) parts.push(age);
      return {
        dispatch: agent.dispatch,
        unit: agent.unit,
        role: agent.role,
        kind: agent.kind,
        agent: name,
        since: agent.since,
        age,
        text: parts.join(" · "),
      };
    });
}

/** The open yield of the host in words, with its warning, or null. */
export function selectSessionYield(
  hostYield: DeliveryV3Record["host"]["yield"],
  now: string,
): SessionYield | null {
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
      open !== null && open > YIELD_WARN_AFTER_SECONDS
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
      const wait = selectWait(layer.wait, now);
      if (wait === null) continue;
      const group = groups.get(wait.reason);
      if (group === undefined) {
        groups.set(wait.reason, {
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

function hostState(
  record: DeliveryV3Record,
  session: DeliveryV3SessionView,
  stopped: boolean,
): { state: HostState; text: string } {
  if (session.attention?.kind === "asks") return { state: "asks", text: "asks for a permission" };
  if (HOSTLESS_PHASES.includes(record.phase)) {
    return { state: "done", text: `done · ${phaseLabel(record.phase)}` };
  }
  if (stopped) return { state: "stopped", text: "stopped" };
  if (session.attention?.kind === "idle") return { state: "idle", text: "waits at its prompt" };
  return { state: "running", text: "running" };
}

/** The line "Main session" of the record and the session at `now`. */
export function selectSessionLine(
  record: DeliveryV3Record,
  session: DeliveryV3SessionView,
  now: string,
): SessionLineModel {
  const stopped = hostStopped(record, now);
  const { state, text } = hostState(record, session, stopped);
  const hostYield = selectSessionYield(record.host.yield, now);
  const waits = selectLayerWaits(record, now);
  const seenAge = ageText(record.host.run_seen_at, now);
  return {
    state,
    stateText: text,
    tone: HOST_STATE_TONE[state],
    stopped,
    permissionMode: record.host.permission_mode,
    work: selectSessionWork(record, now),
    yield: hostYield,
    waits,
    waitsNothing: hostYield === null && waits.length === 0,
    seen: { at: record.host.run_seen_at, age: seenAge, text: `last sign of life ${seenAge}` },
  };
}
