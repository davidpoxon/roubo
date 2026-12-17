// The changed ledger of the bench (DCB-WU-030): the change view of
// `ledger.pending`, the text of each value, and the count of the accepted
// repairs in the header (DCB-TC-096, DCB-TC-129, DCB-TC-131).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDeliveryV3Record, type DeliveryV3Record } from "../contract";
import {
  LEDGER_ACCEPT_TEXT,
  LEDGER_HELD_TEXT,
  ledgerValueText,
  repairsText,
  selectLedgerChange,
} from "./ledger";

const RECORD = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../fixtures/delivery-record.running.valid.json",
);

const NOW = "2026-12-15T10:00:00.000Z";

function fixture(): DeliveryV3Record {
  const read = parseDeliveryV3Record(JSON.parse(fs.readFileSync(RECORD, "utf8")));
  if (!read.ok) throw new Error(read.errors.join("; "));
  return read.data;
}

/** The record of DCB-TC-129: three changes, no error, two repairs. */
function changedRecord(error: string | null = null): DeliveryV3Record {
  const record = fixture();
  return {
    ...record,
    ledger: {
      pending: {
        digest: "b81d07c",
        since: "2026-12-15T09:57:00.000Z",
        error,
        changes: [
          { path: "units.WU-007.status", before: "open", after: "planned" },
          { path: "units.WU-007.round", before: 2, after: 0 },
          { path: "settings.round_limit", before: 3, after: 4 },
        ],
      },
      repairs: 2,
    },
  };
}

describe("selectLedgerChange", () => {
  it("dcb_tc_129_shows_a_row_for_each_changed_path_with_its_value_before_and_after", () => {
    const change = selectLedgerChange(changedRecord(), NOW);
    expect(change).not.toBeNull();
    expect(change?.digest).toBe("b81d07c");
    expect(change?.age).toBe("3 min ago");
    expect(change?.rows).toEqual([
      { path: "units.WU-007.status", before: '"open"', after: '"planned"' },
      { path: "units.WU-007.round", before: "2", after: "0" },
      { path: "settings.round_limit", before: "3", after: "4" },
    ]);
    expect(change?.canAccept).toBe(true);
    expect(change?.note).toBe(LEDGER_ACCEPT_TEXT);
  });

  it("dcb_tc_131_a_change_with_an_error_offers_no_accept_and_says_that_nothing_moves", () => {
    const error =
      'units.WU-007.status cannot go from "published" to "planned": the ledger model has no such transition.';
    const change = selectLedgerChange(changedRecord(error), NOW);
    expect(change?.error).toBe(error);
    expect(change?.canAccept).toBe(false);
    expect(change?.note).toBe(LEDGER_HELD_TEXT);
    expect(change?.note).toBe("Nothing starts or moves until the file is corrected or restored.");
  });

  it("dcb_wu_030_has_no_change_view_with_ledger_pending_null", () => {
    expect(selectLedgerChange(fixture(), NOW)).toBeNull();
  });
});

describe("ledgerValueText", () => {
  it("dcb_tc_096_keeps_markup_as_its_characters_and_shows_a_terminal_escape_as_its_escape", () => {
    const value = "<img src=x onerror=alert(1)>\u001b[31mred\u001b[0m";
    const text = ledgerValueText(value);
    expect(text).toBe('"<img src=x onerror=alert(1)>\\u001b[31mred\\u001b[0m"');
    // No raw control character is left in the text.
    const controls = [...text].filter((char) => {
      const code = char.charCodeAt(0);
      return code < 0x20 || (code >= 0x7f && code <= 0x9f);
    });
    expect(controls).toEqual([]);
  });

  it("dcb_tc_096_escapes_del_and_the_c1_controls_that_json_leaves_raw", () => {
    expect(ledgerValueText("a\u007fb\u009bc")).toBe('"a\\u007fb\\u009bc"');
  });

  it.each([
    [null, "null"],
    [true, "true"],
    [{ status: "open" }, '{"status":"open"}'],
    [["WU-001"], '["WU-001"]'],
    [undefined, "absent"],
  ])("dcb_wu_030_shows_%j_as_%s", (value, text) => {
    expect(ledgerValueText(value)).toBe(text);
  });
});

describe("repairsText", () => {
  it("dcb_tc_129_counts_the_accepted_repairs", () => {
    expect(repairsText(changedRecord())).toBe("2 repairs accepted");
    const three = changedRecord();
    three.ledger = { pending: null, repairs: 3 };
    expect(repairsText(three)).toBe("3 repairs accepted");
  });

  it("dcb_wu_030_names_one_repair_and_shows_nothing_with_none", () => {
    const record = fixture();
    expect(repairsText({ ledger: { ...record.ledger, repairs: 1 } })).toBe("1 repair accepted");
    expect(repairsText({ ledger: { ...record.ledger, repairs: 0 } })).toBe(null);
  });
});
