// @vitest-environment jsdom
// The strip of what needs the operator (DCB-WU-004): its items in order of
// urgency (DCB-TC-014), a text for each state of the tab that holds with each
// color set to gray (DCB-TC-021), and the `nothing` screen.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  V3_LAYER_STATES,
  V3_WAIT_REASONS,
  type DeliveryV3Record,
} from "@roubo/shared/delivery-v3/contract";
import { parseScreenFixture, screenFixtureView } from "@roubo/shared/delivery-v3/screen-fixture";
import { WAIT_REASON_TEXT } from "@roubo/shared/delivery-v3/selectors/board";
import type { DeliveryV3SessionView, DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { v3FixtureRecord, v3Layer } from "../../test/delivery-v3-fixture";
import { renderWithProviders } from "../../test/renderWithProviders";
import { DeliveryViewTab } from "./DeliveryTabSwitch";
import NeedsYouStrip from "./NeedsYouStrip";
import { screenFixtureBench } from "./screen-fixture-bench";
import V3DeliveryTab from "./V3DeliveryTab";

vi.mock("../delivery/DeliveryStartup", () => ({
  default: () => <section data-testid="delivery-startup">start-up</section>,
}));

const NOW = "2026-12-15T10:00:00.000Z";

afterEach(() => {
  vi.useRealTimers();
});
const NO_SESSION: DeliveryV3SessionView = { id: null, state: "none", attention: null };
const ASKS: DeliveryV3SessionView = {
  id: "s-1",
  state: "live",
  attention: { kind: "asks", since: "2026-12-15T09:59:00.000Z" },
};

function nth<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`no item at ${index}`);
  return item;
}

function viewOf(record: DeliveryV3Record, session = NO_SESSION): DeliveryV3View {
  return { contract: "v3", now: NOW, record, controls: [], history: [], session };
}

/**
 * The record of DCB-TC-014: a stopped host, a changed ledger, two layers that
 * can merge and two open decisions.
 */
function urgentRecord(): DeliveryV3Record {
  const record = v3FixtureRecord();
  const decision = nth(record.decisions, 0);
  return {
    ...record,
    host: { ...record.host, run_seen_at: "2026-12-15T09:55:00.000Z" },
    ledger: {
      pending: {
        digest: "sha-ledger-2",
        since: "2026-12-15T09:58:00.000Z",
        error: null,
        changes: [{ path: "units.WU-004.title", before: "a", after: "b" }],
      },
      repairs: 0,
    },
    stacks: [
      ...record.stacks,
      {
        id: "s3",
        repo: "roubo",
        status: "open",
        layers: [
          v3Layer("WU-006", "ready", {
            pr: { number: 420, url: "https://github.com/demo/demo/pull/420" },
          }),
        ],
      },
    ],
    decisions: [
      decision,
      {
        ...decision,
        id: "D-2",
        unit: "WU-004",
        question: "Which name does the strip use?",
        raised_at: "2026-12-15T09:50:00.000Z",
      },
    ],
  };
}

function items(): HTMLElement[] {
  return within(screen.getByRole("region", { name: "Needs you" })).queryAllByTestId(
    "needs-you-item",
  );
}

describe("DCB-TC-014 the strip orders its items by urgency", () => {
  it("dcb_tc_014_shows_the_permission_request_the_stopped_host_and_the_changed_ledger_first_then_the_merges_then_the_decisions", () => {
    render(<NeedsYouStrip view={viewOf(urgentRecord(), ASKS)} />);
    expect(items().map((item) => item.getAttribute("data-kind"))).toEqual([
      "permission",
      "stopped",
      "ledger",
      "merge",
      "merge",
      "decision",
      "decision",
    ]);
    const texts = items().map((item) => item.textContent ?? "");
    expect(nth(texts, 0)).toContain("permission request");
    expect(nth(texts, 1)).toContain("host stopped");
    expect(nth(texts, 2)).toContain("The ledger changed outside the kernel");
    expect(nth(texts, 3)).toContain("WU-002 can merge");
    expect(nth(texts, 4)).toContain("WU-006 can merge");
    expect(
      within(nth(items(), 4)).getByRole("link", {
        name: "Merge on GitHub: WU-006, opens in the browser",
      }),
    ).toHaveAttribute("href", "https://github.com/demo/demo/pull/420");
    // The open decisions, the oldest first.
    expect(nth(texts, 5)).toContain("WU-005: Where does the bench show the reason");
    expect(nth(texts, 6)).toContain("WU-004: Which name does the strip use?");
  });

  it("dcb_wu_029_gives_the_primary_button_to_the_first_merge_only_when_no_relaunch_or_approval_shows", () => {
    const variants = () =>
      within(screen.getByRole("region", { name: "Needs you" }))
        .getAllByTestId("merge-button")
        .map((button) => button.getAttribute("data-variant"));
    // A stopped host has the primary button: each merge button is secondary.
    const { rerender } = render(<NeedsYouStrip view={viewOf(urgentRecord())} />);
    expect(items().map((item) => item.getAttribute("data-kind"))).toContain("stopped");
    expect(variants()).toEqual(["secondary", "secondary"]);

    // With the host live, the first merge button is the primary one.
    const live = urgentRecord();
    rerender(
      <NeedsYouStrip view={viewOf({ ...live, host: { ...live.host, run_seen_at: NOW } })} />,
    );
    expect(items().map((item) => item.getAttribute("data-kind"))).not.toContain("stopped");
    expect(variants()).toEqual(["primary", "secondary"]);

    // The final approval has the primary button: each merge button is secondary.
    rerender(
      <NeedsYouStrip
        view={viewOf({
          ...live,
          phase: "awaiting_approval",
          host: { ...live.host, run_seen_at: NOW },
        })}
      />,
    );
    expect(items().map((item) => item.getAttribute("data-kind"))).toContain("approval");
    expect(variants()).toEqual(["secondary", "secondary"]);
  });

  it("dcb_tc_014_a_record_in_awaiting_approval_with_no_other_open_item_shows_the_final_approval_only", () => {
    const record = v3FixtureRecord();
    const done: DeliveryV3Record = {
      ...record,
      phase: "awaiting_approval",
      host: { ...record.host, run_seen_at: NOW },
      stacks: record.stacks.map((stack) => ({
        ...stack,
        status: "merged",
        layers: stack.layers.map((layer) => ({ ...layer, state: "merged" as const, wait: null })),
      })),
      decisions: [],
    };
    render(<NeedsYouStrip view={viewOf(done)} />);
    expect(items()).toHaveLength(1);
    expect(nth(items(), 0)).toHaveAttribute("data-kind", "approval");
    expect(nth(items(), 0)).toHaveTextContent(
      "final approvalThe delivery waits for your final approval.",
    );
  });

  it("dcb_tc_014_with_no_item_says_that_nothing_needs_the_operator", () => {
    const record = v3FixtureRecord();
    const quiet = {
      ...record,
      host: { ...record.host, run_seen_at: NOW },
      stacks: [],
      decisions: [],
    };
    render(<NeedsYouStrip view={viewOf(quiet)} />);
    expect(items()).toHaveLength(0);
    expect(screen.getByRole("region", { name: "Needs you" })).toHaveTextContent(
      "Nothing needs you now",
    );
  });

  it("says that the ledger changed outside the kernel with ledger.pending set", () => {
    render(<NeedsYouStrip view={viewOf(urgentRecord())} />);
    const ledger = items().find((item) => item.getAttribute("data-kind") === "ledger");
    expect(ledger).toHaveTextContent(
      "ledger changedThe ledger changed outside the kernel (1 change). Accept the change for the kernel to go on.2 min ago",
    );
  });
});

describe("the link of a PR in the strip", () => {
  it("gives no link for a PR whose URL fails the check, and still names the PR", () => {
    const record = urgentRecord();
    const layer = record.stacks[2]?.layers[0];
    if (layer === undefined) throw new Error("no layer WU-006");
    layer.pr = { number: 420, url: "javascript:alert(1)" };
    render(<NeedsYouStrip view={viewOf(record)} />);
    const merge = items().find((item) => item.textContent?.includes("WU-006 can merge"));
    if (merge === undefined) throw new Error("no merge item of WU-006");
    expect(merge).toHaveTextContent("WU-006 can merge with PR #420.");
    expect(within(merge).queryByRole("link")).toBeNull();
    expect(document.querySelector('a[href^="javascript"]')).toBeNull();
  });
});

describe("DCB-TC-100 the strip shows the stopped host from the clock of the view", () => {
  it("dcb_tc_100_counts_on_from_the_now_of_the_view_and_adds_the_stopped_host_with_no_new_read", () => {
    vi.useFakeTimers({ now: Date.parse(NOW) });
    const record = v3FixtureRecord();
    const beat = { ...record, host: { ...record.host, run_seen_at: NOW } };
    render(<NeedsYouStrip view={viewOf(beat)} />);
    const kinds = () => items().map((item) => item.getAttribute("data-kind"));
    act(() => vi.advanceTimersByTime(119_000));
    expect(kinds()).not.toContain("stopped");
    act(() => vi.advanceTimersByTime(31_000));
    expect(kinds()[0]).toBe("stopped");
  });

  it("keeps the now of the view with countOn false", () => {
    vi.useFakeTimers({ now: Date.parse(NOW) });
    const record = v3FixtureRecord();
    const beat = { ...record, host: { ...record.host, run_seen_at: NOW } };
    render(<NeedsYouStrip view={viewOf(beat)} countOn={false} />);
    act(() => vi.advanceTimersByTime(600_000));
    expect(items().map((item) => item.getAttribute("data-kind"))).not.toContain("stopped");
  });
});

describe("DCB-TC-021 each state has a text that names it, with each color set to gray", () => {
  // A record with each layer state, each wait reason and a stopped host.
  function everyStateRecord(): DeliveryV3Record {
    const reasons = [...V3_WAIT_REASONS];
    const layers = V3_LAYER_STATES.filter((state) => state !== "merged").map((state, index) =>
      v3Layer(`WU-S${index}`, state, {
        wait: { reason: reasons.shift() ?? "dependency", since: NOW, on: [] },
      }),
    );
    const waiting = reasons.map((reason, index) =>
      v3Layer(`WU-R${index}`, "open", { wait: { reason, since: NOW, on: [] } }),
    );
    const record = v3FixtureRecord();
    return {
      ...record,
      host: { ...record.host, run_seen_at: "2026-12-15T09:50:00.000Z" },
      stacks: [
        {
          id: "s1",
          repo: "roubo",
          status: "open",
          layers: [v3Layer("WU-M", "merged"), ...layers, ...waiting],
        },
      ],
    };
  }

  /** The tab with each class gone, so no color is left to tell a state by. */
  function grayTab(): HTMLElement {
    const { container } = renderWithProviders(
      <V3DeliveryTab view={viewOf(everyStateRecord())} projectId="demo" benchId={4} />,
    );
    for (const element of container.querySelectorAll("[class]")) element.removeAttribute("class");
    return container;
  }

  it("dcb_tc_021_names_each_layer_state_each_wait_reason_each_strip_item_and_the_state_of_the_line_in_text", () => {
    const tab = grayTab();
    // Each layer state reads as text on its layer.
    for (const state of V3_LAYER_STATES.filter((each) => each !== "merged")) {
      const layer = tab.querySelector(`[data-testid="stack-layer"][data-state="${state}"]`);
      expect(layer, state).not.toBeNull();
      expect(within(layer as HTMLElement).getByTestId("layer-state"), state).toHaveTextContent(
        state,
      );
    }
    // The merged layer reads as text on the trunk.
    expect(within(tab).getByTestId("stack-trunk")).toHaveTextContent("1 merged");
    // Each wait reason reads as text on its layer and on the line.
    const line = within(tab).getByRole("region", { name: "Main session" });
    for (const reason of V3_WAIT_REASONS) {
      const wait = tab.querySelector(`[data-testid="layer-wait"][data-reason="${reason}"]`);
      expect(wait, reason).toHaveTextContent(WAIT_REASON_TEXT[reason]);
      expect(line, reason).toHaveTextContent(WAIT_REASON_TEXT[reason]);
    }
    // The stopped host reads as text on the line and in the strip.
    expect(within(line).getByTestId("session-state")).toHaveTextContent("stopped");
    const strip = within(tab).getByRole("region", { name: "Needs you" });
    for (const item of within(strip).getAllByTestId("needs-you-item")) {
      const kind = item.getAttribute("data-kind");
      expect(kind).not.toBeNull();
      expect(item.textContent?.length, kind ?? "").toBeGreaterThan(0);
    }
    expect(strip).toHaveTextContent("host stopped");
    expect(strip).toHaveTextContent("can merge");
    expect(strip).toHaveTextContent("open decision");
  });
});

describe("the nothing screen", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const SCREENS = path.resolve(here, "../../../../shared/delivery-v3/fixtures/screens");

  function openNothing() {
    const parsed = parseScreenFixture(
      JSON.parse(fs.readFileSync(path.join(SCREENS, "nothing.json"), "utf8")),
    );
    if (!parsed.ok) throw new Error(parsed.error);
    return renderWithProviders(
      <DeliveryViewTab
        view={screenFixtureView(parsed.fixture)}
        bench={screenFixtureBench(parsed.fixture)}
      />,
    );
  }

  it("says that nothing needs the operator, with the regions of the delivery screen", () => {
    const { container } = openNothing();
    expect(
      [...container.querySelectorAll("[data-region]")].map((element) =>
        element.getAttribute("data-region"),
      ),
    ).toEqual(["header", "main-session", "needs-you", "stack-board", "rail"]);
    expect(screen.getByTestId("needs-you-nothing")).toHaveTextContent("Nothing needs you now");
    expect(items()).toHaveLength(0);
    // It holds no part of the no-delivery or the version screen.
    expect(screen.queryByTestId("delivery-none")).toBeNull();
    expect(screen.queryByTestId("delivery-version-message")).toBeNull();
  });
});
