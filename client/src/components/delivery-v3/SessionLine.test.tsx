// @vitest-environment jsdom
// The line "Main session" of the v3 Delivery tab (DCB-WU-004): the state of
// the host session in one sentence, each piece of work as a chip with its
// age, what the kernel waits for, the last sign of life and the permission
// mode (DCB-TC-098, DCB-TC-099, DCB-TC-100), and the `session-long` screen.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { parseScreenFixture, screenFixtureView } from "@roubo/shared/delivery-v3/screen-fixture";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { v3FixtureRecord } from "../../test/delivery-v3-fixture";
import { renderWithProviders } from "../../test/renderWithProviders";
import { DeliveryViewTab } from "./DeliveryTabSwitch";
import { screenFixtureBench } from "./screen-fixture-bench";
import SessionLine from "./SessionLine";

vi.mock("../delivery/DeliveryStartup", () => ({
  default: () => <section data-testid="delivery-startup">start-up</section>,
}));

const NOW = "2026-12-15T10:00:00.000Z";

afterEach(() => {
  vi.useRealTimers();
});

function at(offsetSeconds: number, from = NOW): string {
  return new Date(Date.parse(from) + offsetSeconds * 1000).toISOString();
}

function viewOf(record: DeliveryV3Record, now = NOW): DeliveryV3View {
  return {
    contract: "v3",
    now,
    record,
    controls: [],
    history: [],
    session: { id: null, state: "none", attention: null },
  };
}

/** The record of DCB-TC-098: a coder of WU-007, a verifier of the gate WU-006 and a yield. */
function tc098Record(): DeliveryV3Record {
  const record = v3FixtureRecord();
  return {
    ...record,
    gates: [{ unit: "WU-006", status: "running", passed: 0, failed: 0, undecided: 3 }],
    host: {
      ...record.host,
      run_seen_at: at(-15),
      yield: { id: "y-9", issued_at: at(-5 * 60), items: 2 },
      agents: [
        {
          dispatch: "d-7",
          unit: "WU-007",
          role: "coder",
          kind: "running",
          since: at(-12 * 60),
          resumed: false,
        },
        {
          dispatch: "d-6",
          unit: "WU-006",
          role: "verifier",
          kind: "running",
          since: at(-3 * 60),
          resumed: false,
        },
      ],
    },
  };
}

describe("DCB-TC-098 the line names the work, the waits of the kernel and the last sign of life", () => {
  it("dcb_tc_098_names_the_coder_of_wu_007_and_the_verifier_of_wu_006_each_with_its_age (the demonstration)", () => {
    render(<SessionLine view={viewOf(tc098Record())} />);
    const line = screen.getByRole("region", { name: "Main session" });
    expect(within(line).getByRole("heading")).toHaveTextContent("Main session");
    const work = within(line).getAllByTestId("session-work");
    expect(work.map((item) => item.textContent)).toEqual([
      "WU-007 coder 12 min",
      "gate WU-006 verifier 3 min",
    ]);
    // The full name of each piece of work is the title of its chip.
    expect(work.map((item) => item.getAttribute("title"))).toEqual([
      "coder of WU-007",
      "verifier of the gate WU-006",
    ]);
    expect(within(line).getByTestId("session-state")).toHaveTextContent("Runs 2 pieces of work");
    expect(within(line).getByTestId("session-waits")).toHaveTextContent(
      "Kernel waits for the host to report 2 items of yield y-9 · open 5 min; WU-002 waits for you to merge it; WU-003 waits for the units it depends on; WU-004 waits for the forge",
    );
    expect(within(line).getByTestId("session-seen")).toHaveTextContent("alive 15 s ago");
    // The line is one row: the full text of the note is its title.
    expect(within(line).getByTestId("session-note")).toHaveAttribute(
      "title",
      expect.stringContaining("WU-004 waits for the forge"),
    );
  });

  it("shows the permission mode of host.permission_mode", () => {
    render(<SessionLine view={viewOf(tc098Record())} />);
    expect(screen.getByTestId("session-permission-mode")).toHaveTextContent(
      "permission mode acceptEdits",
    );
  });

  it("says that no agent runs and the kernel waits for nothing", () => {
    const record = v3FixtureRecord();
    const quiet = {
      ...record,
      stacks: [],
      host: { ...record.host, run_seen_at: NOW, yield: null, agents: [] },
    };
    render(<SessionLine view={viewOf(quiet)} />);
    expect(screen.getByTestId("session-state")).toHaveTextContent("No agent runs");
    expect(screen.queryByTestId("session-work")).toBeNull();
    expect(screen.getByTestId("session-waits")).toHaveTextContent("Kernel waits for nothing");
  });
});

describe("DCB-TC-099 a yield open more than 60 minutes warns, and does not call the host stopped", () => {
  function withYield(minutes: number): DeliveryV3Record {
    const record = v3FixtureRecord();
    return {
      ...record,
      host: {
        ...record.host,
        run_seen_at: at(-5),
        yield: { id: "y-4", issued_at: at(-minutes * 60), items: 2 },
      },
    };
  }

  it("dcb_tc_099_a_yield_of_59_minutes_shows_no_warning", () => {
    render(<SessionLine view={viewOf(withYield(59))} />);
    expect(screen.queryByTestId("session-yield-warning")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("dcb_tc_099_a_yield_of_61_minutes_shows_a_warning_with_text_and_no_stopped_host", () => {
    render(<SessionLine view={viewOf(withYield(61))} />);
    const warning = screen.getByRole("status");
    expect(warning).toHaveAttribute("data-testid", "session-yield-warning");
    expect(warning).toHaveTextContent(
      "warning More than 60 min. This can be a long run or a stall.",
    );
    expect(warning).toHaveAttribute(
      "title",
      "Yield y-4 is open for 1 h 1 min: the host still shows signs of life, but it has not reported its items",
    );
    const line = screen.getByRole("region", { name: "Main session" });
    expect(line).toHaveAttribute("data-state", "long");
    expect(within(line).getByTestId("session-state")).toHaveTextContent("Same yield for 1 h 1 min");
    expect(line).not.toHaveTextContent(/stopped/i);
  });
});

describe("DCB-TC-100 the line shows a stopped host from the record and the time of the view", () => {
  it("dcb_tc_100_shows_no_stopped_host_at_119_seconds_and_the_stopped_host_at_150_seconds", () => {
    const record = v3FixtureRecord();
    const beat = { ...record, host: { ...record.host, run_seen_at: NOW } };
    const { rerender } = render(<SessionLine view={viewOf(beat, at(119))} />);
    const line = screen.getByRole("region", { name: "Main session" });
    expect(line).toHaveAttribute("data-state", "running");
    rerender(<SessionLine view={viewOf(beat, at(150))} />);
    expect(line).toHaveAttribute("data-state", "stopped");
    expect(within(line).getByTestId("session-state")).toHaveTextContent("Stopped");
    expect(within(line).getByTestId("session-state-note")).toHaveTextContent(
      "Last known work, from the record",
    );
    // A stopped host shows no wait of the kernel.
    expect(within(line).queryByTestId("session-waits")).toBeNull();
    expect(within(line).getByTestId("session-seen")).toHaveTextContent(
      "last sign of life 2 min ago",
    );
  });

  it("dcb_tc_100_counts_on_from_the_now_of_the_view_and_shows_the_stop_with_no_new_read", () => {
    vi.useFakeTimers({ now: Date.parse(NOW) });
    const record = v3FixtureRecord();
    const beat = { ...record, host: { ...record.host, run_seen_at: NOW } };
    render(<SessionLine view={viewOf(beat, NOW)} />);
    const line = screen.getByRole("region", { name: "Main session" });
    act(() => vi.advanceTimersByTime(119_000));
    expect(line).toHaveAttribute("data-state", "running");
    expect(within(line).getByTestId("session-seen")).toHaveTextContent("1 min ago");
    act(() => vi.advanceTimersByTime(31_000));
    expect(line).toHaveAttribute("data-state", "stopped");
  });

  it("sets the clock again from a new now of the view, and keeps the now of the view with countOn false", () => {
    vi.useFakeTimers({ now: Date.parse(NOW) });
    const record = v3FixtureRecord();
    const beat = { ...record, host: { ...record.host, run_seen_at: NOW } };
    const { rerender } = render(<SessionLine view={viewOf(beat, NOW)} />);
    const seen = screen.getByTestId("session-seen");
    act(() => vi.advanceTimersByTime(30_000));
    expect(seen).toHaveTextContent("alive 30 s ago");
    // A new read whose server time is behind the clock of the client wins.
    rerender(<SessionLine view={viewOf(beat, at(10))} />);
    expect(seen).toHaveTextContent("alive 10 s ago");
    act(() => vi.advanceTimersByTime(5_000));
    expect(seen).toHaveTextContent("alive 15 s ago");
    rerender(<SessionLine view={viewOf(beat, NOW)} countOn={false} />);
    act(() => vi.advanceTimersByTime(300_000));
    expect(seen).toHaveTextContent("alive 0 s ago");
    expect(screen.getByRole("region", { name: "Main session" })).toHaveAttribute(
      "data-state",
      "running",
    );
  });

  it("counts a new now from the time it arrived, not from the last tick of a slow tab", () => {
    vi.useFakeTimers({ now: Date.parse(NOW) });
    const record = v3FixtureRecord();
    const beat = { ...record, host: { ...record.host, run_seen_at: NOW } };
    const { rerender } = render(<SessionLine view={viewOf(beat, NOW)} />);
    // A tab in the background: a minute passes and no tick fires.
    vi.setSystemTime(Date.parse(NOW) + 60_000);
    rerender(<SessionLine view={viewOf(beat, at(60))} />);
    act(() => vi.advanceTimersByTime(1_000));
    const line = screen.getByRole("region", { name: "Main session" });
    expect(within(line).getByTestId("session-seen")).toHaveTextContent("alive 1 min ago");
    expect(line).toHaveAttribute("data-state", "running");
  });

  it("dcb_tc_100_an_old_beat_in_the_phases_wound_down_and_complete_shows_no_stopped_host", () => {
    for (const phase of ["wound_down", "complete"] as const) {
      const record = v3FixtureRecord();
      const old = { ...record, phase, host: { ...record.host, run_seen_at: at(-3 * 3600) } };
      const { unmount } = render(<SessionLine view={viewOf(old)} />);
      const line = screen.getByRole("region", { name: "Main session" });
      expect(line, phase).toHaveAttribute("data-state", "done");
      expect(line, phase).not.toHaveTextContent(/stopped/i);
      // A delivery with no host says when it ended.
      expect(within(line).getByTestId("session-seen"), phase).toHaveTextContent(
        "ended at 07:00 UTC",
      );
      unmount();
    }
  });
});

// The screen fixtures of this unit (DCB-WU-004), as the fixture bench draws them.
const here = path.dirname(fileURLToPath(import.meta.url));
const SCREENS = path.resolve(here, "../../../../shared/delivery-v3/fixtures/screens");

function regions(container: HTMLElement): string[] {
  return [...container.querySelectorAll("[data-region]")].map(
    (element) => element.getAttribute("data-region") ?? "",
  );
}

describe("the session-long screen", () => {
  function openSessionLong() {
    const parsed = parseScreenFixture(
      JSON.parse(fs.readFileSync(path.join(SCREENS, "session-long.json"), "utf8")),
    );
    if (!parsed.ok) throw new Error(parsed.error);
    return renderWithProviders(
      <DeliveryViewTab
        view={screenFixtureView(parsed.fixture)}
        bench={screenFixtureBench(parsed.fixture)}
      />,
    );
  }

  it("shows the regions of the delivery screen, and no part of the nothing, no-delivery or version screens", () => {
    const { container } = openSessionLong();
    expect(regions(container)).toEqual([
      "header",
      "main-session",
      "needs-you",
      "stack-board",
      "rail",
    ]);
    expect(screen.queryByTestId("needs-you-nothing")).toBeNull();
    expect(screen.queryByTestId("delivery-none")).toBeNull();
    expect(screen.queryByTestId("delivery-version-message")).toBeNull();
  });

  it("shows the one agent on the same work for 74 minutes, with the note of a long run", () => {
    openSessionLong();
    const line = screen.getByRole("region", { name: "Main session" });
    expect(
      within(line)
        .getAllByTestId("session-work")
        .map((item) => item.textContent),
    ).toEqual(["WU-005 coder 1 h 14 min"]);
    expect(line).toHaveAttribute("data-state", "long");
    expect(within(line).getByTestId("session-state")).toHaveTextContent("Same work for 1 h 14 min");
    expect(within(line).getByRole("status")).toHaveTextContent(
      "More than 60 min. This can be a long run or a stall.",
    );
    // The host still beats: the line shows no stopped host.
    expect(line).not.toHaveTextContent(/stopped/i);
  });
});

describe("each kind of work of the line", () => {
  it("names a helper and a lost agent in its chip, and no agent that returned", () => {
    const record = v3FixtureRecord();
    const view = viewOf({
      ...record,
      host: {
        ...record.host,
        run_seen_at: NOW,
        agents: [
          {
            dispatch: "d-1",
            unit: "WU-004",
            role: "helper",
            kind: "running",
            since: at(-9 * 60),
            resumed: true,
          },
          {
            dispatch: "d-2",
            unit: "WU-006",
            role: "coder",
            kind: "lost",
            since: at(-48 * 60),
            resumed: false,
          },
          {
            dispatch: "d-3",
            unit: "WU-003",
            role: "coder",
            kind: "returned",
            since: at(-50 * 60),
            resumed: false,
          },
        ],
      },
    });
    render(<SessionLine view={view} />);
    expect(screen.getAllByTestId("session-work").map((item) => item.textContent)).toEqual([
      "WU-004 helper 9 min",
      "WU-006 coder lost 48 min",
    ]);
    // A lost agent is no work that runs.
    expect(screen.getByTestId("session-state")).toHaveTextContent("Runs 1 piece of work");
  });
});

describe("the note of the line and the waits of the kernel", () => {
  it("dcb_fr_053_shows_what_the_kernel_waits_for_in_each_state, after the note of a state that has one", () => {
    const record = tc098Record();
    const { rerender } = render(<SessionLine view={viewOf(record)} countOn={false} />);
    expect(screen.getByTestId("session-waits")).toHaveTextContent("Kernel waits for");
    expect(screen.queryByTestId("session-state-note")).toBeNull();

    // A paused delivery: the note, then the waits. The title of the row
    // holds both, since the row cuts a long text.
    rerender(<SessionLine view={viewOf({ ...record, phase: "paused" })} countOn={false} />);
    expect(screen.getByTestId("session-state-note")).toHaveTextContent(
      "The work that runs can finish",
    );
    expect(screen.getByTestId("session-note")).toHaveTextContent(
      "The work that runs can finish · Kernel waits for the host to report 2 items of yield y-9",
    );
    expect(screen.getByTestId("session-note").getAttribute("title")).toContain(
      "The work that runs can finish. Kernel waits for the host to report 2 items of yield y-9",
    );
  });

  it("says which units the open cap holds, on a host that runs", () => {
    const record = tc098Record();
    const unit = record.units[0];
    if (unit === undefined) throw new Error("the fixture has no unit");
    const capped: DeliveryV3Record = {
      ...record,
      open: { ...record.open, cap: 2, count: 2, ready_units: ["WU-002"] },
      units: [
        ...record.units,
        {
          ...unit,
          id: "WU-008",
          status: "planned",
          wait: { reason: "cap", since: at(-300), on: [] },
        },
      ],
    };
    render(<SessionLine view={viewOf(capped)} countOn={false} />);
    expect(screen.getByTestId("session-state")).toHaveTextContent("Runs 2 pieces of work");
    expect(screen.getByTestId("session-state-note")).toHaveTextContent("The open cap holds WU-008");
  });

  it("shows no warning of an old yield for a stopped host, whose waits the line hides", () => {
    const record = tc098Record();
    const old: DeliveryV3Record = {
      ...record,
      host: {
        ...record.host,
        run_seen_at: at(-5 * 60),
        yield: { id: "y-3", issued_at: at(-2 * 60 * 60), items: 2 },
      },
    };
    const { rerender } = render(<SessionLine view={viewOf(old)} countOn={false} />);
    expect(screen.getByTestId("session-state")).toHaveTextContent("Stopped");
    expect(screen.queryByTestId("session-yield-warning")).toBeNull();
    expect(screen.queryByText(/still shows signs of life/)).toBeNull();

    // The same yield under a paused delivery with a live host keeps its warning.
    rerender(
      <SessionLine
        view={viewOf({ ...old, phase: "paused", host: { ...old.host, run_seen_at: at(-8) } })}
        countOn={false}
      />,
    );
    expect(screen.getByTestId("session-yield-warning")).toHaveTextContent(
      "Yield y-3 is open for 2 h: the host still shows signs of life",
    );
  });
});
