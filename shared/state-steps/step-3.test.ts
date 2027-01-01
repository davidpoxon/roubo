import { describe, expect, it } from "vitest";
import { step3 } from "./step-3.js";

const stored = (control: Record<string, unknown>) => ({ delivery_id: "20270101-a1b2", control });
const LEAVE = stored({
  contract: "3.4.0",
  control_seq: 3,
  kind: "finding.leave",
  data: { adjustment: "ADJ-001" },
});

function down(bench: unknown): unknown {
  const files = step3.down(new Map([["state.json", { benches: [bench], schemaVersion: 1 }]]));
  return files.get("state.json");
}

describe("the down of step 3 on the controls of a bench", () => {
  it("removes each control that leaves a finding, and keeps the last number of the delivery", () => {
    const older = stored({ contract: "3.3.0", control_seq: 1, kind: "pause" });
    const seqs = { "20270101-a1b2": 3 };
    expect(
      down({
        id: 1,
        deliveryV3Controls: {
          seqs,
          controls: [stored({ contract: "3.4.0", control_seq: 2, kind: "resume" }), LEAVE],
          handled: [older, LEAVE],
        },
      }),
    ).toEqual({
      benches: [
        {
          id: 1,
          deliveryV3Controls: {
            seqs,
            controls: [stored({ contract: "3.3.0", control_seq: 2, kind: "resume" })],
            handled: [older],
          },
        },
      ],
      schemaVersion: 1,
    });
  });

  it.each([
    ["a bench with no delivery", { id: 1 }],
    ["a store with no history", { id: 1, deliveryV3Controls: { seqs: {}, controls: [] } }],
    ["content that is no control", { id: 1, deliveryV3Controls: { controls: [null, "x"] } }],
  ])("changes nothing in %s", (_, bench) => {
    expect(down(bench)).toEqual({ benches: [bench], schemaVersion: 1 });
  });
});
