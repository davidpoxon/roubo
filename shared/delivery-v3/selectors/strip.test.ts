// The strip of what needs the operator (DCB-WU-004): each item in order of
// urgency with its title and its lines, and the final approval alone at the
// end of a delivery (DCB-TC-014, DCB-TC-021).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDeliveryV3Record, type DeliveryV3Record } from "../contract";
import type { DeliveryV3SessionView } from "../view";
import { MERGE_NOTE } from "./can-merge";
import { STRIP_KINDS, selectNothingNote, selectStrip } from "./strip";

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
    expect(items.map((item) => [item.kind, item.units])).toEqual([
      ["permission", []],
      ["stopped", []],
      ["ledger", []],
      ["merge", ["WU-002", "WU-006"]],
      ["decision", ["WU-005", "WU-004"]],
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
    expect(nth(items, 0).title).toBe("The delivery waits for your final approval");
    expect(nth(items, 0).lines).toEqual([
      "Each unit is merged and each gate is met. The approval ends the delivery.",
    ]);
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
    expect(ledger?.title).toBe("The ledger changed outside the kernel");
    expect(ledger?.lines).toEqual([
      "1 field differs. Nothing starts or moves until you accept the change or restore the file.",
    ]);
    expect(ledger?.since).toBe("2026-12-15T09:58:00.000Z");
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
    expect(ledger?.lines.at(0)).toMatch(/^0 fields differ\./);
    expect(ledger?.lines.at(-1)).toBe("units.WU-004: the unit is unknown");
  });

  it("dcb_tc_131_asks_for_a_corrected_or_restored_file_for_a_change_with_an_error_and_not_for_the_accept", () => {
    const record = urgentRecord();
    record.ledger = {
      ...record.ledger,
      pending: { digest: "sha-ledger-4", since: NOW, error: "the file is broken", changes: [] },
    };
    const ledger = selectStrip(record, NO_SESSION, NOW).find((item) => item.kind === "ledger");
    expect(ledger?.lines).toEqual([
      "0 fields differ. Nothing starts or moves until you correct or restore the file.",
      "the file is broken",
    ]);
    expect(ledger?.lines.join(" ")).not.toContain("accept");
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
    expect(ledger?.lines.at(-1)).toBe("bad\\u202eline\\u001b[31m");
  });

  it("dcb_wu_030_offers_no_accept_sentence_in_a_phase_that_does_not_permit_ledger_accept", () => {
    const record = { ...urgentRecord(), phase: "wound_down" as const };
    const ledger = selectStrip(record, NO_SESSION, NOW).find((item) => item.kind === "ledger");
    expect(ledger?.lines).toEqual([
      "1 field differs. Nothing starts or moves until you restore the file.",
    ]);
  });

  it("names each layer that can merge in one item, with the note to merge one at a time", () => {
    const merge = selectStrip(urgentRecord(), NO_SESSION, NOW).filter(
      (item) => item.kind === "merge",
    );
    expect(merge).toHaveLength(1);
    expect(nth(merge, 0).title).toBe("2 layers can merge now");
    expect(nth(merge, 0).lines).toEqual(["WU-002, WU-006", MERGE_NOTE]);
    expect(nth(merge, 0).merges.map((offer) => offer.pr)).toEqual([412, 420]);
  });

  it("says one layer for a single layer that can merge", () => {
    const merge = selectStrip(fixture(), NO_SESSION, NOW).find((item) => item.kind === "merge");
    expect(merge?.title).toBe("1 layer can merge now");
  });

  it("gives the URL of a PR only when it is on the forge origin", () => {
    const record = urgentRecord();
    const layer = record.stacks[2]?.layers[0];
    if (layer === undefined) throw new Error("no layer WU-006");
    layer.pr = { number: 420, url: "javascript:alert(1)" };
    const merge = selectStrip(record, NO_SESSION, NOW).find((item) => item.kind === "merge");
    expect(merge?.merges.map((offer) => [offer.pr, offer.url])).toEqual([
      [412, "https://github.com/demo/demo/pull/412"],
      [420, null],
    ]);
  });

  it("shows no stopped host in the phase complete, however old the beat", () => {
    const record = { ...urgentRecord(), phase: "complete" as const };
    const kinds = selectStrip(record, NO_SESSION, NOW).map((item) => item.kind);
    expect(kinds).not.toContain("stopped");
  });

  it("says how long the stopped host shows no sign of life, and that a layer can still merge", () => {
    const stopped = selectStrip(urgentRecord(), NO_SESSION, NOW).find(
      (item) => item.kind === "stopped",
    );
    expect(stopped?.title).toBe("The host session stopped");
    expect(stopped?.lines).toEqual([
      "No sign of life for 5 minutes. Controls wait until a host runs again. You can still merge a layer on the forge.",
    ]);
  });
});

describe("DCB-TC-088 a paused or a wound-down delivery has an item with its resume", () => {
  it("dcb_tc_088_a_paused_delivery_has_the_paused_item_after_the_urgent_ones_and_before_the_merges", () => {
    const record: DeliveryV3Record = {
      ...fixture(),
      phase: "paused",
      host: { ...fixture().host, run_seen_at: NOW },
    };
    const items = selectStrip(record, NO_SESSION, NOW);
    expect(items.map((item) => item.kind)).toEqual(["paused", "merge", "decision"]);
    expect(nth(items, 0).title).toBe("The delivery is paused");
    expect(nth(items, 0).lines).toEqual(["No new work starts until you resume it."]);
  });

  it("dcb_tc_105_a_wound_down_delivery_has_the_wound_down_item_and_no_stopped_host", () => {
    const record: DeliveryV3Record = { ...fixture(), phase: "wound_down" };
    const items = selectStrip(record, NO_SESSION, NOW);
    expect(items.map((item) => item.kind)).toEqual(["wound_down", "merge", "decision"]);
    expect(nth(items, 0).title).toBe("The delivery is wound down");
    expect(nth(items, 0).lines).toEqual([
      "A resume writes the control and starts the host session again.",
    ]);
  });
});

describe("DCB-TC-013 the decision item opens the card of its decision", () => {
  it("dcb_tc_013_the_decision_item_carries_the_id_of_its_oldest_decision_and_no_other_item_does", () => {
    const items = selectStrip(urgentRecord(), NO_SESSION, NOW);
    const decision = items.find((entry) => entry.kind === "decision");
    expect(decision?.decision).toBe("D-1");
    expect(decision?.decisions).toEqual(["D-1", "D-2"]);
    expect(decision?.title).toBe("2 decisions wait for you");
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
    expect(decisions.map((entry) => entry.decisions)).toEqual([["D-2"]]);
    expect(nth(decisions, 0).title).toBe("1 decision waits for your review");
    expect(nth(decisions, 0).review).toBe(true);
  });

  it("marks a taken decision beside a raised one, and the item still waits for an answer", () => {
    const base = fixture();
    const raised = nth(base.decisions, 0);
    const record: DeliveryV3Record = {
      ...base,
      decisions: [
        raised,
        {
          ...raised,
          id: "D-2",
          status: "taken",
          answer: "On the control",
          by: "agent",
          raised_at: "2026-12-15T09:59:00.000Z",
        },
      ],
    };
    const decision = selectStrip(record, NO_SESSION, NOW).find(
      (entry) => entry.kind === "decision",
    );
    expect(decision?.review).toBe(false);
    expect(decision?.title).toBe("2 decisions wait for you");
    expect(decision?.lines.at(1)).toMatch(/Taken, it waits for your review\.$/);
  });

  it("opens the oldest raised decision when an older one is taken", () => {
    const base = fixture();
    const raised = nth(base.decisions, 0);
    const record: DeliveryV3Record = {
      ...base,
      decisions: [
        {
          ...raised,
          id: "D-0",
          status: "taken",
          answer: "On the control",
          by: "agent",
          raised_at: "2026-12-15T09:00:00.000Z",
        },
        { ...raised, id: "D-9", raised_at: "2026-12-15T09:30:00.000Z" },
      ],
    };
    const decision = selectStrip(record, NO_SESSION, NOW).find(
      (entry) => entry.kind === "decision",
    );
    // The button reads "Answer", so it opens the decision that needs one.
    expect(decision?.review).toBe(false);
    expect(decision?.decisions).toEqual(["D-0", "D-9"]);
    expect(decision?.decision).toBe("D-9");
  });
});

describe("DCB-TC-021 each item of the strip has a text that names it", () => {
  it("dcb_tc_021_each_item_has_a_title_and_a_line_and_no_two_kinds_share_a_title", () => {
    const record = { ...urgentRecord(), phase: "paused" as const };
    const items = selectStrip(record, ASKS, NOW);
    for (const item of items) {
      expect(STRIP_KINDS).toContain(item.kind);
      expect(item.title.length, item.kind).toBeGreaterThan(0);
      expect(item.lines.join("").length, item.kind).toBeGreaterThan(0);
    }
    expect(new Set(items.map((item) => item.title)).size).toBe(items.length);
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
  });
});

describe("the strip with no item says what the delivery does", () => {
  it("counts the agents that work and the layers that wait for their checks", () => {
    const record = fixture();
    expect(selectNothingNote(record)).toBe("1 agent works, 1 layer waits for checks");
  });

  it("gives no note with no agent and no layer that waits for the forge", () => {
    const record: DeliveryV3Record = {
      ...fixture(),
      host: { ...fixture().host, agents: [] },
      stacks: [],
    };
    expect(selectNothingNote(record)).toBeNull();
  });
});
