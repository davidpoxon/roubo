// The forge facts of a layer (DCB-WU-029, DCB-TC-125): the rows of the unit
// view and the summary of the board.
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ForgeFacts } from "@roubo/shared/delivery-v3/selectors/can-merge";
import { ForgeFactRows, ForgeSummary } from "./ForgeFacts";
import { unexpectedConsole } from "../../../../shared/test/console.js";

const FACTS: ForgeFacts = {
  pr: 412,
  mergeState: "clean",
  draft: "no",
  head: "a1b2c3d",
  // One name from two sources: a check run and a commit status.
  required: [
    { name: "DCO", source: "check_run", result: "passed" },
    { name: "DCO", source: "status", result: "failed" },
  ],
  passed: 1,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the forge facts", () => {
  it("dcb_tc_125_shows_the_facts_as_rows", () => {
    render(
      <dl>
        <ForgeFactRows facts={FACTS} />
      </dl>,
    );
    expect(screen.getByTestId("forge-pr")).toHaveTextContent("#412");
    expect(screen.getByTestId("forge-merge-state")).toHaveTextContent("clean");
    expect(screen.getByTestId("forge-draft")).toHaveTextContent("no");
    expect(screen.getByTestId("forge-head")).toHaveTextContent("a1b2c3d");
  });

  it("sums up on the board how many of the required checks passed", () => {
    render(<ForgeSummary facts={FACTS} />);
    expect(screen.getByText("1 of 2 required passed")).toBeVisible();
  });

  it("dcb_tc_125_shows_each_required_context_of_one_name_and_two_sources", () => {
    render(
      <>
        <dl>
          <ForgeFactRows facts={FACTS} />
        </dl>
        <ForgeSummary facts={FACTS} />
      </>,
    );
    const contexts = screen.getAllByTestId("forge-context");
    // Two in the rows and two in the summary.
    expect(contexts.map((context) => context.getAttribute("data-result"))).toEqual([
      "passed",
      "failed",
      "passed",
      "failed",
    ]);
    // A duplicate React key would show as a console error.
    expect(unexpectedConsole()).toEqual([]);
  });
});
