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

  it("dcb_wu_012_says_what_the_delivery_of_the_approval_screen_made", () => {
    const summary = selectSummary(screenRecord("approval"));
    expect(summary.phase).toBe("awaiting_approval");
    expect(summary.countText).toBe("6 units, 1 gate, 2 stacks");
    expect(summary.facts).toEqual([
      { key: "merged", label: "Merged", text: "6 of 6 units" },
      { key: "gate:WU-007", label: "Gate WU-007", text: "4 of 4 cases met" },
      { key: "decisions", label: "Decisions", text: "1 by you" },
      { key: "spec", label: "Spec changes", text: "none" },
    ]);
    expect(selectSummary(screenRecord("complete")).phase).toBe("complete");
  });

  it("counts the cases that the operator answered, and says who took each decision", () => {
    const base = screenRecord("approval");
    const [decision] = base.decisions;
    const [drift] = screenRecord("digest").drift;
    if (decision === undefined || drift === undefined) throw new Error("no decision or no drift");
    const gateCase = {
      ...decision,
      kind: "gate_case" as const,
      unit: "WU-007",
      options: ["Met", "Not met"],
    };
    const summary = selectSummary({
      ...base,
      units: base.units.map((unit, index) =>
        index === 0 ? { ...unit, status: "skipped" as const } : unit,
      ),
      gates: [{ unit: "WU-007", status: "failed", passed: 45, failed: 2, undecided: 1 }],
      decisions: [
        { ...gateCase, id: "D-2", answer: "Met", by: "operator", status: "answered" },
        { ...gateCase, id: "D-3", answer: "Not met", by: "operator", status: "answered" },
        // A case of another gate, and a case that the judge answered.
        {
          ...gateCase,
          id: "D-4",
          unit: "WU-099",
          answer: "Met",
          by: "operator",
          status: "answered",
        },
        { ...gateCase, id: "D-5", answer: "Met", by: "judge", status: "answered" },
        { ...decision, id: "D-6", by: "judge", status: "taken" },
        { ...decision, id: "D-7", by: "agent", status: "answered" },
        { ...decision, id: "D-8", by: null, answer: null, status: "raised" },
        { ...decision, id: "D-9", by: null, answer: null, status: "withdrawn" },
      ],
      drift: [drift, { ...drift, id: "drift-2" }],
    });
    expect(Object.fromEntries(summary.facts.map((fact) => [fact.key, fact.text]))).toEqual({
      merged: "5 of 6 units, 1 skipped or retired",
      "gate:WU-007": "45 of 48 cases met, 1 by your answer, 2 not met, 1 not decided",
      decisions: "3 by you, 2 by the judge, 1 for your review, 1 by the agent and reviewed, 1 open",
      spec: "2 changes",
    });
    // One change of the spec shows its own summary.
    expect(selectSummary({ ...base, drift: [drift] }).facts.at(-1)?.text).toBe(drift.summary);
    // A delivery with no decision says so.
    expect(selectSummary({ ...base, decisions: [] }).facts.at(-2)?.text).toBe("none");
  });

  it("counts a case one time when its gate asked about it again, with its last answer", () => {
    const base = screenRecord("approval");
    const [decision] = base.decisions;
    if (decision === undefined) throw new Error("no decision");
    const asked = (id: string, caseId: string, answer: string) => ({
      ...decision,
      id,
      kind: "gate_case" as const,
      unit: "WU-007",
      case: caseId,
      options: ["Met", "Not met"],
      answer,
      by: "operator" as const,
      status: "answered" as const,
    });
    const summary = selectSummary({
      ...base,
      decisions: [
        // The gate ran three times and asked about TC-001 each time.
        asked("D-1", "TC-001", "Met"),
        asked("D-2", "TC-001", "Met"),
        asked("D-3", "TC-001", "Met"),
        // The last answer of TC-002 is Not met.
        asked("D-4", "TC-002", "Met"),
        asked("D-5", "TC-002", "Not met"),
      ],
    });
    expect(summary.facts.find((fact) => fact.key === "gate:WU-007")?.text).toBe(
      "4 of 4 cases met, 1 by your answer",
    );
  });
});
