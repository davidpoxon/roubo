// The strip of what needs the operator (DCB-WU-004): its numbered items in
// order of urgency (DCB-TC-014), the action of each, a text for each state of
// the tab that holds with each color set to gray (DCB-TC-021), and the
// `nothing` screen.
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  V3_LAYER_STATES,
  V3_WAIT_REASONS,
  type DeliveryV3Record,
} from "@roubo/shared/delivery-v3/contract";
import { WAIT_REASON_TEXT } from "@roubo/shared/delivery-v3/selectors/board";
import { NO_VALID_PR_URL_TEXT } from "@roubo/shared/delivery-v3/selectors/can-merge";
import type { DeliveryV3SessionView } from "@roubo/shared/delivery-v3/view";
import * as api from "../../lib/api";
import { renderWithProviders } from "../../test/renderWithProviders";
import NeedsYouStrip from "./NeedsYouStrip";
import V3DeliveryTab from "./V3DeliveryTab";
import { deliveryV3Record } from "../../../../shared/test/delivery";
import { v3Layer, urgentV3Record } from "../../../../shared/test/delivery-v3";
import { v3View, screenTab } from "../../test/delivery-v3";
import { at } from "../../../../shared/test/items";

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  sendDeliveryV3Control: vi.fn(),
}));

vi.mock("../delivery/DeliveryStartup", () => ({
  default: () => <section data-testid="delivery-startup">start-up</section>,
}));

const NOW = "2026-12-15T10:00:00.000Z";

afterEach(() => {
  vi.useRealTimers();
});
const ASKS: DeliveryV3SessionView = {
  id: "s-1",
  state: "live",
  attention: { kind: "asks", since: "2026-12-15T09:59:00.000Z" },
};

const viewOf = (record: DeliveryV3Record, session?: DeliveryV3SessionView) =>
  v3View(record, { now: NOW, ...(session && { session }) });

function items(): HTMLElement[] {
  return within(screen.getByRole("region", { name: "Needs you" })).queryAllByTestId(
    "needs-you-item",
  );
}

describe("DCB-TC-014 the strip orders its items by urgency", () => {
  it("dcb_tc_014_shows_the_permission_request_the_stopped_host_and_the_changed_ledger_first_then_the_merges_then_the_decisions", () => {
    render(<NeedsYouStrip view={viewOf(urgentV3Record(), ASKS)} />);
    expect(items().map((item) => item.getAttribute("data-kind"))).toEqual([
      "permission",
      "stopped",
      "ledger",
      "merge",
      "decision",
    ]);
    const titles = items().map(
      (item) => within(item).getByTestId("needs-you-title").textContent ?? "",
    );
    expect(titles).toEqual([
      "The main session asks for a permission",
      "The host session stopped",
      "The ledger changed outside the kernel",
      "2 layers can merge now",
      "2 decisions wait for you",
    ]);
    // The merge item names each layer, and its button opens the lowest one.
    expect(at(items(), 3)).toHaveTextContent("WU-002, WU-006");
    expect(
      within(at(items(), 3)).getByRole("link", {
        name: "Merge WU-002 on GitHub, opens in the browser",
      }),
    ).toHaveAttribute("href", "https://github.com/demo/demo/pull/412");
    // The open decisions, the oldest first.
    const lines = within(at(items(), 4))
      .getAllByTestId("needs-you-line")
      .map((line) => line.textContent ?? "");
    expect(at(lines, 0)).toContain("WU-005: Where does the bench show the reason");
    expect(at(lines, 1)).toBe("WU-004: Which name does the strip use?");
  });

  it("numbers each item, and gives the first item alone the accent rule and the primary button", async () => {
    const live = urgentV3Record();
    const opened: string[] = [];
    render(
      <NeedsYouStrip
        view={viewOf({ ...live, host: { ...live.host, run_seen_at: NOW } })}
        onOpenLedger={() => opened.push("ledger")}
        onOpenDecision={(decision) => opened.push(decision)}
      />,
    );
    expect(items().map((item) => item.getAttribute("data-kind"))).toEqual([
      "ledger",
      "merge",
      "decision",
    ]);
    expect(items().map((item) => item.firstElementChild?.textContent)).toEqual(["1", "2", "3"]);
    expect(items().map((item) => item.getAttribute("data-first"))).toEqual([
      "true",
      "false",
      "false",
    ]);
    const strip = screen.getByRole("region", { name: "Needs you" });
    const primaries = [
      ...within(strip).getAllByRole("button"),
      ...within(strip).getAllByRole("link"),
    ].filter((control) => control.className.split(/\s+/).includes("bg-accent"));
    expect(primaries.map((control) => control.textContent)).toEqual(["Review the change"]);
    expect(within(strip).getByTestId("merge-button")).toHaveAttribute("data-variant", "secondary");

    await userEvent.click(within(strip).getByRole("button", { name: "Review the change" }));
    // The decision item opens the card of its oldest decision.
    await userEvent.click(within(strip).getByRole("button", { name: "Answer decision D-1" }));
    expect(opened).toEqual(["ledger", "D-1"]);
  });

  it("dcb_wu_029_gives_the_primary_button_to_the_merge_only_when_it_is_the_first_item", () => {
    const variant = () =>
      within(screen.getByRole("region", { name: "Needs you" }))
        .getByTestId("merge-button")
        .getAttribute("data-variant");
    const quiet = deliveryV3Record();
    // A stopped host is the first item: the merge button is secondary.
    const { rerender } = render(
      <NeedsYouStrip
        view={viewOf({ ...quiet, host: { ...quiet.host, run_seen_at: "2026-12-15T09:55:00Z" } })}
        onRelaunch={() => undefined}
      />,
    );
    expect(at(items(), 0)).toHaveAttribute("data-kind", "stopped");
    expect(variant()).toBe("secondary");

    // With the host live, the merge is the first item and has the primary button.
    rerender(
      <NeedsYouStrip view={viewOf({ ...quiet, host: { ...quiet.host, run_seen_at: NOW } })} />,
    );
    expect(at(items(), 0)).toHaveAttribute("data-kind", "merge");
    expect(variant()).toBe("primary");
  });

  it("dcb_tc_014_a_record_in_awaiting_approval_with_no_other_open_item_shows_the_final_approval_only", () => {
    const record = deliveryV3Record();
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
    expect(at(items(), 0)).toHaveAttribute("data-kind", "approval");
    expect(at(items(), 0)).toHaveTextContent("The delivery waits for your final approval");
    expect(at(items(), 0)).toHaveTextContent(
      "Each unit is merged and each gate is met. The approval ends the delivery.",
    );
  });

  it("dcb_tc_014_with_no_item_says_that_nothing_needs_the_operator_and_what_the_delivery_does", () => {
    const record = deliveryV3Record();
    const quiet = {
      ...record,
      host: { ...record.host, run_seen_at: NOW },
      stacks: [],
      decisions: [],
    };
    render(<NeedsYouStrip view={viewOf(quiet)} />);
    expect(items()).toHaveLength(0);
    expect(screen.getByTestId("needs-you-nothing")).toHaveTextContent(/^Nothing needs you$/);
    expect(screen.getByTestId("needs-you-nothing-note")).toHaveTextContent("1 agent works");
  });

  it("says that the ledger changed outside the kernel with ledger.pending set", () => {
    render(<NeedsYouStrip view={viewOf(urgentV3Record())} />);
    const ledger = items().find((item) => item.getAttribute("data-kind") === "ledger");
    expect(ledger).toHaveTextContent("The ledger changed outside the kernel");
    expect(ledger).toHaveTextContent(
      "1 field differs. Nothing starts or moves until you accept the change or restore the file.",
    );
  });
});

describe("the actions of the stopped host and of the permission request", () => {
  it("offers the terminal for a permission request, and the relaunch with the change of the model for a stopped host", async () => {
    const pressed: string[] = [];
    render(
      <NeedsYouStrip
        view={viewOf(urgentV3Record(), ASKS)}
        onOpenTerminal={() => pressed.push("terminal")}
        onRelaunch={() => pressed.push("relaunch")}
        onChangeModel={() => pressed.push("model")}
        relaunchError="The host did not start"
      />,
    );
    await userEvent.click(
      within(at(items(), 0)).getByRole("button", { name: "Open the terminal" }),
    );
    const stopped = at(items(), 1);
    expect(stopped).toHaveTextContent(
      "No sign of life for 5 minutes. Controls wait until a host runs again. You can still merge a layer on the forge.",
    );
    await userEvent.click(within(stopped).getByRole("button", { name: "Change model" }));
    await userEvent.click(within(stopped).getByRole("button", { name: "Start the host again" }));
    expect(pressed).toEqual(["terminal", "model", "relaunch"]);
    expect(within(stopped).getByRole("alert")).toHaveTextContent("The host did not start");
  });
});

describe("the lines of an item", () => {
  it("keeps one line for each of two decisions with the same unit and the same question", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const record = deliveryV3Record();
      const first = at(record.decisions, 0);
      renderWithProviders(
        <NeedsYouStrip
          view={viewOf({
            ...record,
            host: { ...record.host, run_seen_at: NOW },
            decisions: [first, { ...first, id: "D-9" }],
          })}
          projectId="demo"
          benchId={4}
        />,
      );
      const decision = items().find((item) => item.getAttribute("data-kind") === "decision");
      if (decision === undefined) throw new Error("no decision item");
      expect(within(decision).getAllByTestId("needs-you-line")).toHaveLength(2);
      // React names no two children with the same key.
      expect(errors.mock.calls.filter((call) => String(call[0]).includes("same key"))).toHaveLength(
        0,
      );
    } finally {
      errors.mockRestore();
    }
  });
});

describe("DCB-TC-088 the strip offers the resume of a paused and of a wound-down delivery", () => {
  beforeEach(() => {
    vi.mocked(api.sendDeliveryV3Control).mockReset();
  });

  function benchStrip(record: DeliveryV3Record, onChangeModel?: () => void) {
    return renderWithProviders(
      <NeedsYouStrip
        view={viewOf({ ...record, host: { ...record.host, run_seen_at: NOW } })}
        projectId="demo"
        benchId={4}
        onChangeModel={onChangeModel}
      />,
    );
  }

  it("dcb_tc_088_a_paused_delivery_has_the_resume_as_its_first_item_and_one_press_sends_one_resume", async () => {
    vi.mocked(api.sendDeliveryV3Control).mockResolvedValue({ control_seq: 3 });
    benchStrip({ ...deliveryV3Record(), phase: "paused" });
    const paused = at(items(), 0);
    expect(paused).toHaveAttribute("data-kind", "paused");
    expect(paused).toHaveTextContent("The delivery is paused");
    expect(paused).toHaveTextContent("No new work starts until you resume it.");
    expect(within(paused).queryByRole("button", { name: "Change model" })).toBeNull();
    await userEvent.click(within(paused).getByRole("button", { name: "Resume" }));
    await waitFor(() =>
      expect(within(paused).getByTestId("needs-you-resume-state")).toHaveAttribute(
        "data-control-status",
        "sent",
      ),
    );
    expect(vi.mocked(api.sendDeliveryV3Control).mock.calls).toEqual([
      ["demo", 4, { kind: "resume", target: null, data: {} }],
    ]);
    // A second press waits for the kernel.
    expect(within(paused).getByRole("button", { name: "Resume" })).toBeDisabled();
  });

  it("dcb_tc_105_a_wound_down_delivery_has_the_resume_that_starts_the_host_with_the_change_of_the_model", async () => {
    const pressed: string[] = [];
    benchStrip({ ...deliveryV3Record(), phase: "wound_down" }, () => pressed.push("model"));
    const wound = at(items(), 0);
    expect(wound).toHaveAttribute("data-kind", "wound_down");
    expect(wound).toHaveTextContent("The delivery is wound down");
    expect(wound).toHaveTextContent(
      "A resume writes the control and starts the host session again.",
    );
    expect(within(wound).getByRole("button", { name: "Resume and start the host" })).toBeEnabled();
    await userEvent.click(within(wound).getByRole("button", { name: "Change model" }));
    expect(pressed).toEqual(["model"]);
  });

  it("offers no resume with no bench to send it from", () => {
    render(<NeedsYouStrip view={viewOf({ ...deliveryV3Record(), phase: "paused" })} />);
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
  });
});

describe("the link of a PR in the strip", () => {
  it("gives no link for a merge whose every URL fails the check, and still names the layer", () => {
    const record = deliveryV3Record();
    for (const stack of record.stacks) {
      for (const layer of stack.layers) {
        if (layer.pr !== null) layer.pr = { number: layer.pr.number, url: "javascript:alert(1)" };
      }
    }
    render(
      <NeedsYouStrip view={viewOf({ ...record, host: { ...record.host, run_seen_at: NOW } })} />,
    );
    const merge = items().find((item) => item.getAttribute("data-kind") === "merge");
    if (merge === undefined) throw new Error("no merge item");
    expect(merge).toHaveTextContent("1 layer can merge now");
    expect(merge).toHaveTextContent("WU-002");
    expect(within(merge).queryByRole("link")).toBeNull();
    expect(merge).toHaveTextContent(NO_VALID_PR_URL_TEXT);
    expect(document.querySelector('a[href^="javascript"]')).toBeNull();
  });

  it("opens the first layer whose URL passes the check, and names the layer with no valid URL", () => {
    const record = urgentV3Record();
    const first = record.stacks[0]?.layers[0];
    if (first === undefined || first.pr === null) throw new Error("no layer WU-002");
    first.pr = { number: 412, url: "javascript:alert(1)" };
    render(
      <NeedsYouStrip view={viewOf({ ...record, host: { ...record.host, run_seen_at: NOW } })} />,
    );
    expect(
      screen.getByRole("link", { name: "Merge WU-006 on GitHub, opens in the browser" }),
    ).toHaveAttribute("href", "https://github.com/demo/demo/pull/420");
    // The layer whose URL fails the check has no button, so the item says so.
    const merge = items().find((item) => item.getAttribute("data-kind") === "merge");
    if (merge === undefined) throw new Error("no merge item");
    expect(within(merge).getByTestId("merge-no-url")).toHaveTextContent(
      `WU-002: ${NO_VALID_PR_URL_TEXT}`,
    );
  });
});

describe("DCB-TC-100 the strip shows the stopped host from the clock of the view", () => {
  it("dcb_tc_100_counts_on_from_the_now_of_the_view_and_adds_the_stopped_host_with_no_new_read", () => {
    vi.useFakeTimers({ now: Date.parse(NOW) });
    const record = deliveryV3Record();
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
    const record = deliveryV3Record();
    const beat = { ...record, host: { ...record.host, run_seen_at: NOW } };
    render(<NeedsYouStrip view={viewOf(beat)} countOn={false} />);
    act(() => vi.advanceTimersByTime(600_000));
    expect(items().map((item) => item.getAttribute("data-kind"))).not.toContain("stopped");
  });
});

describe("DCB-TC-021 each state has a text that names it, with each color set to gray", () => {
  // A record with each layer state, each wait reason and a stopped host.
  function everyStateRecord(seenAt = "2026-12-15T09:50:00.000Z"): DeliveryV3Record {
    const reasons = [...V3_WAIT_REASONS];
    const layers = V3_LAYER_STATES.filter((state) => state !== "merged").map((state, index) =>
      v3Layer(`WU-S${index}`, state, {
        wait: { reason: reasons.shift() ?? "dependency", since: NOW, on: [] },
      }),
    );
    const waiting = reasons.map((reason, index) =>
      v3Layer(`WU-R${index}`, "open", { wait: { reason, since: NOW, on: [] } }),
    );
    const record = deliveryV3Record();
    return {
      ...record,
      host: { ...record.host, run_seen_at: seenAt },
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
  function grayTab(record = everyStateRecord()): HTMLElement {
    renderWithProviders(<V3DeliveryTab view={viewOf(record)} projectId="demo" benchId={4} />);
    for (const element of document.querySelectorAll("[class]")) element.removeAttribute("class");
    return document.body;
  }

  it("dcb_tc_021_names_each_layer_state_each_wait_reason_each_strip_item_and_the_state_of_the_line_in_text", () => {
    const tab = grayTab();
    // Each layer state reads as text on its layer.
    for (const state of V3_LAYER_STATES.filter((each) => each !== "merged")) {
      const layer = within(tab)
        .getAllByTestId("stack-layer")
        .find((each) => each.dataset.state === state);
      expect(layer, state).toBeDefined();
      expect(within(layer as HTMLElement).getByTestId("layer-state"), state).toHaveTextContent(
        state,
      );
    }
    // The merged layer reads as text on the trunk.
    expect(within(tab).getByTestId("board-trunk")).toHaveTextContent("merged");
    expect(within(tab).getByTestId("board-trunk")).toHaveTextContent("WU-M");
    // Each wait reason reads as text on its layer.
    const line = within(tab).getByRole("region", { name: "Main session" });
    for (const reason of V3_WAIT_REASONS) {
      const wait = within(tab)
        .getAllByTestId("layer-wait")
        .find((each) => each.dataset.reason === reason);
      expect(wait, reason).toHaveTextContent(WAIT_REASON_TEXT[reason]);
    }
    // The stopped host reads as text on the line and in the strip.
    expect(within(line).getByTestId("session-state")).toHaveTextContent("Stopped");
    expect(within(tab).getByTestId("v3-header-phase")).toHaveTextContent("host stopped");
    const strip = within(tab).getByRole("region", { name: "Needs you" });
    for (const item of within(strip).getAllByTestId("needs-you-item")) {
      const kind = item.getAttribute("data-kind");
      expect(kind).not.toBeNull();
      expect(item.textContent?.length, kind ?? "").toBeGreaterThan(0);
    }
    expect(strip).toHaveTextContent("The host session stopped");
    expect(strip).toHaveTextContent("can merge now");
    expect(strip).toHaveTextContent("decision waits for you");
  });

  it("dcb_tc_021_names_each_wait_reason_on_the_line_of_a_host_that_runs", () => {
    // A stopped host shows no wait of the kernel, so the host beats here.
    const tab = grayTab(everyStateRecord(NOW));
    const line = within(tab).getByRole("region", { name: "Main session" });
    for (const reason of V3_WAIT_REASONS) {
      expect(line, reason).toHaveTextContent(WAIT_REASON_TEXT[reason]);
    }
  });
});

describe("the nothing screen", () => {
  it("says that nothing needs the operator, and what the delivery does", () => {
    renderWithProviders(screenTab("nothing"));
    expect(screen.getByTestId("needs-you-nothing")).toHaveTextContent(/^Nothing needs you$/);
    expect(screen.getByTestId("needs-you-nothing-note")).toHaveTextContent(
      "2 agents work, 2 layers wait for checks",
    );
    expect(items()).toHaveLength(0);
    // It holds no part of the no-delivery or the version screen.
    expect(screen.queryByTestId("delivery-none")).toBeNull();
    expect(screen.queryByTestId("delivery-version-message")).toBeNull();
  });
});
