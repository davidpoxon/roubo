// The place of the host session of a delivery of contract 3, and what the
// bench offers for it (DCB-WU-011, DCB-FR-056, DCB-FR-057). Whether the host
// stopped is the rule of the line "Main session" (see hostStopped in
// ./session-line): it reads only the record, so a host session that is live
// in Roubo but gives no sign of life is stopped too.
//
//   Place     Where the host runs. `live` while the main session that the
//             bench launched is live in Roubo. `outside` while the record has
//             fresh beats and the bench has no session: a plain terminal
//             outside Roubo hosts the delivery. `ended` while the record has
//             fresh beats and the session of the bench ended: the beats can
//             be the last ones of that session or come from a host outside
//             Roubo, and the bench cannot tell which, so it claims neither.
//   Offers    A live session in Roubo offers its terminal. A stopped host
//             offers a relaunch, in place of the terminal. A host outside
//             Roubo offers neither: Roubo cannot open its terminal, and a
//             relaunch would start a second host. A host whose session ended
//             offers neither while its beats are fresh, for the same reason;
//             once they are old, it is stopped and offers the relaunch.
//
// A relaunch while the session of the bench is live in Roubo offers the
// terminal of that session first and starts no second session (DCB-TC-103):
// the bench runs one host session (see services/delivery-session-launcher.ts).

import type { DeliveryV3Record } from "../contract";
import type { DeliveryV3SessionView } from "../view";
import { HOSTLESS_PHASES, hostStopped, secondsBetween } from "./session-line";

/**
 * Where the host session is:
 *
 *   live     it gives signs of life from a session of the bench in Roubo
 *   outside  it gives signs of life, and the bench has no session
 *   ended    it gives signs of life, and the session of the bench ended
 *   stopped  it gives no sign of life (see hostStopped)
 *   done     the phase has no host (see HOSTLESS_PHASES)
 */
export type HostPlace = "live" | "outside" | "ended" | "stopped" | "done";

export interface HostModel {
  place: HostPlace;
  // Whether the main session that the bench launched runs in Roubo now.
  sessionLive: boolean;
  // What the line offers for the host.
  offersTerminal: boolean;
  offersRelaunch: boolean;
}

/** The host session of the record and the session of the view, at `now`. */
export function selectHost(
  record: Pick<DeliveryV3Record, "phase" | "host">,
  session: Pick<DeliveryV3SessionView, "state">,
  now: string,
): HostModel {
  const sessionLive = session.state === "live";
  const place: HostPlace = HOSTLESS_PHASES.includes(record.phase)
    ? "done"
    : hostStopped(record, now)
      ? "stopped"
      : sessionLive
        ? "live"
        : session.state === "ended"
          ? "ended"
          : "outside";
  return {
    place,
    sessionLive,
    // A stopped host offers the relaunch in place of the terminal: the
    // relaunch offers the terminal of a live session first.
    offersTerminal: sessionLive && place !== "stopped",
    offersRelaunch: place === "stopped",
  };
}

/**
 * What holds the layers above a merge at `now`: no host runs (the host
 * stopped, or the delivery is wound down), or the ledger waits for its
 * accept. Null while the kernel moves them at once. The operator can merge on
 * the forge in each case (DCB-FR-056).
 */
export function selectMergeHeld(
  record: Pick<DeliveryV3Record, "phase" | "host" | "ledger">,
  now: string,
): "host" | "ledger" | null {
  if (record.phase === "wound_down" || hostStopped(record, now)) return "host";
  return record.ledger.pending !== null ? "ledger" : null;
}

/** The age of the last sign of life in words for a dialog: `4 minutes`. */
export function silenceText(since: string, now: string): string {
  const seconds = secondsBetween(since, now);
  if (seconds === null) return "an unknown time";
  const whole = Math.max(0, Math.floor(seconds));
  if (whole < 60) return whole === 1 ? "1 second" : `${whole} seconds`;
  const minutes = Math.floor(whole / 60);
  if (minutes < 60) return minutes === 1 ? "1 minute" : `${minutes} minutes`;
  const hours = Math.floor(minutes / 60);
  return hours === 1 ? "1 hour" : `${hours} hours`;
}
