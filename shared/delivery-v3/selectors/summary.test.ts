// The summary of a delivery at its end (DCB-WU-012): the `approval` and the
// `complete` screens.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseDeliveryV3Record, type DeliveryV3Record } from "../contract";
import { selectSummary, showsSummary } from "./summary";

const here = path.dirname(fileURLToPath(import.meta.url));

function screenRecord(screen: string): DeliveryV3Record {
  const raw = JSON.parse(
    fs.readFileSync(path.join(here, "../fixtures/screens", `${screen}.json`), "utf8"),
  ) as { record: unknown };
  const read = parseDeliveryV3Record(raw.record);
  if (!read.ok) throw new Error(read.errors.join("; "));
  return read.data;
}

describe("the summary of a delivery", () => {
  it("test_dcb_tc_092_shows_in_awaiting_approval_and_complete_only", () => {
    expect(showsSummary({ phase: "awaiting_approval" })).toBe(true);
    expect(showsSummary({ phase: "complete" })).toBe(true);
    expect(showsSummary({ phase: "verifying" })).toBe(false);
    expect(showsSummary({ phase: "wound_down" })).toBe(false);
  });

  it("dcb_wu_012_counts_the_units_the_prs_the_gates_and_the_decisions_of_the_approval_fixture", () => {
    const record = screenRecord("approval");
    const summary = selectSummary(record, record.updated_at);
    expect(summary.phase).toBe("awaiting_approval");
    expect(summary.title).toBe("The delivery waits for your final approval");
    expect(Object.fromEntries(summary.facts.map((fact) => [fact.key, fact.text]))).toEqual({
      units: "6 of 6 units merged",
      prs: "4 pull requests merged",
      gates: "1 of 1 gate passed",
      decisions: "1 of 1 decision resolved",
      cost: "USD 18.60 of USD 20",
      time: expect.any(String),
    });
  });

  it("dcb_wu_012_says_that_a_complete_delivery_takes_no_more_controls", () => {
    const record = screenRecord("complete");
    const summary = selectSummary(record, record.updated_at);
    expect(summary.phase).toBe("complete");
    expect(summary.title).toBe("The delivery is complete");
    expect(summary.text).toContain("takes no more controls");
  });
});
