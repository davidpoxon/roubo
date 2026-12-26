// The ranges of contract 3.2.0 on the home screen of a running delivery, and
// the single values of an older record (DCP-WU-003).
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { renderWithProviders } from "../../test/renderWithProviders";
import { refusal, server } from "../../test/fake-server";
import { v3Tab, v3View } from "../../test/delivery-v3";
import { deliveryV3Record } from "../../../../shared/test/delivery";
import { screenView } from "../../../../shared/test/delivery-v3";

beforeEach(() => {
  server.answer("GET /projects/:projectId/benches/:benchId/delivery/v3/digest", {
    lastViewedSeq: null,
    seq: 0,
    complete: true,
    entries: [],
  });
  server.answer("POST /projects/:projectId/benches/:benchId/delivery/v3/digest/seen");
  server.answer(
    "GET /projects/:projectId/benches/:benchId/testbench/plan",
    refusal(404, { error: "Not found" }),
  );
});

const panel = () => screen.getByRole("region", { name: "Cost and time" });
const openTimeSplit = async () => {
  await userEvent.click(screen.getByRole("button", { name: "Cases, time and digest" }));
  return screen.findByRole("region", { name: "Time split" });
};
/** The value beside a term, such as `18 min` of `Other waits`. */
const valueOf = (part: HTMLElement, term: string) =>
  within(part).getByText(term).nextElementSibling;

describe("DCP-TC-024: the forecast, the active run time and the waits apart", () => {
  it("shows the forecast and the range of the confirmation below the cost and the active run time", () => {
    renderWithProviders(v3Tab(screenView("run-time")));
    const cost = within(screen.getByTestId("v3-cost"));
    expect(cost.getByText("Forecast, in total").nextElementSibling).toHaveTextContent(
      "USD 33 to 52",
    );
    expect(cost.getByText("At the confirmation").nextElementSibling).toHaveTextContent(
      "USD 31 to 68",
    );
    const run = within(screen.getByTestId("v3-active-run-time"));
    expect(run.getByTestId("v3-active-run-time-value")).toHaveTextContent("1 h 50 min");
    expect(run.getByText("Forecast, in total").nextElementSibling).toHaveTextContent(
      "2 h 45 min to 4 h 40 min",
    );
    expect(run.getByText("At the confirmation").nextElementSibling).toHaveTextContent(
      "2 h 10 min to 6 h",
    );
    expect(run.getByText("Earliest finish").nextElementSibling).toHaveTextContent("12:55 UTC");
  });

  it("shows the waits apart, with no meter of the run time and no word on how far it is behind", () => {
    renderWithProviders(v3Tab(screenView("run-time")));
    const waits = screen.getByRole("group", { name: "Not in the run time" });
    expect(valueOf(waits, "Wait for you")).toHaveTextContent("1 h 12 min");
    expect(valueOf(waits, "Other waits")).toHaveTextContent("18 min");
    expect(valueOf(waits, "Since the start")).toHaveTextContent("3 h 20 min");
    expect(panel()).not.toHaveTextContent(/behind|ahead|expected finish/i);
    expect(screen.queryByTestId("v3-run-time-meter")).toBeNull();
  });

  it("has one row for the active run time and one for the wait in the time split", async () => {
    renderWithProviders(v3Tab(screenView("run-time")));
    const split = await openTimeSplit();
    expect(valueOf(split, "Active run time")).toHaveTextContent(/^1 h 50 min55%$/);
    expect(valueOf(split, "Wait for you")).toHaveTextContent(/^1 h 12 min36%$/);
    expect(split).toHaveTextContent("3 h 20 min");
  });
});

describe("DCP-TC-026: a record of contract 3.1.0 with single values", () => {
  const older = (phase: "awaiting_confirmation" | "running" | "complete") =>
    v3View(deliveryV3Record({ contract: "3.1.0", phase }));

  it("shows one value for each estimate of the plan, with no source and no size", () => {
    renderWithProviders(v3Tab(older("awaiting_confirmation")));
    const estimates = screen.getByRole("region", { name: "Estimates" });
    expect(valueOf(estimates, "Cost")).toHaveTextContent(/^USD 15$/);
    expect(valueOf(estimates, "Run time")).toHaveTextContent(/^about 2 h$/);
    expect(estimates).not.toHaveTextContent("not known");
    expect(screen.getAllByTestId("plan-unit-kind")[0]).toHaveTextContent(/^code$/);
    expect(screen.queryByText("table")).toBeNull();
    expect(screen.queryByText("you")).toBeNull();
  });

  it("shows the single estimate on the home screen and the units in the time split, with no forecast", async () => {
    renderWithProviders(v3Tab(older("running")));
    expect(panel()).toHaveTextContent("1 h 30 min of 2 h run time");
    expect(panel()).not.toHaveTextContent(/forecast|at the confirmation|not known/i);
    expect(screen.queryByRole("group", { name: "Not in the run time" })).toBeNull();
    const split = await openTimeSplit();
    expect(within(split).getByText("Agents and review")).toBeInTheDocument();
    expect(within(split).queryByText("Active run time")).toBeNull();
  });

  it("shows the run time against the single estimate on the complete screen, with no forecast", () => {
    renderWithProviders(v3Tab(older("complete")));
    expect(panel()).toHaveTextContent("1 h 30 min of 2 h run time");
    expect(panel()).toHaveTextContent("30 min under");
    expect(screen.queryByRole("table", { name: "Actual values" })).toBeNull();
    expect(screen.queryByText(/forecast|not known/i)).toBeNull();
  });
});
