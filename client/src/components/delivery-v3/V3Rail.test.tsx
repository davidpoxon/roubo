// The rail of the v3 Delivery tab and the `digest` screen (DCB-WU-003): the
// cost against the soft budget and the run time against the estimate in the
// rail, and the screen of the cases, the time split and the digest (DCB-TC-017,
// DCB-TC-018, DCB-TC-019, DCB-TC-024, DCB-TC-118, DCB-TC-119).
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import type { V3Digest } from "@roubo/shared/delivery-v3/digest";
import type { CaseStatus } from "@roubo/shared/testbench-contracts";
import { renderWithProviders } from "../../test/renderWithProviders";
import { caseResult, makeCase } from "../../../../shared/test/testbench";
import { testbenchPlan } from "../../test/testbench-plan";
import V3DeliveryTab from "./V3DeliveryTab";
import V3Rail from "./V3Rail";
import { shownRegions } from "../../test/regions";
import { deliveryV3Record } from "../../../../shared/test/delivery";
import { v3View } from "../../test/delivery-v3";
import { at } from "../../../../shared/test/items";
import { screenFixture, screenView } from "../../../../shared/test/delivery-v3";
import { refusal, server } from "../../test/fake-server";
import { nextFrame } from "../../test/frames";

const FETCH_DELIVERY_V3_DIGEST = "GET /projects/:projectId/benches/:benchId/delivery/v3/digest";
const MARK_DELIVERY_V3_DIGEST_SEEN =
  "POST /projects/:projectId/benches/:benchId/delivery/v3/digest/seen";
const FETCH_TESTBENCH_PLAN = "GET /projects/:projectId/benches/:benchId/testbench/plan";

// The running record with a cost of USD 21.40 of USD 60, the run of DCB-TC-118
// and these phase times on its first units.
function record(patch: Partial<DeliveryV3Record> = {}): DeliveryV3Record {
  const base = deliveryV3Record();
  const times = [
    { agent: 30, checks: 10, operator_merge: 5, kernel: 2, other_wait: 3 },
    { agent: 25, checks: 8, operator_merge: 0, kernel: 1, other_wait: 0 },
  ];
  return {
    ...base,
    updated_at: "2026-12-15T12:20:00Z",
    cost: { ...base.cost, spent_usd: 21.4, soft_budget_usd: 60 },
    plan: { ...base.plan, est_run_minutes: 570 },
    timings: {
      ...base.timings,
      run_started_at: "2026-12-15T08:40:00Z",
      run_ended_at: null,
      est_remaining_run_minutes: 370,
    },
    units: base.units.map((unit, index) => ({
      ...unit,
      phase_times: times[index] ?? unit.phase_times,
    })),
    ...patch,
  };
}

function rail(rec: DeliveryV3Record, now = "2026-12-15T12:20:00Z") {
  return render(<V3Rail record={rec} now={now} />);
}

// `more` gives the result of cases that have none by default.
function servePlan(more: Record<string, CaseStatus> = {}): void {
  server.answer(
    FETCH_TESTBENCH_PLAN,
    testbenchPlan(
      [
        makeCase("DCB-TC-017", { title: "Show the digest, the cases and the time split" }),
        makeCase("DCB-TC-018", { title: "Show the cost with no soft budget" }),
        makeCase("DCB-TC-019", { title: "Leave out the old views" }),
        {
          ...makeCase("DCB-TC-900", { title: "A retired case" }),
          lifecycle: { state: "retired", reason: "gone" },
        },
      ],
      {
        results: {
          caseResults: {
            "DCB-TC-017": caseResult("passed"),
            "DCB-TC-018": {
              ...caseResult("passed"),
              statusOverride: {
                status: "failed",
                author: { name: "Ada", email: "ada@example.test" },
                timestamp: "2026-12-15T10:00:00Z",
              },
            },
            ...Object.fromEntries(
              Object.entries(more).map(([id, status]) => [id, caseResult(status)]),
            ),
          },
          updatedAt: "2026-12-15T10:00:00Z",
        },
      },
    ),
  );
}

const DIGEST: V3Digest = {
  lastViewedSeq: 40,
  seq: 44,
  complete: true,
  entries: [
    {
      kind: "delivery",
      id: "demo-delivery-3",
      label: "The delivery",
      status: "running",
      events: ["phase.changed"],
      lastSeq: 41,
      lastAt: "2026-12-15T09:30:00Z",
    },
    {
      kind: "unit",
      id: "WU-002",
      label: "Show the header",
      status: "done",
      events: ["unit.status", "layer.state"],
      lastSeq: 43,
      lastAt: "2026-12-15T09:35:00Z",
    },
    {
      kind: "decision",
      id: "D-1",
      label: "Where does the bench show the reason?",
      status: "raised",
      events: ["decision.raised"],
      lastSeq: 44,
      lastAt: "2026-12-15T09:38:00Z",
    },
  ],
};

beforeEach(() => {
  server.answer(MARK_DELIVERY_V3_DIGEST_SEEN);
  server.answer("GET /projects/:projectId/benches/:benchId/delivery/v3/timeline", { events: [] });
  server.answer(FETCH_DELIVERY_V3_DIGEST, DIGEST);
  servePlan();
});

describe("DCB-TC-017: the cost and the timings of the rail", () => {
  it("test_dcb_tc_017_the_rail_shows_usd_21_40_of_the_soft_budget_of_usd_60 (the demonstration)", () => {
    rail(record());
    expect(screen.getByTestId("v3-cost-spent")).toHaveTextContent(/^USD 21\.40$/);
    expect(screen.getByTestId("v3-cost")).toHaveTextContent("USD 21.40 of USD 60 soft budget");
    expect(screen.getByTestId("v3-cost-meter")).toBeInTheDocument();
    expect(screen.queryByTestId("v3-cost-over")).toBeNull();
  });

  it("test_dcb_tc_017_the_rail_shows_the_timings_and_leaves_the_time_split_to_the_digest_screen", () => {
    rail(record());
    expect(screen.getByTestId("v3-idle-share")).toHaveTextContent("Idle share20%");
    expect(screen.getByTestId("v3-median-merged")).toHaveTextContent("Median to merged34 min");
    expect(screen.queryByTestId("v3-time-split")).toBeNull();
  });

  it("shows no row for a timing that the record does not hold", () => {
    const base = record();
    rail(
      record({ timings: { ...base.timings, idle_share: null, median_minutes_to_merged: null } }),
    );
    expect(screen.queryByTestId("v3-idle-share")).toBeNull();
    expect(screen.queryByTestId("v3-median-merged")).toBeNull();
  });
});

describe("DCB-TC-018: the cost with no soft budget and with a passed one", () => {
  it("test_dcb_tc_018_with_no_soft_budget_the_rail_shows_the_cost_and_no_budget", () => {
    const base = record();
    rail(record({ cost: { ...base.cost, soft_budget_usd: 0 } }));
    expect(screen.getByTestId("v3-cost-spent")).toHaveTextContent(/^USD 21\.40$/);
    expect(screen.getByTestId("v3-cost-budget")).toHaveTextContent(/^no soft budget$/);
    expect(screen.queryByTestId("v3-cost-meter")).toBeNull();
  });

  it("test_dcb_tc_018_above_the_budget_the_rail_says_so_with_text_and_the_view_shows_no_stop", () => {
    // The host beats at the time of the view, so the header shows the phase.
    const fixture = record();
    const base = record({ host: { ...fixture.host, run_seen_at: "2026-12-15T12:20:00Z" } });
    const buttonNames = () =>
      screen.queryAllByRole("button").map((button) => button.textContent ?? "");
    // The buttons of a delivery within its budget.
    const budgeted = renderWithProviders(
      <V3DeliveryTab view={v3View(base)} projectId="demo" benchId={4} />,
    );
    const withinBudget = buttonNames();
    budgeted.unmount();
    const over = record({ host: base.host, cost: { ...base.cost, spent_usd: 64.6 } });
    renderWithProviders(<V3DeliveryTab view={v3View(over)} projectId="demo" benchId={4} />);
    expect(screen.getByTestId("v3-cost-over")).toHaveTextContent("USD 4.60 above the soft budget");
    // A soft budget stops nothing: above it, the tab offers no stop, pause or
    // wind-down that it does not offer within it.
    expect(buttonNames()).toEqual(withinBudget);
    expect(screen.queryByRole("button", { name: /stop/i })).toBeNull();
    expect(screen.getByTestId("v3-header-phase")).toHaveTextContent("running");
  });
});

describe("DCB-TC-118: the run time against the estimate while the delivery runs", () => {
  it("test_dcb_tc_118_shows_3_h_40_min_of_9_h_30_min_the_finish_at_18_30_and_20_min_behind", () => {
    rail(record());
    expect(screen.getByTestId("v3-run-time-value")).toHaveTextContent(/^3 h 40 min$/);
    expect(screen.getByTestId("v3-run-time")).toHaveTextContent(
      "3 h 40 min of 9 h 30 min run time",
    );
    // The meter shows the share of the estimate that has run: 220 of 570 min.
    const meter = screen.getByTestId("v3-run-time-meter").firstElementChild as HTMLElement;
    expect(Number.parseFloat(meter.style.width)).toBeCloseTo((220 / 570) * 100);
    expect(screen.getByTestId("v3-run-time-finish")).toHaveTextContent("18:30 UTC");
    expect(screen.getByTestId("v3-run-time-estimate")).toHaveTextContent(/^20 min behind$/);
    expect(screen.getByTestId("v3-run-time")).toHaveTextContent(
      "Expected finish18:30 UTC, 20 min behind",
    );
  });

  it("test_dcb_tc_118_a_paused_delivery_at_12_30_shows_3_h_50_min", () => {
    rail(record({ phase: "paused" }), "2026-12-15T12:30:00Z");
    expect(screen.getByTestId("v3-run-time")).toHaveTextContent(
      "3 h 50 min of 9 h 30 min run time",
    );
  });

  it("test_dcb_tc_118_with_290_min_left_shows_the_finish_at_17_20_and_the_run_ahead", () => {
    const base = record();
    rail(
      record({ timings: { ...base.timings, est_remaining_run_minutes: 290 } }),
      "2026-12-15T12:30:00Z",
    );
    expect(screen.getByTestId("v3-run-time-finish")).toHaveTextContent("17:20 UTC");
    expect(screen.getByTestId("v3-run-time-estimate")).toHaveTextContent(/^50 min ahead$/);
  });

  it("test_dcb_tc_118_reads_the_run_time_from_the_time_of_the_server_in_the_view", () => {
    renderWithProviders(
      <V3DeliveryTab
        view={v3View(record(), { now: "2026-12-15T12:30:00Z" })}
        projectId="demo"
        benchId={4}
      />,
    );
    expect(screen.getByTestId("v3-run-time-value")).toHaveTextContent("3 h 50 min");
  });
});

describe("DCB-TC-119: the run time with no estimate and after the end", () => {
  it("test_dcb_tc_119_with_no_estimate_shows_the_run_time_says_so_and_no_finish", () => {
    const base = record();
    rail(
      record({
        plan: { ...base.plan, est_run_minutes: null },
        timings: { ...base.timings, est_remaining_run_minutes: null },
      }),
    );
    expect(screen.getByTestId("v3-run-time-value")).toHaveTextContent(/^3 h 40 min$/);
    expect(screen.getByTestId("v3-run-time-of")).toHaveTextContent(/^run time$/);
    expect(screen.queryByTestId("v3-run-time-meter")).toBeNull();
    expect(screen.getByTestId("v3-run-time-estimate")).toHaveTextContent(
      "The plan has no run-time estimate.",
    );
    expect(screen.queryByTestId("v3-run-time-finish")).toBeNull();
  });

  it("with no estimate and a remaining time, shows the finish and says that the plan has no estimate", () => {
    const base = record();
    rail(
      record({
        plan: { ...base.plan, est_run_minutes: null },
        timings: { ...base.timings, est_remaining_run_minutes: 370 },
      }),
    );
    expect(screen.getByTestId("v3-run-time-finish")).toHaveTextContent("18:30 UTC");
    expect(screen.getByTestId("v3-run-time-estimate")).toHaveTextContent(
      "The plan has no run-time estimate.",
    );
  });

  it("test_dcb_tc_119_after_completion_shows_10_h_of_9_h_30_min_30_min_over_and_stays", () => {
    const base = record();
    const complete = record({
      phase: "complete",
      timings: { ...base.timings, run_ended_at: "2026-12-15T18:40:00Z" },
    });
    const { rerender } = rail(complete, "2026-12-15T19:00:00Z");
    expect(screen.getByTestId("v3-run-time")).toHaveTextContent("10 h of 9 h 30 min run time");
    // The row "Finished" has the time of the end, and says with text that
    // the run was 30 min over.
    expect(screen.getByTestId("v3-run-time-finished")).toHaveTextContent(/^18:40 UTC$/);
    expect(screen.getByTestId("v3-run-time-estimate")).toHaveTextContent(/^30 min over$/);
    expect(screen.getByText("Finished")).toBeInTheDocument();
    expect(screen.queryByTestId("v3-run-time-finish")).toBeNull();
    rerender(<V3Rail record={complete} now="2026-12-16T09:00:00Z" />);
    expect(screen.getByTestId("v3-run-time")).toHaveTextContent("10 h of 9 h 30 min run time");
    expect(screen.getByTestId("v3-run-time-finished")).toHaveTextContent(/^18:40 UTC$/);
  });

  it("says that a complete run with no time of its end was over the estimate", () => {
    // The record holds no end time, so the run ends at the time of the record.
    const base = record();
    const complete = record({
      phase: "complete",
      updated_at: "2026-12-15T18:40:00Z",
      timings: { ...base.timings, run_ended_at: null },
    });
    rail(complete, "2026-12-15T19:00:00Z");
    expect(screen.queryByTestId("v3-run-time-finished")).toBeNull();
    expect(screen.getByTestId("v3-run-time-estimate")).toHaveTextContent(
      "30 min over the estimate.",
    );
  });

  it("keeps the talk beside the summary while the delivery waits for the final approval", () => {
    renderWithProviders(
      <V3Rail
        record={record({ phase: "awaiting_approval" })}
        now="2026-12-15T19:00:00Z"
        bench={{ controls: [], projectId: "demo", benchId: 4 }}
        atEnd
      />,
    );
    // The phase takes a message, so the operator can ask before the approval.
    expect(screen.getByTestId("v3-talk")).toBeInTheDocument();
    expect(screen.getByTestId("v3-cost-time")).toBeInTheDocument();
    expect(screen.queryByTestId("v3-rail-decisions")).toBeNull();
  });

  it("shows the cost and the time only beside the summary of a complete delivery", () => {
    renderWithProviders(
      <V3Rail
        record={record({ phase: "complete" })}
        now="2026-12-15T19:00:00Z"
        bench={{ controls: [], projectId: "demo", benchId: 4 }}
        atEnd
      />,
    );
    const region = document.querySelector('[data-region="rail"]');
    expect(region).not.toBeNull();
    expect(within(region as HTMLElement).getAllByRole("heading", { level: 3 })).toHaveLength(1);
    expect(screen.getByTestId("v3-cost-time")).toBeInTheDocument();
    expect(screen.queryByTestId("v3-rail-decisions")).toBeNull();
    expect(screen.queryByTestId("v3-talk")).toBeNull();
  });

  it("test_dcb_tc_119_after_a_wind_down_shows_the_run_time_only", () => {
    const base = record();
    rail(
      record({
        phase: "wound_down",
        timings: { ...base.timings, run_ended_at: "2026-12-15T18:40:00Z" },
      }),
    );
    expect(screen.getByTestId("v3-run-time-value")).toHaveTextContent(/^10 h$/);
    expect(screen.getByTestId("v3-run-time-of")).toHaveTextContent(/^run time$/);
    expect(screen.queryByTestId("v3-run-time-estimate")).toBeNull();
    expect(screen.queryByTestId("v3-run-time-finished")).toBeNull();
    expect(screen.queryByText("Finished")).toBeNull();
  });
});

describe("the open decision of a delivery that takes no answer", () => {
  it("offers the card of the decision, and no option, once the delivery is wound down", async () => {
    const options = deliveryV3Record().decisions[0]?.options ?? [];
    expect(options.length).toBeGreaterThan(0);
    const { rerender } = renderWithProviders(
      <V3DeliveryTab view={v3View(record())} projectId="demo" benchId={4} countOn={false} />,
    );
    const rail = () => within(screen.getByRole("list", { name: "Open decisions" }));
    expect(
      rail()
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(options);

    rerender(
      <V3DeliveryTab
        view={v3View(record({ phase: "wound_down" }))}
        projectId="demo"
        benchId={4}
        countOn={false}
      />,
    );
    expect(
      rail()
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Answer"]);
    await userEvent.click(rail().getByRole("button", { name: "Answer decision D-1" }));
    expect(screen.getByRole("region", { name: "Decisions and gate cases" })).toBeVisible();
  });
});

describe("DCB-TC-017: the digest screen of the new core", () => {
  async function openDigest(rec = record()) {
    const result = renderWithProviders(
      <V3DeliveryTab view={v3View(rec)} projectId="demo" benchId={4} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Cases, time and digest" }));
    return result;
  }

  it("test_dcb_tc_017_the_digest_lists_what_changed_since_the_last_visit", async () => {
    await openDigest();
    const digest = await screen.findByTestId("v3-digest-entry-unit-WU-002");
    // One line for each thing that changed, as a sentence.
    expect(digest).toHaveTextContent(/^WU-002 is done$/);
    expect(screen.getByTestId("v3-digest-entry-delivery-demo-delivery-3")).toHaveTextContent(
      /^The delivery is running$/,
    );
    expect(screen.getByTestId("v3-digest-entry-decision-D-1")).toHaveTextContent(
      /^The agent raised decision D-1 on WU-005$/,
    );
    expect(screen.getByRole("heading", { name: "Since you left" })).toBeInTheDocument();
    expect(screen.getByTestId("v3-digest-events")).toHaveTextContent(/^4 events$/);
    expect(server.requests(FETCH_DELIVERY_V3_DIGEST)).toEqual([
      { path: "/projects/demo/benches/4/delivery/v3/digest" },
    ]);
    // A digest that lists changes marks nothing until the operator marks it seen.
    expect(server.requests(MARK_DELIVERY_V3_DIGEST_SEEN)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Mark seen" }));
    await waitFor(() =>
      expect(server.requests(MARK_DELIVERY_V3_DIGEST_SEEN)).toEqual([
        { path: "/projects/demo/benches/4/delivery/v3/digest/seen", body: { seq: 44 } },
      ]),
    );
  });

  it("test_dcb_tc_017_an_empty_digest_marks_the_delivery_seen_at_once", async () => {
    // The last view is at 40, and the events above it name nothing the
    // digest lists.
    server.answer(FETCH_DELIVERY_V3_DIGEST, {
      lastViewedSeq: 40,
      seq: 42,
      complete: true,
      entries: [],
    });
    await openDigest();
    expect(await screen.findByTestId("v3-digest-empty")).toHaveTextContent(
      "Nothing changed since you left.",
    );
    await waitFor(() =>
      expect(server.requests(MARK_DELIVERY_V3_DIGEST_SEEN)).toEqual([
        { path: "/projects/demo/benches/4/delivery/v3/digest/seen", body: { seq: 42 } },
      ]),
    );
  });

  it("test_dcb_tc_017_a_digest_whose_log_lost_events_says_so_and_marks_nothing_on_its_own", async () => {
    server.answer(FETCH_DELIVERY_V3_DIGEST, {
      lastViewedSeq: 30,
      seq: 42,
      complete: false,
      entries: [],
    });
    const { unmount } = await openDigest();
    expect(await screen.findByTestId("v3-digest-incomplete")).toHaveTextContent(
      "Some events since you left are no longer in the event log",
    );
    expect(screen.queryByTestId("v3-digest-empty")).toBeNull();
    expect(screen.getByRole("button", { name: "Mark seen" })).toBeInTheDocument();
    unmount();
    expect(server.requests(MARK_DELIVERY_V3_DIGEST_SEEN)).toEqual([]);
  });

  it("gives the focus to the title of the digest once Mark seen leaves the screen", async () => {
    await openDigest();
    await screen.findByTestId("v3-digest-entry-unit-WU-002");
    server.answer(FETCH_DELIVERY_V3_DIGEST, {
      lastViewedSeq: 44,
      seq: 44,
      complete: true,
      entries: [],
    });
    act(() => screen.getByRole("button", { name: "Mark seen" }).focus());
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Mark seen" })).toBeNull());
    await nextFrame();
    expect(screen.getByRole("heading", { name: "Since you left" })).toHaveFocus();
  });

  it("marks nothing as the screen closes while a digest of changes is on screen", async () => {
    const { unmount } = await openDigest();
    await screen.findByTestId("v3-digest-entry-unit-WU-002");
    act(() => {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    unmount();
    expect(server.requests(MARK_DELIVERY_V3_DIGEST_SEEN)).toEqual([]);
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  });

  it("marks no event seen that arrived while the digest screen was open", async () => {
    server.answer(FETCH_DELIVERY_V3_DIGEST, {
      lastViewedSeq: 40,
      seq: 42,
      complete: true,
      entries: [],
    });
    const tab = (seq: number) => (
      <V3DeliveryTab
        view={v3View(record({ seq }))}
        projectId="demo"
        benchId={4}
        initialView={{ name: "digest" }}
      />
    );
    const { rerender, unmount } = renderWithProviders(tab(42));
    await waitFor(() =>
      expect(server.requests(MARK_DELIVERY_V3_DIGEST_SEEN)).toEqual([
        { path: "/projects/demo/benches/4/delivery/v3/digest/seen", body: { seq: 42 } },
      ]),
    );
    // The record moves on to seq 47 while the digest screen hides the board:
    // the operator did not see those changes, so neither a hidden page nor
    // the close of the screen marks them seen.
    rerender(tab(47));
    act(() => {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    unmount();
    expect(server.requests(MARK_DELIVERY_V3_DIGEST_SEEN)).toHaveLength(1);
  });

  it("marks a digest of changes seen at its own seq, not at a later seq of the record", async () => {
    const tab = (seq: number) => (
      <V3DeliveryTab
        view={v3View(record({ seq }))}
        projectId="demo"
        benchId={4}
        initialView={{ name: "digest" }}
      />
    );
    const { rerender } = renderWithProviders(tab(44));
    await screen.findByTestId("v3-digest-entry-unit-WU-002");
    rerender(tab(49));
    await userEvent.click(screen.getByRole("button", { name: "Mark seen" }));
    await waitFor(() =>
      expect(server.requests(MARK_DELIVERY_V3_DIGEST_SEEN)).toEqual([
        { path: "/projects/demo/benches/4/delivery/v3/digest/seen", body: { seq: 44 } },
      ]),
    );
    expect(server.requests(MARK_DELIVERY_V3_DIGEST_SEEN)).toHaveLength(1);
  });

  it("reads the digest again on the return from another tab of the bench", async () => {
    const tab = (isShown: boolean) => (
      <V3DeliveryTab
        view={v3View(record())}
        projectId="demo"
        benchId={4}
        initialView={{ name: "digest" }}
        isShown={isShown}
      />
    );
    const { rerender } = renderWithProviders(tab(true));
    await screen.findByTestId("v3-digest-entry-unit-WU-002");
    rerender(tab(false));
    rerender(tab(true));
    await waitFor(() => expect(server.requests(FETCH_DELIVERY_V3_DIGEST)).toHaveLength(2));
    expect(await screen.findByTestId("v3-digest-entry-unit-WU-002")).toBeInTheDocument();
  });

  it("marks nothing from the digest of an earlier visit as the screen opens again", async () => {
    server.answer(FETCH_DELIVERY_V3_DIGEST, {
      lastViewedSeq: 40,
      seq: 42,
      complete: true,
      entries: [],
    });
    const tab = (seq: number) => (
      <V3DeliveryTab view={v3View(record({ seq }))} projectId="demo" benchId={4} />
    );
    const { rerender } = renderWithProviders(tab(42));
    await userEvent.click(screen.getByRole("button", { name: "Cases, time and digest" }));
    await waitFor(() =>
      expect(server.requests(MARK_DELIVERY_V3_DIGEST_SEEN)).toEqual([
        { path: "/projects/demo/benches/4/delivery/v3/digest/seen", body: { seq: 42 } },
      ]),
    );
    await userEvent.click(screen.getByRole("button", { name: "Back to the board" }));
    // Events arrive while the board is on screen, and the screen opens again.
    // Until the new digest is read, the empty one of the earlier visit marks
    // nothing: the new one lists those events.
    rerender(tab(47));
    const read = server.hold(FETCH_DELIVERY_V3_DIGEST);
    await userEvent.click(screen.getByRole("button", { name: "Cases, time and digest" }));
    await waitFor(() => expect(server.requests(FETCH_DELIVERY_V3_DIGEST)).toHaveLength(2));
    expect(server.requests(MARK_DELIVERY_V3_DIGEST_SEEN)).toHaveLength(1);
    await act(async () => read.release({ ...DIGEST, lastViewedSeq: 42, seq: 47 }));
    expect(await screen.findByTestId("v3-digest-entry-unit-WU-002")).toBeInTheDocument();
    expect(server.requests(MARK_DELIVERY_V3_DIGEST_SEEN)).toHaveLength(1);
  });

  it("test_dcb_tc_017_the_cases_view_shows_each_case_of_the_plan_with_its_result", async () => {
    await openDigest();
    const passed = await screen.findByTestId("v3-case-DCB-TC-017");
    expect(passed).toHaveAttribute("data-status", "passed");
    expect(passed).toHaveTextContent("passed");
    // An override of the result wins over the derived status.
    expect(screen.getByTestId("v3-case-DCB-TC-018")).toHaveAttribute("data-status", "failed");
    expect(screen.getByTestId("v3-case-DCB-TC-019")).toHaveTextContent("not run");
    // A retired case is left out.
    expect(screen.queryByTestId("v3-case-DCB-TC-900")).toBeNull();
    expect(screen.getByTestId("v3-cases-counts")).toHaveTextContent(/^1 of 3 passed · 1 failed$/);
    expect(server.requests(FETCH_TESTBENCH_PLAN)).toEqual([
      { path: "/projects/demo/benches/4/testbench/plan" },
    ]);
  });

  it("counts a case in progress apart from the cases that passed", async () => {
    servePlan({ "DCB-TC-019": "in_progress" });
    await openDigest();
    expect(await screen.findByTestId("v3-cases-counts")).toHaveTextContent(
      /^1 of 3 passed · 1 failed · 1 in progress$/,
    );
  });

  it("names a change of the spec in the digest", async () => {
    server.answer(FETCH_DELIVERY_V3_DIGEST, {
      ...DIGEST,
      entries: [
        {
          kind: "drift",
          id: "DR-1",
          label: "One requirement amended",
          status: "amended",
          events: ["drift.added"],
          lastSeq: 44,
          lastAt: "2026-12-15T09:38:00Z",
        },
      ],
    });
    await openDigest();
    expect(await screen.findByText("Spec change: One requirement amended")).toBeVisible();
  });

  it("test_dcb_tc_017_the_time_split_adds_up_to_the_total_of_phase_times", async () => {
    await openDigest();
    const split = await screen.findByTestId("v3-time-split");
    expect(within(split).getByRole("heading", { name: "Time split" })).toBeInTheDocument();
    // Each row shows its time and its share of the total: 55, 18, 5 and
    // 3 + 3 min of 1 h 24 min.
    const row = (key: string) => within(split).getByTestId(`v3-time-split-${key}`);
    expect(row("agent")).toHaveTextContent(/^Agents and review55 min65%$/);
    expect(row("checks")).toHaveTextContent(/^Checks18 min21%$/);
    expect(row("operator_merge")).toHaveTextContent(/^Your merges5 min6%$/);
    expect(row("waits")).toHaveTextContent(/^Kernel and other waits6 min7%$/);
    expect(within(split).getByTestId("v3-time-split-total")).toHaveTextContent("1 h 24 min");
  });

  it("says when the workspace has no test plan, and keeps the digest and the time", async () => {
    server.answer(FETCH_TESTBENCH_PLAN, refusal(404, { error: "Not found" }));
    await openDigest();
    expect(await screen.findByTestId("v3-cases-unread")).toHaveTextContent(
      "The workspace has no test plan to read.",
    );
    expect(screen.getByTestId("v3-digest")).toBeInTheDocument();
    expect(screen.getByTestId("v3-time-split")).toBeInTheDocument();
  });

  it("opens the unit screen of a unit that the digest names", async () => {
    await openDigest();
    const row = await screen.findByTestId("v3-digest-entry-unit-WU-002");
    await userEvent.click(within(row).getByRole("button", { name: "Open unit WU-002" }));
    expect(await screen.findByRole("heading", { name: "Timeline of WU-002" })).toBeInTheDocument();
  });

  it("shows the digest in place of the board, and goes back to the board", async () => {
    await openDigest();
    await screen.findByTestId("v3-digest");
    expect(shownRegions()).not.toContain("stack-board");
    await userEvent.click(screen.getByRole("button", { name: "Back to the board" }));
    expect(shownRegions()).toContain("stack-board");
  });
});

describe("the digest line of a decision with no unit", () => {
  it("names each decision by its id and its question, so two such lines stay apart", async () => {
    const base = record();
    const decision = at(base.decisions, 0);
    const entry = at(DIGEST.entries, 2);
    server.answer(FETCH_DELIVERY_V3_DIGEST, {
      ...DIGEST,
      entries: [
        { ...entry, id: "D-8", label: "Which name does the record use?", status: "answered" },
        { ...entry, id: "D-9", label: "Where does the reason show?", status: "raised" },
      ],
    });
    renderWithProviders(
      <V3DeliveryTab
        view={v3View(
          record({
            decisions: [
              { ...decision, id: "D-8", unit: null },
              { ...decision, id: "D-9", unit: null },
            ],
          }),
        )}
        projectId="demo"
        benchId={4}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Cases, time and digest" }));
    expect(await screen.findByTestId("v3-digest-entry-decision-D-8")).toHaveTextContent(
      /^The decision D-8 is answered: Which name does the record use\?$/,
    );
    const raised = screen.getByTestId("v3-digest-entry-decision-D-9");
    expect(raised).toHaveTextContent(
      /^The agent raised decision D-9: Where does the reason show\?$/,
    );
    // A decision with no unit has no unit to open.
    expect(within(raised).queryByRole("button")).toBeNull();
  });
});

describe("the digest lines of two decisions of one unit", () => {
  it("names each decision by its id, so the two lines stay apart", async () => {
    const base = record();
    const decision = at(base.decisions, 0);
    const entry = at(DIGEST.entries, 2);
    server.answer(FETCH_DELIVERY_V3_DIGEST, {
      ...DIGEST,
      entries: [
        { ...entry, id: "D-8", status: "answered" },
        { ...entry, id: "D-9", status: "raised" },
      ],
    });
    renderWithProviders(
      <V3DeliveryTab
        view={v3View(
          record({
            decisions: [
              { ...decision, id: "D-8", unit: "WU-005" },
              { ...decision, id: "D-9", unit: "WU-005" },
            ],
          }),
        )}
        projectId="demo"
        benchId={4}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Cases, time and digest" }));
    expect(await screen.findByTestId("v3-digest-entry-decision-D-8")).toHaveTextContent(
      /^The decision D-8 on WU-005 is answered$/,
    );
    const raised = screen.getByTestId("v3-digest-entry-decision-D-9");
    expect(raised).toHaveTextContent(/^The agent raised decision D-9 on WU-005$/);
    expect(within(raised).getByRole("button", { name: "Open unit WU-005" })).toBeInTheDocument();
  });
});

describe("DCB-TC-019: the new core leaves out the old views", () => {
  it("test_dcb_tc_019_no_view_has_the_cross_check_the_gate_sitting_or_the_force_layout", async () => {
    const base = record();
    const decision = at(base.decisions, 0);
    const rec = record({
      gates: [{ unit: "WU-007", status: "running", passed: 1, failed: 1, undecided: 2 }],
      decisions: [
        ...base.decisions,
        {
          ...decision,
          id: "D-9",
          kind: "gate_case",
          unit: "WU-007",
          case: "DCB-TC-017",
          status: "raised",
        },
      ],
    });
    const absent = () => {
      for (const id of [
        "delivery-crosscheck-chip",
        "delivery-crosscheck-body",
        "delivery-gate-sitting",
        "delivery-graph",
        "delivery-graph-canvas",
      ]) {
        expect(screen.queryByTestId(id), id).toBeNull();
      }
      expect(screen.queryByText(/cross-check/i)).toBeNull();
      expect(screen.queryByText(/gate sitting/i)).toBeNull();
    };
    renderWithProviders(<V3DeliveryTab view={v3View(rec)} projectId="demo" benchId={4} />);
    absent();
    await userEvent.click(screen.getByRole("button", { name: "Cases, time and digest" }));
    await screen.findByTestId("v3-digest");
    absent();
    await userEvent.click(screen.getByRole("button", { name: "Back to the board" }));
    await userEvent.click(within(at(screen.getAllByTestId("stack-layer"), 0)).getByRole("button"));
    await screen.findByText(/Timeline of/);
    absent();
  });
});

describe("DCB-TC-024: the dense fixture of the digest screen", () => {
  it("test_dcb_tc_024_shows_each_of_the_28_items_and_keeps_the_full_text_of_the_label_of_67_characters", async () => {
    const fixture = screenFixture("digest");
    const fixtureView = screenView("digest");
    // The items of the screen are the cases of the fixture, as the fixture
    // bench serves them for the test plan.
    server.answer(
      FETCH_TESTBENCH_PLAN,
      testbenchPlan(fixture.cases.map((item) => makeCase(item.id, { title: item.title }))),
    );
    await act(async () => {
      renderWithProviders(
        <V3DeliveryTab
          view={fixtureView}
          projectId="demo"
          benchId={0}
          initialView={{ name: "digest" }}
        />,
      );
    });
    const cases = await screen.findByTestId("v3-cases");
    const rows = await within(cases).findAllByRole("listitem");
    expect(rows).toHaveLength(28);
    const longest = fixture.cases
      .map((item) => item.title)
      .reduce((a, b) => (b.length > a.length ? b : a));
    const label = within(cases).getByText(longest);
    // The label shows its whole text: it wraps inside its row, and nothing
    // cuts it to one line or hides its overflow.
    expect(label).toHaveTextContent(longest);
    expect(label.className).toMatch(/\bbreak-words\b/);
    expect(label.className).not.toMatch(
      /\b(truncate|overflow-hidden|text-ellipsis|line-clamp-\d)\b/,
    );
    for (const row of rows) {
      // The result of each item stays inside the item's row, and does not shrink.
      const status = within(row).getByTestId("v3-case-status");
      expect(status.className).toMatch(/\bshrink-0\b/);
    }
    // The region scrolls, so each item is reached.
    expect(document.querySelector('[data-region="digest"]')?.className).toMatch(
      /\boverflow-auto\b/,
    );
  });
});
