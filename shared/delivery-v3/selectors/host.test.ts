// The place of the host session of a delivery of contract 3 (DCB-WU-011): a
// stopped host, the host outside Roubo, and what the bench offers.
import { describe, expect, it } from "vitest";
import type { DeliveryV3Record } from "../contract";
import type { DeliveryV3SessionView } from "../view";
import { selectHost, selectMergeHeld, silenceText } from "./host";

const NOW = "2026-12-15T09:40:00.000Z";

function record(
  secondsSinceBeat: number,
  phase: DeliveryV3Record["phase"] = "running",
): Pick<DeliveryV3Record, "phase" | "host"> {
  return {
    phase,
    host: {
      run_seen_at: new Date(Date.parse(NOW) - secondsSinceBeat * 1000).toISOString(),
      yield: null,
      agents: [],
      permission_mode: "acceptEdits",
    },
  };
}

const LIVE: Pick<DeliveryV3SessionView, "state"> = { state: "live" };
const ENDED: Pick<DeliveryV3SessionView, "state"> = { state: "ended" };
const NONE: Pick<DeliveryV3SessionView, "state"> = { state: "none" };

describe("the place of a host with no host to run", () => {
  it("shows no host to run in the phases with no host, with no relaunch", () => {
    expect(selectHost(record(600, "wound_down"), ENDED, NOW)).toMatchObject({
      place: "done",
      offersRelaunch: false,
    });
    expect(selectHost(record(600, "complete"), ENDED, NOW)).toMatchObject({
      place: "done",
      offersRelaunch: false,
    });
  });
});

describe("DCB-TC-097: a stopped host offers a relaunch", () => {
  it("dcb_tc_097 an ended session with a last beat 121 seconds old is stopped, with the age and a relaunch", () => {
    const host = selectHost(record(121), ENDED, NOW);
    expect(host).toMatchObject({
      place: "stopped",
      sessionLive: false,
      offersTerminal: false,
      offersRelaunch: true,
    });
  });

  it("dcb_tc_097 a new beat from the relaunched session shows a live session with its terminal", () => {
    const host = selectHost(record(3), LIVE, NOW);
    expect(host).toMatchObject({
      place: "live",
      offersTerminal: true,
      offersRelaunch: false,
    });
  });
});

describe("DCB-TC-103: a live session in Roubo with old beats", () => {
  it("dcb_tc_103 a live session whose last beat is 130 seconds old is stopped, and the bench knows that the session is live", () => {
    const host = selectHost(record(130), LIVE, NOW);
    expect(host.place).toBe("stopped");
    expect(host.sessionLive).toBe(true);
    expect(host.offersRelaunch).toBe(true);
    // The relaunch offers the terminal first; the line shows the relaunch.
    expect(host.offersTerminal).toBe(false);
  });
});

describe("DCB-TC-104: a host outside Roubo", () => {
  it("dcb_tc_104 fresh beats with no session of the bench show the host outside Roubo, with no terminal and no relaunch", () => {
    const host = selectHost(record(8), NONE, NOW);
    expect(host).toMatchObject({
      place: "outside",
      sessionLive: false,
      offersTerminal: false,
      offersRelaunch: false,
    });
  });

  it("dcb_tc_104 fresh beats after the session of the bench ended show the ended session, not a host outside Roubo, with no terminal and no relaunch", () => {
    const host = selectHost(record(8), ENDED, NOW);
    expect(host).toMatchObject({
      place: "ended",
      sessionLive: false,
      offersTerminal: false,
      offersRelaunch: false,
    });
    expect(selectHost(record(121), ENDED, NOW)).toMatchObject({
      place: "stopped",
      offersRelaunch: true,
    });
  });

  it("dcb_tc_104 150 seconds after the outside host stops, the bench shows the stopped host and offers a relaunch", () => {
    const host = selectHost(record(150), NONE, NOW);
    expect(host).toMatchObject({ place: "stopped", offersRelaunch: true });
  });
});

describe("the silence of the host in words", () => {
  it("names seconds, minutes and hours", () => {
    expect(silenceText(record(1).host.run_seen_at, NOW)).toBe("1 second");
    expect(silenceText(record(45).host.run_seen_at, NOW)).toBe("45 seconds");
    expect(silenceText(record(60).host.run_seen_at, NOW)).toBe("1 minute");
    expect(silenceText(record(240).host.run_seen_at, NOW)).toBe("4 minutes");
    expect(silenceText(record(7200).host.run_seen_at, NOW)).toBe("2 hours");
    expect(silenceText("not a time", NOW)).toBe("an unknown time");
  });
});

describe("DCB-FR-056 what holds the layers above a merge", () => {
  const PENDING = {
    digest: "b81d07c",
    since: NOW,
    error: null,
    changes: [{ path: "settings.round_limit", before: 3, after: 4 }],
  };
  function held(
    secondsSinceBeat: number,
    phase: DeliveryV3Record["phase"] = "running",
    pending: DeliveryV3Record["ledger"]["pending"] = null,
  ) {
    return selectMergeHeld(
      { ...record(secondsSinceBeat, phase), ledger: { pending, repairs: 0 } },
      NOW,
    );
  }

  it("holds nothing while a host runs and the ledger waits for no accept", () => {
    expect(held(30)).toBeNull();
    expect(held(120)).toBeNull();
    expect(held(30, "paused")).toBeNull();
  });

  it("names the host for a stopped host and for a wound-down delivery", () => {
    expect(held(121)).toBe("host");
    expect(held(30, "wound_down")).toBe("host");
    // No host runs, so the host comes before the ledger.
    expect(held(121, "running", PENDING)).toBe("host");
  });

  it("names the ledger while a live host waits for its accept", () => {
    expect(held(30, "running", PENDING)).toBe("ledger");
  });
});
