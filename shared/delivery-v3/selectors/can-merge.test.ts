// The `canMerge` selector (DCB-WU-002): true only for a ready layer on the
// trunk. A stopped host and the phase `wound_down` do not change it.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  V3_LAYER_STATES,
  V3_PHASES,
  parseDeliveryV3Record,
  type DeliveryV3Record,
} from "../contract";
import { selectBoard } from "./board";
import {
  MERGE_NOTE,
  canMerge,
  mergeButtonLabel,
  mergeNowText,
  mergeShortButtonLabel,
  mergeUnitButtonLabel,
  mergeUnitButtonText,
  selectForgeFacts,
  selectMergeOffer,
  waitAgeText,
} from "./can-merge";

const RECORD = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../fixtures/delivery-record.running.valid.json",
);

function fixture(): DeliveryV3Record {
  const read = parseDeliveryV3Record(JSON.parse(fs.readFileSync(RECORD, "utf8")));
  if (!read.ok) throw new Error(read.errors.join("; "));
  return read.data;
}

describe("canMerge", () => {
  it("is true only for a layer whose state is ready and whose base is null", () => {
    for (const state of V3_LAYER_STATES) {
      expect(canMerge({ state, base: null }), state).toBe(state === "ready");
      expect(canMerge({ state, base: "WU-001" }), `${state} on a base`).toBe(false);
    }
  });

  it("does not change with a stopped host or the phase wound_down", () => {
    const record = fixture();
    const before = selectBoard(record, record.updated_at)
      .stacks.flatMap((stack) => stack.layers)
      .map((layer) => [layer.unit, layer.canMerge]);
    expect(before).toContainEqual(["WU-002", true]);
    for (const phase of V3_PHASES) {
      const stopped: DeliveryV3Record = {
        ...record,
        phase,
        // The host stopped long ago and runs no agent.
        host: { ...record.host, run_seen_at: "2026-12-01T00:00:00Z", agents: [] },
      };
      const after = selectBoard(stopped, "2026-12-15T12:00:00Z")
        .stacks.flatMap((stack) => stack.layers)
        .map((layer) => [layer.unit, layer.canMerge]);
      expect(after, phase).toEqual(before);
    }
  });
});

describe("DCB-WU-029 the offer of the merge on the forge", () => {
  const NOW = "2026-12-15T10:00:00Z";
  function layer() {
    const found = fixture()
      .stacks.flatMap((stack) => stack.layers)
      .find((entry) => entry.unit === "WU-002");
    if (found === undefined) throw new Error("no WU-002");
    return {
      ...found,
      pr: { number: 412, url: "https://github.com/demo/roubo/pull/412" },
      wait: { reason: "operator_merge", since: "2026-12-15T09:48:00Z", on: [] },
    };
  }

  it("test_dcb_tc_126_offers_the_merge_of_a_layer_that_can_merge_with_the_age_of_its_wait", () => {
    expect(selectMergeOffer(layer(), NOW)).toEqual({
      unit: "WU-002",
      pr: 412,
      url: "https://github.com/demo/roubo/pull/412",
      wait: { since: "2026-12-15T09:48:00Z", age: "12 min" },
    });
    expect(selectMergeOffer(layer(), "2026-12-15T10:05:00Z")?.wait?.age).toBe("17 min");
  });

  it("test_dcb_tc_122_offers_no_merge_off_the_trunk_or_before_ready", () => {
    expect(selectMergeOffer({ ...layer(), base: "WU-001" }, NOW)).toBeNull();
    expect(selectMergeOffer({ ...layer(), state: "published" }, NOW)).toBeNull();
  });

  it("test_dcb_tc_126_offers_no_merge_once_the_record_shows_the_unit_as_merged", () => {
    expect(selectMergeOffer(layer(), NOW, new Set(["WU-002"]))).toBeNull();
    expect(selectMergeOffer({ ...layer(), state: "merged" }, NOW)).toBeNull();
  });

  it("test_dcb_tc_123_offers_the_merge_with_no_url_for_a_url_that_fails_the_check", () => {
    const offer = selectMergeOffer(
      { ...layer(), pr: { number: 412, url: "javascript:alert(1)" } },
      NOW,
    );
    expect(offer?.url).toBeNull();
    expect(offer?.pr).toBe(412);
    expect(selectMergeOffer({ ...layer(), pr: null }, NOW)).toMatchObject({ pr: null, url: null });
  });

  it("names the buttons of the strip for their unit, each name starting with its text", () => {
    expect(mergeUnitButtonText("WU-002")).toBe("Merge WU-002 on GitHub");
    expect(mergeUnitButtonLabel("WU-002")).toBe("Merge WU-002 on GitHub, opens in the browser");
    // The short button of a later layer shows its unit alone.
    expect(mergeShortButtonLabel("WU-004")).toBe("WU-004: merge on GitHub, opens in the browser");
    expect(mergeShortButtonLabel("WU-004").startsWith("WU-004")).toBe(true);
  });

  it("says that the operator can merge while no host or a changed ledger holds the layers above", () => {
    expect(mergeNowText("host")).toBe(
      "You can merge now. The kernel moves the layers above when a host runs again.",
    );
    expect(mergeNowText("ledger")).toBe(
      "You can merge now. The kernel moves the layers above when you accept the ledger.",
    );
  });

  it("names the button for its unit and keeps the note in full", () => {
    expect(mergeButtonLabel("WU-002")).toBe("Merge on GitHub: WU-002, opens in the browser");
    expect(MERGE_NOTE).toBe("Merge one layer at a time. The kernel moves each layer above.");
    expect(waitAgeText("2026-12-15T09:59:30Z", NOW)).toBe("30 s");
  });

  it("test_dcb_tc_125_gives_the_merge_state_the_draft_flag_the_short_head_and_each_context", () => {
    const facts = selectForgeFacts({
      pr: { number: 412, url: "https://github.com/demo/roubo/pull/412" },
      head: "a1b2c3d4e5",
      forge: {
        merge_state: "clean",
        draft: false,
        required: [
          { name: "test", source: "check_run", result: "passed" },
          { name: "lint", source: "check_run", result: "failed" },
          { name: "DCO", source: "status", result: "passed" },
        ],
      },
    });
    expect(facts).toEqual({
      pr: 412,
      mergeState: "clean",
      draft: "no",
      head: "a1b2c3d",
      required: [
        { name: "test", source: "check_run", result: "passed" },
        { name: "lint", source: "check_run", result: "failed" },
        { name: "DCO", source: "status", result: "passed" },
      ],
      passed: 2,
    });
    expect(selectForgeFacts({ pr: null, head: null, forge: null })).toEqual({
      pr: null,
      mergeState: null,
      draft: null,
      head: null,
      required: [],
      passed: 0,
    });
  });
});
