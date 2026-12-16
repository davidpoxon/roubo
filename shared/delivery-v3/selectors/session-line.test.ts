// The line "Main session" (DCB-WU-004): the state of the host session, each
// piece of work with its age, what the kernel waits for and the last sign of
// life (DCB-TC-098, DCB-TC-099, DCB-TC-100, DCB-TC-021).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  V3_PHASES,
  V3_WAIT_REASONS,
  parseDeliveryV3Record,
  type DeliveryV3Record,
} from "../contract";
import type { DeliveryV3SessionView } from "../view";
import { WAIT_REASON_TEXT } from "./board";
import {
  STOPPED_AFTER_SECONDS,
  durationText,
  hostStopped,
  selectSessionLine,
} from "./session-line";

const RECORD = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../fixtures/delivery-record.running.valid.json",
);

function fixture(): DeliveryV3Record {
  const read = parseDeliveryV3Record(JSON.parse(fs.readFileSync(RECORD, "utf8")));
  if (!read.ok) throw new Error(read.errors.join("; "));
  return read.data;
}

// The item at `index`, which the test knows is there.
function nth<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`no item at ${index}`);
  return item;
}

const NO_SESSION: DeliveryV3SessionView = { id: null, state: "none", attention: null };
const NOW = "2026-12-15T10:00:00.000Z";

function at(offsetSeconds: number, from = NOW): string {
  return new Date(Date.parse(from) + offsetSeconds * 1000).toISOString();
}

/** A record whose host beat at `seenAt`, in `phase`, with no agent and no yield. */
function hostRecord(
  seenAt: string,
  phase: DeliveryV3Record["phase"] = "running",
): DeliveryV3Record {
  const record = fixture();
  return {
    ...record,
    phase,
    host: { ...record.host, run_seen_at: seenAt, yield: null, agents: [] },
  };
}

describe("DCB-TC-098 the line names each piece of work and what the kernel waits for", () => {
  it("dcb_tc_098_names_the_coder_of_wu_007_and_the_verifier_of_the_gate_wu_006_with_their_ages", () => {
    const record = fixture();
    record.plan.units.push({
      ...nth(record.plan.units, 0),
      id: "WU-007",
      kind: "code",
    });
    record.gates = [{ unit: "WU-006", status: "running", passed: 0, failed: 0, undecided: 3 }];
    record.host = {
      ...record.host,
      run_seen_at: at(-20),
      yield: { id: "y-9", issued_at: at(-4 * 60), items: 2 },
      agents: [
        {
          dispatch: "d-1",
          unit: "WU-007",
          role: "coder",
          kind: "running",
          since: at(-12 * 60),
          resumed: false,
        },
        {
          dispatch: "d-2",
          unit: "WU-006",
          role: "verifier",
          kind: "running",
          since: at(-3 * 60),
          resumed: false,
        },
        {
          dispatch: "d-0",
          unit: "WU-001",
          role: "coder",
          kind: "returned",
          since: at(-50 * 60),
          resumed: false,
        },
      ],
    };
    const line = selectSessionLine(record, NO_SESSION, NOW);
    expect(line.work.map((work) => work.text)).toEqual([
      "coder of WU-007 · 12 min",
      "verifier of the gate WU-006 · 3 min",
    ]);
    // What the kernel waits for: the open yield with its two items, and the
    // wait of each layer by its reason.
    expect(line.yield?.text).toBe("the host to report 2 items of yield y-9 · open 4 min");
    expect(line.waits.map((wait) => [wait.reason, wait.units])).toEqual([
      ["operator_merge", ["WU-002"]],
      ["dependency", ["WU-003"]],
      ["forge", ["WU-004"]],
    ]);
    expect(line.waitsNothing).toBe(false);
    // The age of the last sign of life.
    expect(line.seen.text).toBe("last sign of life 20 s ago");
    expect(line.state).toBe("running");
  });

  it("dcb_tc_098_reads_the_wait_of_the_layers_and_skips_a_merged_layer", () => {
    const record = fixture();
    const layer = nth(nth(record.stacks, 0).layers, 0);
    layer.state = "merged";
    const line = selectSessionLine(record, NO_SESSION, record.updated_at);
    expect(line.waits.flatMap((wait) => wait.units)).not.toContain("WU-002");
  });

  it("dcb_tc_098_names_an_agent_with_no_role_or_no_unit", () => {
    const record = fixture();
    record.host.agents = [
      { dispatch: "d-1", unit: null, role: "helper", kind: "running", since: null, resumed: false },
      { dispatch: "d-2", unit: "WU-004", role: null, kind: "lost", since: at(-90), resumed: true },
    ];
    const line = selectSessionLine(record, NO_SESSION, NOW);
    expect(line.work.map((work) => work.text)).toEqual([
      "helper",
      "agent of WU-004 · lost · 1 min",
    ]);
  });

  it("dcb_tc_098_says_the_kernel_waits_for_nothing_with_no_yield_and_no_wait", () => {
    const record = hostRecord(NOW);
    record.stacks = [];
    const line = selectSessionLine(record, NO_SESSION, NOW);
    expect(line.waitsNothing).toBe(true);
    expect(line.yield).toBeNull();
  });

  it("shows the permission mode of host.permission_mode", () => {
    const record = fixture();
    expect(selectSessionLine(record, NO_SESSION, NOW).permissionMode).toBe("acceptEdits");
    record.host.permission_mode = null;
    expect(selectSessionLine(record, NO_SESSION, NOW).permissionMode).toBeNull();
  });
});

describe("DCB-TC-099 a yield open for more than 60 minutes shows a warning and no stop", () => {
  function withYield(minutes: number) {
    const record = hostRecord(at(-10));
    record.host.yield = { id: "y-4", issued_at: at(-minutes * 60), items: 2 };
    return selectSessionLine(record, NO_SESSION, NOW);
  }

  it("dcb_tc_099_a_yield_of_59_minutes_shows_no_warning", () => {
    expect(withYield(59).yield?.warning).toBeNull();
  });

  it("dcb_tc_099_a_yield_of_61_minutes_shows_a_warning_with_text_and_the_host_is_not_stopped", () => {
    const line = withYield(61);
    expect(line.yield?.warning).toBe(
      "Yield y-4 is open for 1 h 1 min: the host still shows signs of life, but it has not reported its items",
    );
    expect(line.stopped).toBe(false);
    expect(line.state).toBe("running");
    expect(line.stateText).not.toMatch(/stop/);
  });

  it("dcb_tc_099_a_yield_of_exactly_60_minutes_shows_no_warning", () => {
    expect(withYield(60).yield?.warning).toBeNull();
  });
});

describe("DCB-TC-100 the bench shows a stopped host in at most 150 seconds and never too early", () => {
  it("dcb_tc_100_beats_each_30_seconds_for_30_minutes_show_no_stopped_host", () => {
    const start = Date.parse(NOW);
    let lastBeat = start;
    let stopped = 0;
    // The fake clock moves a second at a time, and the host beats each 30 s.
    for (let second = 0; second <= 30 * 60; second += 1) {
      const now = start + second * 1000;
      if (second % 30 === 0) lastBeat = now;
      const record = hostRecord(new Date(lastBeat).toISOString());
      if (hostStopped(record, new Date(now).toISOString())) stopped += 1;
    }
    expect(stopped).toBe(0);
  });

  it("dcb_tc_100_119_seconds_after_the_last_beat_shows_no_stopped_host", () => {
    const lastBeat = at(30 * 60);
    const record = hostRecord(lastBeat);
    expect(hostStopped(record, at(119, lastBeat))).toBe(false);
    expect(selectSessionLine(record, NO_SESSION, at(119, lastBeat)).state).toBe("running");
  });

  it("dcb_tc_100_150_seconds_after_the_last_beat_shows_the_stopped_host", () => {
    const lastBeat = at(30 * 60);
    const record = hostRecord(lastBeat);
    expect(hostStopped(record, at(150, lastBeat))).toBe(true);
    const line = selectSessionLine(record, NO_SESSION, at(150, lastBeat));
    expect(line.state).toBe("stopped");
    expect(line.stateText).toBe("stopped");
    expect(line.seen.text).toBe("last sign of life 2 min ago");
  });

  it("dcb_tc_100_the_host_is_stopped_only_above_120_seconds", () => {
    const lastBeat = at(30 * 60);
    const record = hostRecord(lastBeat);
    expect(STOPPED_AFTER_SECONDS).toBe(120);
    expect(hostStopped(record, at(120, lastBeat))).toBe(false);
    expect(hostStopped(record, at(121, lastBeat))).toBe(true);
  });

  it("dcb_tc_100_an_old_beat_in_the_phases_wound_down_and_complete_shows_no_stopped_host", () => {
    for (const phase of ["wound_down", "complete"] as const) {
      const record = hostRecord(at(-6 * 3600), phase);
      expect(hostStopped(record, NOW), phase).toBe(false);
      const line = selectSessionLine(record, NO_SESSION, NOW);
      expect(line.state, phase).toBe("done");
      expect(line.stopped, phase).toBe(false);
    }
  });

  it("dcb_tc_100_an_old_beat_in_each_other_phase_shows_the_stopped_host", () => {
    for (const phase of V3_PHASES.filter((each) => each !== "wound_down" && each !== "complete")) {
      expect(hostStopped(hostRecord(at(-150), phase), NOW), phase).toBe(true);
    }
  });
});

describe("DCB-TC-021 each state of the line has a text that names it", () => {
  it("dcb_tc_021_names_each_state_of_the_host_in_text", () => {
    const asks: DeliveryV3SessionView = {
      id: "s-1",
      state: "live",
      attention: { kind: "asks", since: at(-30) },
    };
    const idle: DeliveryV3SessionView = { ...asks, attention: { kind: "idle", since: at(-30) } };
    const texts = [
      selectSessionLine(hostRecord(at(-10)), NO_SESSION, NOW),
      selectSessionLine(hostRecord(at(-10)), asks, NOW),
      selectSessionLine(hostRecord(at(-10)), idle, NOW),
      selectSessionLine(hostRecord(at(-300)), NO_SESSION, NOW),
      selectSessionLine(hostRecord(at(-300), "complete"), NO_SESSION, NOW),
    ].map((line) => [line.state, line.stateText]);
    expect(texts).toEqual([
      ["running", "running"],
      ["asks", "asks for a permission"],
      ["idle", "waits at its prompt"],
      ["stopped", "stopped"],
      ["done", "done · complete"],
    ]);
  });

  it("dcb_tc_021_names_each_wait_reason_of_the_layers_in_text", () => {
    const record = fixture();
    const template = nth(nth(record.stacks, 0).layers, 0);
    record.stacks = [
      {
        id: "s1",
        repo: "roubo",
        status: "open",
        layers: [...V3_WAIT_REASONS, "later_reason"].map((reason, index) => ({
          ...template,
          unit: `WU-${index}`,
          state: "open" as const,
          wait: { reason, since: NOW, on: [] },
        })),
      },
    ];
    const line = selectSessionLine(record, NO_SESSION, NOW);
    for (const reason of V3_WAIT_REASONS) {
      expect(line.waits.find((wait) => wait.reason === reason)?.text).toBe(
        WAIT_REASON_TEXT[reason],
      );
    }
    expect(line.waits.at(-1)).toMatchObject({ known: false, text: "waits: later_reason" });
  });
});

describe("durationText", () => {
  it("gives seconds, minutes, and hours with minutes", () => {
    expect(durationText(at(-8), NOW)).toBe("8 s");
    expect(durationText(at(-12 * 60 - 5), NOW)).toBe("12 min");
    expect(durationText(at(-2 * 3600), NOW)).toBe("2 h");
    expect(durationText(at(-(2 * 3600 + 5 * 60)), NOW)).toBe("2 h 5 min");
    expect(durationText(at(30), NOW)).toBe("0 s");
    expect(durationText("not a time", NOW)).toBe("an unknown time");
  });
});
