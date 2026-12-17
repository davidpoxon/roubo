// The strip of what needs the operator (DCB-WU-004): each item in order of
// urgency, and the final approval alone at the end of a delivery
// (DCB-TC-014, DCB-TC-021).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDeliveryV3Record, type DeliveryV3Record } from "../contract";
import type { DeliveryV3SessionView } from "../view";
import { STRIP_KINDS, STRIP_LABEL, selectStrip } from "./strip";

const RECORD = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../fixtures/delivery-record.running.valid.json",
);

function fixture(): DeliveryV3Record {
  const read = parseDeliveryV3Record(JSON.parse(fs.readFileSync(RECORD, "utf8")));
  if (!read.ok) throw new Error(read.errors.join("; "));
  return read.data;
}

function nth<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`no item at ${index}`);
  return item;
}

const NOW = "2026-12-15T10:00:00.000Z";
const NO_SESSION: DeliveryV3SessionView = { id: null, state: "none", attention: null };
const ASKS: DeliveryV3SessionView = {
  id: "s-1",
  state: "live",
  attention: { kind: "asks", since: "2026-12-15T09:59:00.000Z" },
};

/**
 * The record of DCB-TC-014: a stopped host, a changed ledger, two layers that
 * can merge and two open decisions.
 */
function urgentRecord(): DeliveryV3Record {
  const record = fixture();
  const decision = nth(record.decisions, 0);
  const layer = nth(nth(record.stacks, 0).layers, 0);
  return {
    ...record,
    updated_at: NOW,
    host: { ...record.host, run_seen_at: "2026-12-15T09:55:00.000Z" },
    ledger: {
      pending: {
        digest: "sha-ledger-2",
        since: "2026-12-15T09:58:00.000Z",
        error: null,
        changes: [
          { path: "units.WU-004.title", before: "Show the strip", after: "Show the strip first" },
        ],
      },
      repairs: 0,
    },
    stacks: [
      ...record.stacks,
      {
        id: "s3",
        repo: "roubo",
        status: "open",
        layers: [
          {
            ...layer,
            unit: "WU-006",
            pr: { number: 420, url: "https://github.com/demo/demo/pull/420" },
          },
        ],
      },
    ],
    decisions: [
      // The later decision comes first in the record, the strip sorts by age.
      {
        ...decision,
        id: "D-2",
        unit: "WU-004",
        question: "Which name does the strip use?",
        raised_at: "2026-12-15T09:50:00.000Z",
      },
      decision,
      { ...decision, id: "D-0", status: "answered", raised_at: "2026-12-15T09:00:00.000Z" },
    ],
  };
}

describe("DCB-TC-014 the strip orders its items by urgency", () => {
  it("dcb_tc_014_puts_the_permission_request_the_stopped_host_and_the_changed_ledger_first_then_the_merges_then_the_decisions", () => {
    const items = selectStrip(urgentRecord(), ASKS, NOW);
    expect(items.map((item) => [item.kind, item.unit])).toEqual([
      ["permission", null],
      ["stopped", null],
      ["ledger", null],
      ["merge", "WU-002"],
      ["merge", "WU-006"],
      ["decision", "WU-005"],
      ["decision", "WU-004"],
    ]);
  });

  it("dcb_tc_014_a_record_in_awaiting_approval_with_no_other_open_item_gives_the_final_approval_only", () => {
    const record = fixture();
    const done: DeliveryV3Record = {
      ...record,
      phase: "awaiting_approval",
      host: { ...record.host, run_seen_at: NOW },
      stacks: record.stacks.map((stack) => ({
        ...stack,
        status: "merged",
        layers: stack.layers.map((layer) => ({ ...layer, state: "merged" as const, wait: null })),
      })),
      decisions: [],
    };
    const items = selectStrip(done, NO_SESSION, NOW);
    expect(items.map((item) => item.kind)).toEqual(["approval"]);
    expect(nth(items, 0).text).toBe("The delivery waits for your final approval.");
  });

  it("dcb_tc_014_with_no_item_the_strip_is_empty", () => {
    const record = fixture();
    const quiet: DeliveryV3Record = {
      ...record,
      host: { ...record.host, run_seen_at: NOW },
      stacks: [],
      decisions: [],
    };
    expect(selectStrip(quiet, NO_SESSION, NOW)).toEqual([]);
  });

  it("says that the ledger changed outside the kernel with ledger.pending set", () => {
    const ledger = selectStrip(urgentRecord(), NO_SESSION, NOW).find(
      (item) => item.kind === "ledger",
    );
    expect(ledger?.text).toBe(
      "The ledger changed outside the kernel (1 change). Accept the change for the kernel to go on.",
    );
    expect(ledger?.age).toBe("2 min ago");
  });

  it("names the error of a changed ledger that the kernel could not read", () => {
    const record = urgentRecord();
    record.ledger = {
      ...record.ledger,
      pending: {
        digest: "sha-ledger-3",
        since: NOW,
        error: "units.WU-004: the unit is unknown",
        changes: [],
      },
    };
    const ledger = selectStrip(record, NO_SESSION, NOW).find((item) => item.kind === "ledger");
    expect(ledger?.text).toMatch(/\(0 changes\).*units\.WU-004: the unit is unknown$/);
  });

  it("dcb_tc_131_asks_for_a_corrected_or_restored_file_for_a_change_with_an_error_and_not_for_the_accept", () => {
    const record = urgentRecord();
    record.ledger = {
      ...record.ledger,
      pending: { digest: "sha-ledger-4", since: NOW, error: "the file is broken", changes: [] },
    };
    const ledger = selectStrip(record, NO_SESSION, NOW).find((item) => item.kind === "ledger");
    expect(ledger?.text).toBe(
      "The ledger changed outside the kernel (0 changes). Correct or restore the file for the kernel to go on. the file is broken",
    );
    expect(ledger?.text).not.toContain("Accept");
  });

  it("dcb_tc_096_shows_a_hidden_character_of_the_error_as_its_escape", () => {
    const record = urgentRecord();
    record.ledger = {
      ...record.ledger,
      pending: {
        digest: "sha-ledger-5",
        since: NOW,
        error: "bad\u202eline\u001b[31m",
        changes: [],
      },
    };
    const ledger = selectStrip(record, NO_SESSION, NOW).find((item) => item.kind === "ledger");
    expect(ledger?.text.endsWith("bad\\u202eline\\u001b[31m")).toBe(true);
  });

  it("dcb_wu_030_offers_no_accept_sentence_in_a_phase_that_does_not_permit_ledger_accept", () => {
    const record = { ...urgentRecord(), phase: "wound_down" as const };
    const ledger = selectStrip(record, NO_SESSION, NOW).find((item) => item.kind === "ledger");
    expect(ledger?.text).toBe("The ledger changed outside the kernel (1 change).");
  });

  it("names the PR of a layer that can merge", () => {
    const merge = selectStrip(urgentRecord(), NO_SESSION, NOW).filter(
      (item) => item.kind === "merge",
    );
    expect(merge.map((item) => item.text)).toEqual([
      "WU-002 can merge with PR #412.",
      "WU-006 can merge with PR #420.",
    ]);
  });

  it("gives the URL of a PR only when it is on https://github.com/", () => {
    const record = urgentRecord();
    const layer = record.stacks[2]?.layers[0];
    if (layer === undefined) throw new Error("no layer WU-006");
    layer.pr = { number: 420, url: "javascript:alert(1)" };
    const merge = selectStrip(record, NO_SESSION, NOW).filter((item) => item.kind === "merge");
    expect(merge.map((item) => item.pr)).toEqual([
      { number: 412, url: "https://github.com/demo/demo/pull/412" },
      { number: 420, url: null },
    ]);
  });

  it("shows no stopped host in the phase complete, however old the beat", () => {
    const record = { ...urgentRecord(), phase: "complete" as const };
    const kinds = selectStrip(record, NO_SESSION, NOW).map((item) => item.kind);
    expect(kinds).not.toContain("stopped");
  });
});

describe("DCB-TC-013 the decision item opens the card of its decision", () => {
  it("dcb_tc_013_a_decision_item_carries_the_id_of_its_decision_and_no_other_item_does", () => {
    const items = selectStrip(fixture(), NO_SESSION, NOW);
    const decision = items.find((entry) => entry.kind === "decision");
    expect(decision?.decision).toBe("D-1");
    for (const entry of items.filter((other) => other.kind !== "decision")) {
      expect(entry.decision).toBeNull();
    }
  });
});

describe("an open decision of the strip", () => {
  it("lists a taken decision that waits for review, and no answered or withdrawn one", () => {
    const base = fixture();
    const raised = nth(base.decisions, 0);
    const record: DeliveryV3Record = {
      ...base,
      decisions: [
        { ...raised, id: "D-2", status: "taken", answer: "On the control", by: "agent" },
        { ...raised, id: "D-3", status: "answered", answer: "On the control", by: "operator" },
        { ...raised, id: "D-4", status: "withdrawn" },
      ],
    };
    const decisions = selectStrip(record, NO_SESSION, NOW).filter(
      (entry) => entry.kind === "decision",
    );
    expect(decisions.map((entry) => entry.decision)).toEqual(["D-2"]);
    expect(nth(decisions, 0).text).toContain("Taken, it waits for your review.");
  });
});

describe("DCB-TC-021 each item of the strip has a text that names it", () => {
  it("dcb_tc_021_each_kind_has_a_label_and_each_item_carries_it", () => {
    for (const kind of STRIP_KINDS) expect(STRIP_LABEL[kind].length, kind).toBeGreaterThan(0);
    expect(new Set(Object.values(STRIP_LABEL)).size).toBe(STRIP_KINDS.length);
    for (const item of selectStrip(urgentRecord(), ASKS, NOW)) {
      expect(item.label).toBe(STRIP_LABEL[item.kind]);
      expect(item.text.length).toBeGreaterThan(0);
    }
  });
});
