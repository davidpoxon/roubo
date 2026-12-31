// What an agent of a v3 delivery does. The panel "Agents" and the layer of the
// unit on the stack board show the same facts, so both take them from here.
//
//   Setting   The model and the effort: the setting of the unit in the plan for
//             the role of the unit, else the setting of the role.
//   Does      What the layer of its unit owes, such as `Fixes the findings, round
//             2 of 3`, while a coder owes it. The layer owes something else once
//             the delivery is paused or a layer below moves, and its agent works
//             on. A role that owes no code has a text of its own. An agent that
//             waits for the end of a usage limit, for a login or for the end of an
//             outage says so (see ./unattended). With a stopped host, no one knows
//             what the agent does, so the text says that it is the last known.
//   Now       What the agent does right now, from the activity that the kernel
//             writes beside the record: `Runs the tests`, since when, and the start
//             of its last message. An activity that the kernel did not write
//             again for ACTIVITY_STALE_SECONDS tells nothing, and so does one of
//             an agent that waits or whose host stopped.

import type { DeliveryV3Activity } from "../activity";
import type { DeliveryV3Record } from "../contract";
import { roundText } from "./owed";
import { durationText, hostStopped, secondsBetween } from "./session-line";
import { pauseOf, pauseText, pauseUntilText } from "./unattended";

type Agent = DeliveryV3Record["host"]["agents"][number];
type OwedKind = NonNullable<DeliveryV3Record["stacks"][number]["layers"][number]["owed"]>["kind"];

/** The age of the activity above which it is unknown. The kernel writes it every 15 seconds. */
export const ACTIVITY_STALE_SECONDS = 45;

export interface AgentWork {
  dispatch: string;
  // The unit of the agent, or null for an agent of no unit.
  unit: string | null;
  role: string;
  // The model and the effort: `opus, high`, or null.
  setting: string | null;
  // What the agent does: `Writes the code, round 1 of 3`.
  does: string;
  since: string | null;
  // False while the agent waits, and once its host stopped.
  works: boolean;
}

export interface AgentNow {
  // What the agent does at this moment: `Runs the tests`.
  text: string;
  since: string;
  // `40 s`.
  age: string;
  // The start of its last message, or null.
  said: string | null;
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

const KIND_TEXT: Readonly<Record<string, string>> = {
  think: "Thinks",
  agent: "Waits for a subagent",
  test: "Runs the tests",
  check: "Runs the checks",
  install: "Installs packages",
  commit: "Commits",
  edit: "Edits files",
  run: "Runs a command",
  read: "Reads files",
};

function doesText(record: DeliveryV3Record, agent: Agent, now: string): string {
  const pause = pauseOf(agent);
  const stopped = hostStopped(record, now);
  if (pause !== null) {
    // Only a host that runs tries again.
    return stopped ? pauseText(pause) : `${pauseText(pause)}. ${pauseUntilText(pause)}.`;
  }
  const text = workText(record, agent);
  return stopped
    ? `Host stopped. Last known: ${text.charAt(0).toLowerCase()}${text.slice(1)}`
    : text;
}

function workText(record: DeliveryV3Record, agent: Agent): string {
  const role = agent.role ?? "";
  if (Object.hasOwn(ROLE_DOES, role)) return ROLE_DOES[role] ?? "";
  const layers = record.stacks.flatMap((stack) => stack.layers);
  const owed = layers.find((layer) => layer.unit === agent.unit)?.owed ?? null;
  const text = owed === null ? undefined : CODER_DOES[owed.kind];
  if (owed === null || text === undefined) return "Works on the unit";
  const round = roundText(owed.round, record.settings.round_limit);
  return round === null ? text : `${text}, ${round}`;
}

function workOf(record: DeliveryV3Record, agent: Agent, now: string): AgentWork {
  const unit = record.plan.units.find((one) => one.id === agent.unit);
  // The plan gives the setting of the role of the unit. Another role that works
  // on the unit, such as a helper, has the setting of its role.
  const ofRole = agent.role === null ? undefined : record.plan.roles[agent.role];
  const setting = unit !== undefined && unit.role === agent.role ? unit : ofRole;
  const parts = [setting?.model, setting?.effort].filter((part) => part != null);
  return {
    dispatch: agent.dispatch,
    unit: agent.unit,
    role: agent.role ?? "agent",
    setting: parts.length === 0 ? null : parts.join(", "),
    does: doesText(record, agent, now),
    since: agent.since,
    works: pauseOf(agent) === null && !hostStopped(record, now),
  };
}

/** The agents that run, in the order of the record. */
export function selectAgentWork(record: DeliveryV3Record, now: string): AgentWork[] {
  return record.host.agents
    .filter((agent) => agent.kind === "running")
    .map((agent) => workOf(record, agent, now));
}

/** What the agent does right now, or null when the activity does not tell. */
export function selectAgentNow(
  work: Pick<AgentWork, "dispatch" | "works">,
  activity: DeliveryV3Activity | null,
  now: string,
): AgentNow | null {
  if (activity === null || !work.works) return null;
  const age = secondsBetween(activity.at, now);
  if (age === null || age > ACTIVITY_STALE_SECONDS) return null;
  const found = activity.agents.find((agent) => agent.dispatch === work.dispatch);
  if (found === undefined) return null;
  const kind = Object.hasOwn(KIND_TEXT, found.kind) ? KIND_TEXT[found.kind] : undefined;
  return {
    text: found.label ?? kind ?? "Works",
    since: found.since,
    age: durationText(found.since, now),
    said: found.said,
  };
}
