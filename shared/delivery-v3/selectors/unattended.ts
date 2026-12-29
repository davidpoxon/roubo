// What auto mode changes in the view of a delivery that nobody watches.
//
//   Goes on   From contract 3.3.0, a delivery in auto mode has no open cap, and
//             its `run` goes on past a yield. So the open cap of the settings
//             does not count, and an old yield is no sign of a stall.
//   Pauses    An agent whose session ended at a usage limit, with an expired
//             login or in an outage waits, and the kernel starts its session
//             again (`paused` of the agent). Only the login needs the operator.

import type { DeliveryV3Mode, DeliveryV3Record } from "../contract";
import { isFromMinor } from "../contract";
import { utcClockText } from "./run-time";

type Agent = DeliveryV3Record["host"]["agents"][number];
export type AgentPause = NonNullable<Agent["paused"]>;

/** Whether the delivery goes on with nobody there, in its own mode or in `mode`. */
export function goesOnAlone(
  record: Pick<DeliveryV3Record, "contract" | "mode">,
  mode: DeliveryV3Mode = record.mode,
): boolean {
  return mode === "auto" && isFromMinor(record.contract, 3);
}

/** Whether the open cap of the settings does not count, in the mode of the record or in `mode`. */
export function capIsUnused(
  record: Pick<DeliveryV3Record, "contract" | "mode" | "settings">,
  mode: DeliveryV3Mode = record.mode,
): boolean {
  return record.settings.open_cap > 0 && goesOnAlone(record, mode);
}

/** The pause of an agent that waits, or null for one that works or that ended. */
export function pauseOf(agent: Agent): AgentPause | null {
  return agent.kind === "running" ? (agent.paused ?? null) : null;
}

const PAUSE_END: Readonly<Record<AgentPause["kind"], string>> = {
  limit: "for the end of a usage limit",
  login: "for you to log in again",
  outage: "for the end of an outage",
};

/** What an agent that waits needs: `Waits for the end of a usage limit`. */
export function pauseText(pause: Pick<AgentPause, "kind">): string {
  return `Waits ${PAUSE_END[pause.kind]}`;
}

/** When the kernel starts the session again: `Tries again at 14:20 UTC`. */
export function pauseUntilText(pause: Pick<AgentPause, "until">): string {
  return `Tries again at ${utcClockText(pause.until)}`;
}

/** The pauses of the agents, the ones that need the operator first, then the first to end. */
export function selectPauses(record: Pick<DeliveryV3Record, "host">): AgentPause[] {
  const last = (pause: AgentPause) => (pause.kind === "login" ? 0 : 1);
  return record.host.agents
    .flatMap((agent) => pauseOf(agent) ?? [])
    .sort((a, b) => last(a) - last(b) || Date.parse(a.until) - Date.parse(b.until));
}

/** The agents that wait in one line, or null with none: `1 agent waits for the end of a usage limit`. */
export function pausesText(pauses: readonly AgentPause[]): string | null {
  const texts = (Object.keys(PAUSE_END) as AgentPause["kind"][]).flatMap((kind) => {
    const count = pauses.filter((pause) => pause.kind === kind).length;
    if (count === 0) return [];
    return [`${count} ${count === 1 ? "agent waits" : "agents wait"} ${PAUSE_END[kind]}`];
  });
  return texts.length === 0 ? null : texts.join(", ");
}
