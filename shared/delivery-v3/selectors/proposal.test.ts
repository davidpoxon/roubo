// The plan that a change of the spec proposes during a run (DCB-WU-039): which
// adjustment is the open proposal, the hash that its texts give, and the phases
// that take its confirmation. DCB-TC-187 and DCB-TC-185 are in the tests of the
// dialog and of the route.
import { describe, expect, it } from "vitest";
import { planHash, v3Proposal, v3RecordOfProposals } from "../../test/delivery-v3.js";
import {
  PROPOSAL_RUNS_ON_TEXT,
  PROPOSAL_UNREAD_TEXT,
  proposalPhaseText,
  selectProposal,
} from "./proposal";

const A = planHash("a");
const B = planHash("b");
const C = planHash("c");

const hashOf = (title: string | null, reason: string | null = null) =>
  selectProposal(v3RecordOfProposals([v3Proposal({ title, reason })]))?.hash;

describe("the open proposal of a record", () => {
  it("dcb_wu_039_is_the_newest_plan_with_the_effect_proposed", () => {
    const record = v3RecordOfProposals([
      v3Proposal({ id: "ADJ-1" }),
      v3Proposal({ id: "ADJ-2" }),
      v3Proposal({ id: "ADJ-3", effect: "refused" }),
      v3Proposal({ id: "ADJ-4", kind: "bug" }),
    ]);
    expect(selectProposal(record)?.id).toBe("ADJ-2");
  });

  it.each(["refused", "withdrawn", "confirmed", "a_later_effect"])(
    "dcb_wu_039_is_none_for_a_plan_with_the_effect_%s",
    (effect) => {
      expect(selectProposal(v3RecordOfProposals([v3Proposal({ effect })]))).toBeNull();
    },
  );

  it("dcb_wu_039_shows_a_character_that_a_reader_cannot_see_as_its_escape", () => {
    const record = v3RecordOfProposals([v3Proposal({ title: "One\u202etwo\nthree" })]);
    expect(selectProposal(record)?.title).toBe("One\\u202etwo\nthree");
  });
});

describe("the hash of a proposal", () => {
  const CHANGED = `the hash is now ${C}, because the confirmed plan changed`;

  it("dcb_wu_039_comes_from_the_reason_in_the_form_of_the_kernel_and_from_the_title_otherwise", () => {
    expect(hashOf(`Two units. Its hash is ${B}.`)).toBe(B);
    expect(hashOf(`Its hash is ${B}.`, CHANGED)).toBe(C);
    expect(hashOf(null, CHANGED)).toBe(C);
    // A reason of another form can name another plan, such as the confirmed one.
    expect(hashOf(`Its hash is ${B}.`, `the confirmed plan is ${A}`)).toBe(B);
  });

  it.each([
    ["no text", null],
    ["63 digits", `Its hash is ${B.slice(0, -1)}.`],
    ["65 digits", `Its hash is ${B}b.`],
    ["a digit that is not hex", `Its hash is ${B.slice(0, -1)}g.`],
    ["no name of the algorithm", `Its hash is ${B.slice("sha256:".length)}.`],
    ["a hash in another text", `It replaces the plan ${A}.`],
  ])("dcb_wu_039_is_none_for_a_title_with_%s", (_name, title) => {
    expect(hashOf(title)).toBeNull();
  });
});

describe("what a proposal takes in each phase", () => {
  it("dcb_wu_039_takes_a_confirmation_in_running_and_paused_only", () => {
    const permitted = (["running", "paused", "winding_down", "wound_down", "verifying"] as const)
      .map((phase) => [phase, selectProposal(v3RecordOfProposals(undefined, { phase }))] as const)
      .map(([phase, proposal]) => [phase, proposal?.canConfirm]);
    expect(permitted).toEqual([
      ["running", true],
      ["paused", true],
      ["winding_down", false],
      ["wound_down", false],
      ["verifying", false],
    ]);
  });

  it("dcb_wu_039_names_what_the_operator_can_do", () => {
    const notes = (title: string, phase: "running" | "winding_down") =>
      selectProposal(v3RecordOfProposals([v3Proposal({ title })], { phase }))?.notes;
    expect(notes(`Its hash is ${B}.`, "running")).toEqual([PROPOSAL_RUNS_ON_TEXT]);
    expect(notes("No hash.", "running")).toEqual([PROPOSAL_RUNS_ON_TEXT, PROPOSAL_UNREAD_TEXT]);
    expect(notes("No hash.", "winding_down")).toEqual([proposalPhaseText("winding_down")]);
    expect(proposalPhaseText("winding_down")).toBe(
      "The phase winding down takes no confirmation of a new plan. It is open in the phases running and paused.",
    );
  });
});
