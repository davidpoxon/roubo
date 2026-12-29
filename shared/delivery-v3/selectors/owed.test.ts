// The obligation of a layer in words (DCB-WU-002, DCB-TC-120).
import { describe, expect, it } from "vitest";
import { owedByText, owedText } from "./owed";

describe("owedText", () => {
  it("test_dcb_tc_120_names_the_kind_the_owner_and_the_round_against_the_limit", () => {
    expect(owedText({ kind: "code", by: "coder", round: 2, limit: 3 }, 3)).toBe(
      "owes code · coder, round 2 of 3",
    );
    expect(owedText({ kind: "rework", by: "coder", round: 1, limit: 3 }, 3)).toBe(
      "owes rework · coder, round 1 of 3",
    );
    expect(owedText({ kind: "forge", by: "forge", round: 0, limit: 3 }, 3)).toBe("owes forge");
    expect(owedText({ kind: "merge", by: "operator", round: 0, limit: 3 }, 3)).toBe(
      "owes merge · you",
    );
    expect(owedText({ kind: "decide", by: "operator", round: 3, limit: 3 }, 3)).toBe(
      "owes decide · you, round 3 of 3",
    );
  });

  it("test_dcb_tc_120_takes_the_limit_from_the_setting_and_shows_nothing_for_no_obligation", () => {
    // The limit is settings.round_limit, not the limit the obligation carries.
    expect(owedText({ kind: "code", by: "coder", round: 2, limit: 3 }, 4)).toBe(
      "owes code · coder, round 2 of 4",
    );
    // The operator gave the unit more rounds than the setting.
    expect(owedText({ kind: "rework", by: "coder", round: 4, limit: 6 }, 3)).toBe(
      "owes rework · coder, round 4",
    );
    expect(owedText(null, 3)).toBeNull();
  });

  it("leaves out an owner of none, writes a key in words, and keeps a round with no owner", () => {
    expect(owedByText({ kind: "cap", by: "none" })).toBeNull();
    expect(owedText({ kind: "clean_state", by: "kernel", round: 0, limit: 3 }, 3)).toBe(
      "owes clean state · kernel",
    );
    expect(owedText({ kind: "dependency", by: "none", round: 2, limit: 3 }, 3)).toBe(
      "owes dependency · round 2 of 3",
    );
    // The brand retires "slot", so the kind `slot` never shows its key.
    expect(owedText({ kind: "slot", by: "kernel", round: 0, limit: 3 }, 3)).toBe(
      "owes a place to run · kernel",
    );
  });
});
