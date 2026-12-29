// The panel "Agents" of the v3 Delivery tab (#2197): how many agents can work at
// once, what each one does now, and why no agent takes a free place.
//
//   Limit     `plan.parallel_limit`, the most agents that work at once. The kernel
//             chooses it from the plan, or the operator fixed it.
//   Used      One place for each agent of `host.agents` that runs. The kernel
//             frees the place of an agent in the pass that gives it as returned
//             or lost, and the record can keep that entry for a long time.
//   Does      What the layer of its unit owes, such as `Fixes the findings, round
//             2 of 3`, while a coder owes it. The layer owes something else once
//             the delivery is paused or a layer below moves, and its agent works
//             on. A role that owes no code has a text of its own. An agent that
//             waits for the end of a usage limit, for a login or for the end of an
//             outage says so, and keeps its place (see ./unattended).
//   Free      The places that are left. A reason shows only when no work can
//             start: the delivery holds each start, the open cap is reached,
//             each unit that is left waits for something else, or only gates are
//             left.
//   Progress  The units that are merged and the gates that passed.
//
// The UI says "place" and not "slot": the brand retires that word.

import type { DeliveryV3Record } from "../contract";
import { selectWait } from "./board";
import { waitsForOperator } from "./decisions";
import { roundText } from "./owed";
import { gateUnitsOf, hostStopped } from "./session-line";
import { pauseOf, pauseText, pauseUntilText } from "./unattended";

type Agent = DeliveryV3Record["host"]["agents"][number];
type OwedKind = NonNullable<DeliveryV3Record["stacks"][number]["layers"][number]["owed"]>["kind"];

export interface AgentPlace {
  dispatch: string;
  // The unit of the agent, or null for an agent of no unit.
  unit: string | null;
  // The title of the unit in the plan, or null when the plan gives no other
  // name than its id.
  title: string | null;
  gate: boolean;
  role: string;
  // The model and the effort: `opus, high`, or null.
  setting: string | null;
  // What the agent does: `Writes the code`.
  does: string;
  since: string | null;
}

export interface AgentPlaces {
  used: AgentPlace[];
  limit: number;
  free: number;
  // `2 of 5 in use`.
  text: string;
  // Why no agent takes a free place, or null when all are in use or when work can start.
  freeNote: string | null;
  // `6 of 26 units merged, 1 of 3 gates passed`.
  progress: string;
}

const CODER_DOES: Partial<Record<OwedKind, string>> = {
  code: "Writes the code",
  rework: "Fixes the findings",
  resolve: "Resolves a conflict",
  clean_state: "Commits what it left behind",
  publish: "Publishes the layer",
  republish: "Publishes the layer again",
};

const ROLE_DOES: Readonly<Record<string, string>> = {
  verifier: "Verifies the gate",
  helper: "Helps another agent",
  judge: "Answers a decision",
};

function doesText(record: DeliveryV3Record, agent: Agent, now: string): string {
  const pause = pauseOf(agent);
  if (pause !== null) {
    // Only a host that runs tries again.
    return hostStopped(record, now)
      ? pauseText(pause)
      : `${pauseText(pause)}. ${pauseUntilText(pause)}.`;
  }
  const role = agent.role ?? "";
  if (Object.hasOwn(ROLE_DOES, role)) return ROLE_DOES[role] ?? "";
  const layers = record.stacks.flatMap((stack) => stack.layers);
  const owed = layers.find((layer) => layer.unit === agent.unit)?.owed ?? null;
  const text = owed === null ? undefined : CODER_DOES[owed.kind];
  if (owed === null || text === undefined) return "Works on the unit";
  const round = owed.kind === "rework" ? roundText(owed.round, record.settings.round_limit) : null;
  return round === null ? text : `${text}, ${round}`;
}

function placeOf(
  record: DeliveryV3Record,
  agent: Agent,
  gates: ReadonlySet<string>,
  now: string,
): AgentPlace {
  const unit = record.plan.units.find((one) => one.id === agent.unit);
  // The plan gives the setting of the role of the unit. Another role that works
  // on the unit, such as a helper, has the setting of its role.
  const ofRole = agent.role === null ? undefined : record.plan.roles[agent.role];
  const setting = unit !== undefined && unit.role === agent.role ? unit : ofRole;
  const parts = [setting?.model, setting?.effort].filter((part) => part != null);
  return {
    dispatch: agent.dispatch,
    unit: agent.unit,
    title: unit === undefined || unit.title === unit.id ? null : unit.title,
    gate: agent.unit !== null && gates.has(agent.unit),
    role: agent.role ?? "agent",
    setting: parts.length === 0 ? null : parts.join(", "),
    does: doesText(record, agent, now),
    since: agent.since,
  };
}

// What the gates that are left wait for, once each unit has started.
function gatesLeftText(record: DeliveryV3Record): string {
  const started = "Each unit has started.";
  const left = record.gates.filter((gate) => gate.status !== "passed");
  if (left.length === 0 || left.some((gate) => gate.status === "running")) return started;
  const ids = new Set(left.map((gate) => gate.unit));
  const asks = record.decisions.some(
    (one) => one.unit !== null && ids.has(one.unit) && waitsForOperator(record, one),
  );
  if (asks) return `${started} A gate waits for your decision.`;
  const open = record.units.filter((unit) => !ids.has(unit.id) && unit.status !== "merged");
  const [name, waits] =
    left.length === 1
      ? [`The gate ${left[0]?.unit}`, "waits"]
      : ["The gates that are left", "wait"];
  if (open.some((unit) => unit.wait?.reason === "operator_merge")) {
    return `${started} ${name} ${waits} for the layers to merge.`;
  }
  return open.some((unit) => unit.status === "started")
    ? `${started} ${name} ${waits} for the units that work.`
    : started;
}

// Why no work can start now, or null when a unit can start.
function whyNothingStarts(record: DeliveryV3Record, now: string): string | null {
  if (record.ledger.pending !== null) return "No agent starts until the ledger is settled.";
  if (record.phase === "paused") return "No agent starts while the delivery is paused.";
  if (record.phase === "winding_down") return "No agent starts while the delivery winds down.";
  if (hostStopped(record, now)) return "No agent starts until the host session runs again.";
  const left = record.units.filter((unit) => unit.status === "planned");
  if (left.length === 0) return gatesLeftText(record);
  const waits = left.map((unit) => selectWait(record, unit.wait, now));
  // The kernel starts a unit that waits for nothing, or for a place or its agent.
  if (waits.some((wait) => wait === null || ["slot", "agent"].includes(wait.reason))) return null;
  if (waits.some((wait) => wait?.reason === "cap")) {
    return "The open cap is reached: no new unit starts until a layer merges.";
  }
  const reasons = new Set(waits.flatMap((wait) => (wait === null ? [] : [wait.text])));
  const [reason] = reasons;
  if (reasons.size === 1 && reason !== undefined) {
    return left.length === 1
      ? `The unit that is left ${reason}.`
      : `Each unit that is left ${reason}.`;
  }
  return "Each unit that is left waits. The map of the dependencies says for what.";
}

function progressText(record: DeliveryV3Record, gates: ReadonlySet<string>): string {
  const units = record.units.filter(
    (unit) => !gates.has(unit.id) && unit.status !== "skipped" && unit.status !== "retired",
  );
  const merged = units.filter((unit) => unit.status === "merged").length;
  const parts = [`${merged} of ${units.length} ${units.length === 1 ? "unit" : "units"} merged`];
  const planned = record.gates.length;
  if (planned > 0) {
    const passed = record.gates.filter((gate) => gate.status === "passed").length;
    parts.push(`${passed} of ${planned} ${planned === 1 ? "gate" : "gates"} passed`);
  }
  return parts.join(", ");
}

/** The agents that work now, against the most that can work at once. */
export function selectAgentPlaces(record: DeliveryV3Record, now: string): AgentPlaces {
  const gates = gateUnitsOf(record);
  const used = record.host.agents
    .filter((agent) => agent.kind === "running")
    .map((agent) => placeOf(record, agent, gates, now));
  const limit = record.plan.parallel_limit;
  const free = Math.max(0, limit - used.length);
  return {
    used,
    limit,
    free,
    text: `${used.length} of ${limit} in use`,
    freeNote: free === 0 ? null : whyNothingStarts(record, now),
    progress: progressText(record, gates),
  };
}

/** Whether the phase has agents that work, so the tab shows the panel. */
export function showsAgentPlaces(record: Pick<DeliveryV3Record, "phase">): boolean {
  return ["running", "verifying", "paused", "winding_down"].includes(record.phase);
}
