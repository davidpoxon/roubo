// The prompt at the open cap (DCB-WU-016): the ready layers to merge, from the
// lowest layer up, and the open layers against the cap in the header
// (DCB-TC-015, DCB-TC-016).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDeliveryV3Record, type DeliveryV3Layer, type DeliveryV3Record } from "../contract";
import { parseScreenFixture } from "../screen-fixture";
import { openLayersText, selectV3Header } from "../view";
import { MERGE_BUTTON_TEXT } from "./can-merge";
import { openCapPromptShows, openCapText, selectOpenCapPrompt } from "./open-cap";
import { selectStrip } from "./strip";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NOW = "2026-12-15T09:40:00Z";
const NO_SESSION = { id: null, state: "none", attention: null } as const;

/** The record of the `ready-cap` screen: 5 of 5 open, WU-002 and WU-004 ready. */
function readyCap(): DeliveryV3Record {
  const raw = JSON.parse(
    fs.readFileSync(path.join(HERE, "../fixtures/screens/ready-cap.json"), "utf8"),
  ) as unknown;
  const parsed = parseScreenFixture(raw);
  if (!parsed.ok) throw new Error(parsed.error);
  const parsedRecord = parseDeliveryV3Record(parsed.fixture.record);
  if (!parsedRecord.ok) throw new Error(parsedRecord.errors.join("; "));
  return parsedRecord.data;
}

function layer(
  unit: string,
  state: DeliveryV3Layer["state"],
  base: string | null = null,
): DeliveryV3Layer {
  return {
    unit,
    base,
    state,
    pr: {
      number: 400 + Number(unit.slice(3)),
      url: `https://github.com/demo/demo/pull/${400 + Number(unit.slice(3))}`,
    },
    head: null,
    checks: "passed",
    wait: null,
    forge: null,
    owed: null,
  };
}

/** A record with one stack of `layers` and the open state `open`. */
function recordOf(
  layers: DeliveryV3Layer[],
  open: DeliveryV3Record["open"],
  openCap = open.cap,
): DeliveryV3Record {
  const record = readyCap();
  return {
    ...record,
    settings: { ...record.settings, open_cap: openCap },
    stacks: [{ id: "s1", repo: "roubo", status: "open", layers }],
    open,
  };
}

/** The ready-cap record after the merge of WU-002 on the forge. */
function afterMergeOfWu002(): DeliveryV3Record {
  const record = readyCap();
  return {
    ...record,
    stacks: record.stacks.map((stack) => ({
      ...stack,
      layers: stack.layers.map((entry) =>
        entry.unit === "WU-002" ? { ...entry, state: "merged" as const, wait: null } : entry,
      ),
    })),
    units: record.units.map((unit) =>
      unit.id === "WU-002" ? { ...unit, status: "merged" as const } : unit,
    ),
    open: {
      count: 4,
      cap: 5,
      units: ["WU-003", "WU-004", "WU-005", "WU-006"],
      ready_units: ["WU-004"],
    },
  };
}

describe("DCB-TC-015 the prompt at the open cap of five", () => {
  it("test_dcb_tc_015_names_each_ready_layer_from_the_lowest_up_with_its_merge_button", () => {
    const record = readyCap();
    const prompt = selectOpenCapPrompt(record, NOW);
    expect(prompt).not.toBeNull();
    expect(prompt?.count).toBe(5);
    expect(prompt?.cap).toBe(5);
    expect(prompt?.text).toBe(openCapText(5, 5));
    expect(prompt?.text).toContain("5 of 5 layers are open");
    expect(prompt?.layers.map((entry) => entry.unit)).toEqual(["WU-002", "WU-004"]);
    expect(prompt?.layers.map((entry) => entry.title)).toEqual([
      "Show the header",
      "Show the strip",
    ]);
    expect(prompt?.layers.map((entry) => entry.merge?.url)).toEqual([
      "https://github.com/demo/demo/pull/412",
      "https://github.com/demo/demo/pull/417",
    ]);
    expect(prompt?.layers.every((entry) => entry.cannot === null)).toBe(true);
    // The age of the prompt is the oldest wait for a place under the cap.
    expect(prompt?.since).toBe("2026-12-15T09:38:00Z");
    // The prompt names each unit that the cap holds.
    expect(prompt?.held).toEqual(["WU-008"]);
    expect(prompt?.note).toBe("No new unit starts until a layer merges. The cap holds WU-008.");
    expect(MERGE_BUTTON_TEXT).toBe("Merge on GitHub");
  });

  it("test_dcb_tc_015_the_header_shows_5_of_5_open_and_2_ready", () => {
    expect(selectV3Header(readyCap()).openText).toBe("5 of 5 open · 2 ready");
  });

  it("test_dcb_tc_015_the_strip_shows_the_prompt_and_no_merge_item_for_a_layer_it_names", () => {
    const items = selectStrip(readyCap(), NO_SESSION, NOW);
    expect(items.map((item) => item.kind)).toEqual(["cap", "decision"]);
    expect(items[0]?.title).toBe("The open cap is reached: 5 of 5 layers are open");
    expect(items[0]?.lines).toEqual([
      "No new unit starts until a layer merges. The cap holds WU-008.",
      "Merge one layer at a time. The kernel moves each layer above.",
    ]);
    expect(items[0]?.cap?.layers.map((entry) => entry.unit)).toEqual(["WU-002", "WU-004"]);
  });

  it("test_dcb_tc_015_after_a_merge_on_the_forge_shows_no_prompt_and_4_of_5_open", () => {
    const record = afterMergeOfWu002();
    expect(selectOpenCapPrompt(record, NOW)).toBeNull();
    expect(selectV3Header(record).openText).toBe("4 of 5 open · 1 ready");
    const items = selectStrip(record, NO_SESSION, NOW);
    expect(items.map((item) => item.kind)).not.toContain("cap");
    // WU-004 can still merge, so the strip keeps its merge item.
    expect(items.filter((item) => item.kind === "merge").map((item) => item.units)).toEqual([
      ["WU-004"],
    ]);
  });
});

describe("DCB-TC-016 the open cap of the record, and a cap of 0", () => {
  it("test_dcb_tc_016_a_cap_of_2_with_two_open_layers_shows_the_prompt_and_2_of_2_open", () => {
    const record = recordOf([layer("WU-002", "ready"), layer("WU-003", "open", "WU-002")], {
      count: 2,
      cap: 2,
      units: ["WU-002", "WU-003"],
      ready_units: ["WU-002"],
      prompt: true,
    });
    const prompt = selectOpenCapPrompt(record, NOW);
    expect(prompt?.layers.map((entry) => entry.unit)).toEqual(["WU-002"]);
    expect(prompt?.text).toContain("2 of 2 layers are open");
    expect(selectV3Header(record).openText).toBe("2 of 2 open · 1 ready");
  });

  it("test_dcb_tc_016_a_cap_of_0_with_eight_open_layers_shows_no_prompt_and_no_cap", () => {
    const units = ["WU-002", "WU-003", "WU-004", "WU-005", "WU-006", "WU-007", "WU-008", "WU-009"];
    const layers = units.map((unit, index) =>
      layer(unit, index === 0 ? "ready" : "open", index === 0 ? null : (units[index - 1] ?? null)),
    );
    for (const prompt of [undefined, true]) {
      const record = recordOf(
        layers,
        {
          count: 8,
          cap: 0,
          units,
          ready_units: ["WU-002"],
          ...(prompt === undefined ? {} : { prompt }),
        },
        0,
      );
      expect(openCapPromptShows(record)).toBe(false);
      expect(selectOpenCapPrompt(record, NOW)).toBeNull();
      expect(selectStrip(record, NO_SESSION, NOW).map((item) => item.kind)).not.toContain("cap");
      expect(selectV3Header(record).openText).toBe("8 open · 1 ready");
      expect(openLayersText(record.open)).not.toContain(" of ");
    }
  });
});

describe("DCB-WU-016 when the prompt shows, and the order of its layers", () => {
  const AT_CAP = {
    count: 3,
    cap: 3,
    units: ["WU-002", "WU-003", "WU-004"],
    ready_units: ["WU-003", "WU-002"],
  };

  it("dcb_wu_016_orders_the_layers_from_the_lowest_up_and_names_what_must_merge_first", () => {
    const record = recordOf(
      [
        layer("WU-002", "ready"),
        layer("WU-003", "ready", "WU-002"),
        layer("WU-004", "open", "WU-003"),
      ],
      AT_CAP,
    );
    const prompt = selectOpenCapPrompt(record, NOW);
    expect(prompt?.layers.map((entry) => entry.unit)).toEqual(["WU-002", "WU-003"]);
    expect(prompt?.layers[0]?.merge?.unit).toBe("WU-002");
    // WU-003 stands on WU-002, so it has no button.
    expect(prompt?.layers[1]?.merge).toBeNull();
    expect(prompt?.layers[1]?.cannot).toBe("WU-002 must merge first");
  });

  it("dcb_wu_016_derives_the_prompt_from_the_count_and_the_cap_without_open_prompt", () => {
    const layers = [layer("WU-002", "ready"), layer("WU-003", "open", "WU-002")];
    const open = { count: 2, cap: 3, units: ["WU-002", "WU-003"], ready_units: ["WU-002"] };
    // Under the cap: no prompt.
    expect(selectOpenCapPrompt(recordOf(layers, open), NOW)).toBeNull();
    // At the cap and over it: the prompt.
    expect(selectOpenCapPrompt(recordOf(layers, { ...open, cap: 2 }), NOW)).not.toBeNull();
    expect(selectOpenCapPrompt(recordOf(layers, { ...open, cap: 1 }), NOW)).not.toBeNull();
    // At the cap with no ready layer: no prompt.
    expect(
      selectOpenCapPrompt(recordOf(layers, { ...open, cap: 2, ready_units: [] }), NOW),
    ).toBeNull();
  });

  it("dcb_wu_016_follows_open_prompt_when_the_record_holds_it", () => {
    const layers = [layer("WU-002", "ready"), layer("WU-003", "open", "WU-002")];
    const open = { count: 2, cap: 2, units: ["WU-002", "WU-003"], ready_units: ["WU-002"] };
    expect(selectOpenCapPrompt(recordOf(layers, { ...open, prompt: false }), NOW)).toBeNull();
    expect(
      selectOpenCapPrompt(recordOf(layers, { ...open, cap: 3, prompt: true }), NOW),
    ).not.toBeNull();
    // A prompt with no ready layer names none.
    expect(
      selectOpenCapPrompt(recordOf(layers, { ...open, ready_units: [], prompt: true }), NOW)
        ?.layers,
    ).toEqual([]);
  });

  it("dcb_wu_016_names_no_merged_layer_and_no_layer_twice", () => {
    const record = recordOf(
      [layer("WU-002", "merged"), layer("WU-003", "ready"), layer("WU-004", "open", "WU-003")],
      {
        count: 2,
        cap: 2,
        units: ["WU-003", "WU-004"],
        ready_units: ["WU-002", "WU-003", "WU-003"],
      },
    );
    expect(selectOpenCapPrompt(record, NOW)?.layers.map((entry) => entry.unit)).toEqual(["WU-003"]);
  });

  it("dcb_wu_016_the_reader_keeps_open_prompt_and_reads_a_record_without_it", () => {
    const record = readyCap();
    const withPrompt = parseDeliveryV3Record({ ...record, open: { ...record.open, prompt: true } });
    expect(withPrompt.ok && withPrompt.data.open.prompt).toBe(true);
    const without = parseDeliveryV3Record(record);
    expect(without.ok && without.data.open.prompt).toBeUndefined();
  });
});
