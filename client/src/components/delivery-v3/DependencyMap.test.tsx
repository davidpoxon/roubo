// The dependency map of the v3 Delivery tab (DCB-WU-020): the link of the
// header opens it, each stack has a lane, a selected unit shows its path in
// text and the button "Merge on GitHub" when its layer can merge
// (DCB-TC-033, DCB-TC-034, DCB-TC-035, DCB-TC-036, DCB-TC-124). The journey
// in the built app is e2e/e2e-flow/delivery-v3-map.spec.ts.
import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { SELECT_A_UNIT_TEXT } from "@roubo/shared/delivery-v3/selectors/map";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { renderWithProviders } from "../../test/renderWithProviders";
import DependencyMap from "./DependencyMap";
import { DeliveryViewTab } from "./DeliveryTabSwitch";
import { screenFixtureBench } from "./screen-fixture-bench";
import { shownRegions } from "../../test/regions";
import { deliveryV3Record } from "../../../../shared/test/delivery";
import { v3RecordOfUnits, type V3UnitSpec, screenView } from "../../../../shared/test/delivery-v3";
import { v3View, unitElement } from "../../test/delivery-v3";

const NOW = "2026-12-15T09:40:00Z";

const PR = (number: number) => ({ number, url: `https://github.com/demo/roubo/pull/${number}` });

// WU-005 waits for WU-002 of another stack, and WU-002 can merge.
function tc033Record(): DeliveryV3Record {
  return v3RecordOfUnits([
    { id: "WU-001", stack: "s1", state: "merged" },
    { id: "WU-002", stack: "s1", needs: ["WU-001"], state: "ready", layer: { pr: PR(412) } },
    { id: "WU-003", stack: "s1", needs: ["WU-002"] },
    { id: "WU-004", stack: "s2", needs: ["WU-001"], state: "merged" },
    {
      id: "WU-005",
      stack: "s2",
      needs: ["WU-004", "WU-002"],
      state: "open",
      layer: { wait: { reason: "dependency", since: "2026-12-15T09:30:00Z", on: ["WU-002"] } },
    },
    { id: "WU-006", stack: "s3", needs: ["WU-001"], state: "published", layer: { pr: PR(420) } },
  ]);
}

const mapTab = (view: DeliveryV3View) => (
  <DeliveryViewTab view={view} bench={screenFixtureBench(undefined)} />
);
const mapNode = (unit: string) => unitElement(unit, "map-node");
const bar = () => screen.getByTestId("map-bar");

/**
 * 50 units in 10 stacks of 5. In each stack the first unit is merged or ready
 * on the trunk, the second is published and each other unit is planned. Each
 * third stack starts on the second unit of the stack before it.
 */
function fiftyUnitRecord(): DeliveryV3Record {
  const id = (n: number) => `WU-${String(n + 1).padStart(3, "0")}`;
  const units = Array.from({ length: 50 }, (_, n): V3UnitSpec => {
    const [stack, index] = [Math.floor(n / 5), n % 5];
    if (index > 1) {
      return { id: id(n), stack: `s${stack + 1}`, needs: [id(n - 1)], layer: { base: id(n - 1) } };
    }
    const first = stack % 2 === 0 ? "merged" : "ready";
    const below = index === 1 ? [id(n - 1)] : stack > 0 && stack % 3 === 0 ? [id(n - 4)] : [];
    return {
      id: id(n),
      stack: `s${stack + 1}`,
      needs: below,
      state: index === 0 ? first : "published",
      layer: { pr: PR(400 + n), checks: "passed" },
    };
  });
  return v3RecordOfUnits(units);
}

// The fake opener of outside links: each press of a link records its URL and
// opens nothing.
let opened: string[] = [];
function fakeOpener(event: MouseEvent): void {
  const link = (event.target as Element | null)?.closest("a[href]");
  if (link === null || link === undefined) return;
  event.preventDefault();
  opened.push(link.getAttribute("href") ?? "");
}

beforeEach(() => {
  opened = [];
  document.addEventListener("click", fakeOpener);
});

afterEach(() => {
  document.removeEventListener("click", fakeOpener);
});

describe("DCB-TC-033: find on the map why a unit waits, and merge from it on the forge", () => {
  it("test_dcb_tc_033_the_link_of_the_header_opens_the_map_with_a_lane_for_each_stack", async () => {
    renderWithProviders(mapTab(v3View(tc033Record())));
    await userEvent.click(screen.getByRole("button", { name: "Dependencies" }));
    const map = screen.getByRole("region", { name: "Dependencies" });
    expect(map).toHaveAttribute("data-region", "map");
    // The map takes the place of the strip, the board and the rail.
    for (const part of ["needs-you", "stack-board", "rail"]) {
      expect(shownRegions()).not.toContain(part);
    }
    expect(
      within(map)
        .getAllByTestId("map-lane")
        .map((lane) => lane.getAttribute("data-lane")),
    ).toEqual(["s1", "s2", "s3"]);
    // The work goes from left to right: each unit stands right of each unit
    // it needs.
    const left = (unit: string) => Number.parseFloat(mapNode(unit).style.left);
    expect(left("WU-002")).toBeGreaterThan(left("WU-001"));
    expect(left("WU-005")).toBeGreaterThan(left("WU-002"));
    expect(screen.getByTestId("map-bar")).toHaveTextContent(
      "Select a unit to see what it needs and what needs it.",
    );
  });

  it("test_dcb_tc_033_select_wu_005_marks_its_path_and_names_wu_002_as_a_unit_it_needs", async () => {
    renderWithProviders(mapTab(v3View(tc033Record())));
    await userEvent.click(screen.getByRole("button", { name: "Dependencies" }));
    await userEvent.click(mapNode("WU-005"));
    expect(mapNode("WU-005")).toHaveAttribute("aria-pressed", "true");
    expect(mapNode("WU-002")).toHaveAttribute("data-path", "true");
    expect(mapNode("WU-006")).toHaveAttribute("data-path", "false");
    const hot = screen
      .getAllByTestId("map-edge")
      .filter((edge) => edge.getAttribute("data-path") === "true")
      .map((edge) => `${edge.getAttribute("data-from")}>${edge.getAttribute("data-to")}`);
    expect(hot.sort()).toEqual(
      ["WU-001>WU-002", "WU-001>WU-004", "WU-002>WU-005", "WU-004>WU-005"].sort(),
    );
    const needs = within(bar()).getByRole("list", { name: "Units that WU-005 needs" });
    expect(
      within(needs)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["WU-002"]);
    expect(within(bar()).queryByRole("link")).toBeNull();
    expect(within(bar()).getByTestId("map-cannot")).toHaveTextContent(
      "WU-005 cannot merge now: it waits for WU-002.",
    );
  });

  it("test_dcb_tc_033_select_wu_002_names_wu_005_and_its_button_opens_the_pull_request", async () => {
    renderWithProviders(mapTab(v3View(tc033Record())));
    await userEvent.click(screen.getByRole("button", { name: "Dependencies" }));
    await userEvent.click(mapNode("WU-002"));
    const neededBy = within(bar()).getByRole("list", { name: "Units that need WU-002" });
    expect(
      within(neededBy)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["WU-003, ", "WU-005"]);
    expect(within(bar()).getByTestId("map-needed-by-count")).toHaveTextContent(
      "2 units, 1 in other stacks",
    );
    const button = within(bar()).getByRole("link", {
      name: "Merge on GitHub: WU-002, opens in the browser",
    });
    expect(button).toHaveTextContent("Merge on GitHub");
    expect(button).toHaveAttribute("rel", "noopener noreferrer");
    expect(within(bar()).getByTestId("map-merge-note")).toHaveTextContent(
      "Merge one layer at a time. The kernel moves each layer above.",
    );
    await userEvent.click(button);
    expect(opened).toEqual(["https://github.com/demo/roubo/pull/412"]);
  });
});

describe("DCB-TC-198: clear the selection of the map", () => {
  function selectedUnits(): (string | null)[] {
    return screen
      .getAllByRole("button", { pressed: true })
      .map((button) => button.getAttribute("data-unit"));
  }

  it.each([
    ["a press on the selected unit", () => mapNode("WU-003")],
    [
      "a press on the empty ground",
      () => screen.getByRole("group", { name: "Map of the dependencies" }),
    ],
  ])("%s marks no path and says to select a unit", async (_name, target) => {
    renderWithProviders(<DependencyMap record={deliveryV3Record()} now={NOW} onBack={() => {}} />);
    await userEvent.click(mapNode("WU-003"));
    expect(selectedUnits()).toEqual(["WU-003"]);
    await userEvent.click(target());
    expect(screen.queryAllByRole("button", { pressed: true })).toEqual([]);
    for (const edge of screen.getAllByTestId("map-edge")) {
      expect(edge).toHaveAttribute("data-path", "false");
    }
    expect(within(bar()).getByText(SELECT_A_UNIT_TEXT)).toBeInTheDocument();
  });

  it("clears the selection on Escape, and the map stays open", async () => {
    const onBack = vi.fn();
    renderWithProviders(<DependencyMap record={deliveryV3Record()} now={NOW} onBack={onBack} />);
    await userEvent.click(mapNode("WU-003"));
    await userEvent.keyboard("{Escape}");
    expect(screen.queryAllByRole("button", { pressed: true })).toEqual([]);
    expect(onBack).not.toHaveBeenCalled();
  });

  it("closes the map on Escape after a press on the empty ground", async () => {
    const onBack = vi.fn();
    renderWithProviders(<DependencyMap record={deliveryV3Record()} now={NOW} onBack={onBack} />);
    await userEvent.click(mapNode("WU-003"));
    await userEvent.click(screen.getByRole("group", { name: "Map of the dependencies" }));
    expect(mapNode("WU-003")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("keeps the selection on a press on the bar under the map", async () => {
    renderWithProviders(<DependencyMap record={deliveryV3Record()} now={NOW} onBack={() => {}} />);
    await userEvent.click(mapNode("WU-003"));
    await userEvent.click(bar());
    expect(selectedUnits()).toEqual(["WU-003"]);
  });
});

describe("the map before the confirmation of the plan", () => {
  // The map hides the plan, so the class `hidden` of its wrapper is what
  // jsdom can read of it.
  const planHidden = () => screen.getByTestId("plan-confirmation").closest(".hidden") !== null;

  it("opens the map from the header in place of the plan, and keeps the edits of the plan", async () => {
    const view = screenView("plan");
    renderWithProviders(mapTab(view));
    expect(planHidden()).toBe(false);
    await userEvent.selectOptions(screen.getByLabelText("Model of WU-003"), "model-b");
    await userEvent.clear(screen.getByLabelText("Soft budget in USD"));
    await userEvent.type(screen.getByLabelText("Soft budget in USD"), "60");
    await userEvent.click(screen.getByRole("button", { name: "Dependencies" }));
    expect(planHidden()).toBe(true);
    expect(screen.getAllByTestId("map-lane").length).toBeGreaterThan(0);
    expect(screen.getByTestId("map-back")).toHaveTextContent("Back to the plan");
    await userEvent.click(screen.getByTestId("map-back"));
    expect(screen.queryByTestId("map-lane")).toBeNull();
    expect(planHidden()).toBe(false);
    expect(screen.getByLabelText<HTMLSelectElement>("Model of WU-003").value).toBe("model-b");
    expect(screen.getByLabelText<HTMLInputElement>("Soft budget in USD").value).toBe("60");
  });

  it("keeps the edits of the plan while the steer screen is open in its place", async () => {
    renderWithProviders(mapTab(screenView("plan")));
    await userEvent.selectOptions(screen.getByLabelText("Model of WU-003"), "model-b");
    await userEvent.clear(screen.getByLabelText("Soft budget in USD"));
    await userEvent.type(screen.getByLabelText("Soft budget in USD"), "60");
    await userEvent.click(screen.getByRole("button", { name: "Steer and control" }));
    expect(planHidden()).toBe(true);
    expect(screen.getByTestId("lifecycle-bar")).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("v3-steer-back"));
    expect(planHidden()).toBe(false);
    expect(screen.getByLabelText<HTMLSelectElement>("Model of WU-003").value).toBe("model-b");
    expect(screen.getByLabelText<HTMLInputElement>("Soft budget in USD").value).toBe("60");
  });

  it("shows the change of a plan that changed while the map was open", async () => {
    const view = screenView("plan");
    const { rerender } = renderWithProviders(mapTab(view));
    expect(screen.queryByTestId("plan-changed-note")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Dependencies" }));
    const record = view.record;
    const changed: DeliveryV3View = {
      ...view,
      record: {
        ...record,
        plan: {
          ...record.plan,
          hash: "plan-a2",
          roles: { ...record.plan.roles, coder: { model: "model-b", effort: "medium" } },
        },
      },
    };
    rerender(mapTab(changed));
    await userEvent.click(screen.getByTestId("map-back"));
    expect(screen.getByTestId("plan-changed-note")).toBeInTheDocument();
  });
});

describe("DCB-TC-034: fold a run of planned units into one node", () => {
  // Stack s2 has four planned units in a row, with no dependency on another
  // stack. Stack s3 has three planned units, and the second one needs a unit
  // of stack s1.
  function tc034Record(): DeliveryV3Record {
    return v3RecordOfUnits([
      { id: "WU-001", stack: "s1", state: "ready", layer: { pr: PR(401) } },
      { id: "WU-010", stack: "s2" },
      { id: "WU-011", stack: "s2", needs: ["WU-010"] },
      { id: "WU-012", stack: "s2", needs: ["WU-011"] },
      { id: "WU-013", stack: "s2", needs: ["WU-012"] },
      { id: "WU-020", stack: "s3" },
      { id: "WU-021", stack: "s3", needs: ["WU-020", "WU-001"] },
      { id: "WU-022", stack: "s3", needs: ["WU-021"] },
    ]);
  }

  // The record once the kernel starts WU-010, the first unit of the run of s2.
  function startWu010(record: DeliveryV3Record): DeliveryV3Record {
    return {
      ...record,
      stacks: record.stacks.map((stack) =>
        stack.id === "s2"
          ? {
              ...stack,
              layers: stack.layers.map((layer) =>
                layer.unit === "WU-010" ? { ...layer, state: "open" as const } : layer,
              ),
            }
          : stack,
      ),
    };
  }

  it("test_dcb_tc_034_stack_s2_shows_one_node_for_its_four_planned_units_and_s3_keeps_its_second_unit", async () => {
    const user = userEvent.setup({ document });
    renderWithProviders(<DependencyMap record={tc034Record()} now={NOW} onBack={() => {}} />);
    const s2 = screen.getAllByTestId("map-fold");
    expect(s2).toHaveLength(1);
    expect(s2[0]).toHaveAttribute("data-units", "WU-010 WU-011 WU-012 WU-013");
    expect(s2[0]).toHaveTextContent("WU-010 to WU-013");
    expect(s2[0]).toHaveTextContent("4 planned units");
    expect(s2[0]).toHaveAttribute("aria-expanded", "false");
    for (const unit of ["WU-010", "WU-011", "WU-012", "WU-013"]) {
      expect(document.querySelector(`[data-testid="map-node"][data-unit="${unit}"]`)).toBeNull();
    }
    expect(mapNode("WU-021")).toBeInTheDocument();
    expect(mapNode("WU-020")).toBeInTheDocument();
    expect(mapNode("WU-022")).toBeInTheDocument();

    // The fold opens to each unit of its run, and folds again.
    await user.click(s2[0] as HTMLElement);
    expect(screen.queryByTestId("map-fold")).toBeNull();
    expect(mapNode("WU-012")).toBeInTheDocument();
    expect(mapNode("WU-010")).toHaveFocus();
    await user.click(screen.getByTestId("map-fold-close"));
    expect(screen.getAllByTestId("map-fold")).toHaveLength(1);
  });

  it("test_dcb_tc_034_an_open_fold_stays_open_when_the_kernel_starts_its_first_unit", async () => {
    const user = userEvent.setup({ document });
    const record = tc034Record();
    const { rerender } = renderWithProviders(
      <DependencyMap record={record} now={NOW} onBack={() => {}} />,
    );
    await user.click(screen.getByTestId("map-fold"));
    expect(mapNode("WU-012")).toBeInTheDocument();
    await user.click(mapNode("WU-012"));
    expect(mapNode("WU-012")).toHaveFocus();
    // WU-010 starts: the run left is WU-011 to WU-013, a fold with a new id.
    rerender(<DependencyMap record={startWu010(record)} now={NOW} onBack={() => {}} />);
    expect(screen.queryByTestId("map-fold")).toBeNull();
    for (const unit of ["WU-010", "WU-011", "WU-012", "WU-013"]) {
      expect(mapNode(unit)).toBeInTheDocument();
    }
    expect(mapNode("WU-012")).toHaveFocus();
  });

  it("test_dcb_tc_034_a_closed_fold_with_the_focus_keeps_it_when_the_kernel_starts_its_first_unit", () => {
    const record = tc034Record();
    const { rerender } = renderWithProviders(
      <DependencyMap record={record} now={NOW} onBack={() => {}} />,
    );
    act(() => screen.getByTestId("map-fold").focus());
    expect(screen.getByTestId("map-fold")).toHaveAttribute("data-fold", "fold:WU-010");
    rerender(<DependencyMap record={startWu010(record)} now={NOW} onBack={() => {}} />);
    const fold = screen.getByTestId("map-fold");
    expect(fold).toHaveAttribute("data-fold", "fold:WU-011");
    expect(fold).toHaveFocus();
    expect(fold).toHaveAttribute("tabindex", "0");
  });
});

describe("DCB-TC-035: offer no merge on the map for a layer that cannot merge", () => {
  it("test_dcb_tc_035_wu_003_ready_on_a_layer_that_is_not_merged_offers_no_button_and_says_why", async () => {
    // In the record fixture, WU-003 is ready on the layer of WU-002.
    renderWithProviders(mapTab(v3View(deliveryV3Record())));
    await userEvent.click(screen.getByRole("button", { name: "Dependencies" }));
    await userEvent.click(mapNode("WU-003"));
    expect(mapNode("WU-003")).toHaveAttribute("data-state", "ready");
    expect(within(bar()).queryByRole("link")).toBeNull();
    expect(within(bar()).queryByText("Merge on GitHub")).toBeNull();
    expect(within(bar()).getByTestId("map-cannot")).toHaveTextContent(
      "WU-003 cannot merge now: WU-002 must merge first.",
    );
  });
});

describe("DCB-TC-036: use the map with the keyboard and read its path as text", () => {
  it("test_dcb_tc_036_opens_a_fold_with_enter_and_folds_it_again_with_the_focus_on_the_fold", async () => {
    const user = userEvent.setup({ document });
    const record = v3RecordOfUnits([
      { id: "WU-001", stack: "s1", state: "ready", layer: { pr: PR(401) } },
      { id: "WU-010", stack: "s2" },
      { id: "WU-011", stack: "s2", needs: ["WU-010"] },
      { id: "WU-012", stack: "s2", needs: ["WU-011"] },
    ]);
    renderWithProviders(<DependencyMap record={record} now={NOW} onBack={() => {}} />);
    act(() => screen.getByTestId("map-fold").focus());
    await user.keyboard("{Enter}");
    expect(mapNode("WU-010")).toHaveFocus();
    expect(mapNode("WU-012")).toBeInTheDocument();
    // The button Fold of the lane comes before the units in the order of Tab.
    await user.keyboard("{Shift>}{Tab}{/Shift}");
    expect(screen.getByTestId("map-fold-close")).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.queryByTestId("map-fold-close")).toBeNull();
    expect(screen.getByTestId("map-fold")).toHaveFocus();
  });

  it("test_dcb_tc_036_the_live_region_is_there_before_the_first_selection", async () => {
    const user = userEvent.setup({ document });
    renderWithProviders(<DependencyMap record={deliveryV3Record()} now={NOW} onBack={() => {}} />);
    const live = screen.getByTestId("map-bar-live");
    expect(live).toHaveAttribute("aria-live", "polite");
    expect(live).toHaveTextContent("");
    await user.click(mapNode("WU-003"));
    expect(screen.getByTestId("map-bar-live")).toBe(live);
    expect(live).toHaveTextContent("WU-003 needs");
  });

  it("test_dcb_tc_036_goes_to_a_unit_selects_it_and_closes_the_map_with_the_keyboard_only", async () => {
    const user = userEvent.setup({ document });
    const record = fiftyUnitRecord();
    renderWithProviders(mapTab(v3View(record)));
    const link = screen.getByRole("button", { name: "Dependencies" });
    act(() => link.focus());
    await user.keyboard("{Enter}");
    const canvas = screen.getByRole("group", { name: "Map of the dependencies" });

    // The map is one stop of the Tab key: the first node.
    for (let press = 0; press < 20 && !canvas.contains(document.activeElement); press += 1) {
      await user.tab();
    }
    expect(mapNode("WU-001")).toHaveFocus();
    expect(mapNode("WU-001").className).toContain("focus-visible:ring-2");
    // The arrow keys go from node to node, and each node they reach has the
    // focus and the stop of the Tab key.
    await user.keyboard("{ArrowRight}");
    expect(mapNode("WU-002")).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    const focused = document.activeElement as HTMLElement;
    expect(focused.getAttribute("data-testid")).toMatch(/^map-(node|fold)$/);
    expect(focused).toHaveAttribute("tabindex", "0");
    await user.keyboard("{Home}");
    expect(mapNode("WU-001")).toHaveFocus();

    // Go to WU-016 and select it with Enter: the bar names each unit it needs
    // (WU-012 of the stack before) and each unit that needs it.
    act(() => mapNode("WU-016").focus());
    await user.keyboard("{Enter}");
    expect(mapNode("WU-016")).toHaveAttribute("aria-pressed", "true");
    expect(bar()).toHaveAttribute("data-unit", "WU-016");
    const needs = within(bar()).getByRole("list", { name: "Units that WU-016 needs" });
    expect(
      within(needs)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["WU-012"]);
    const neededBy = within(bar()).getByRole("list", { name: "Units that need WU-016" });
    expect(
      within(neededBy)
        .getAllByRole("listitem")
        .map((item) => item.textContent?.replace(", ", "")),
    ).toEqual(["WU-017", "WU-018", "WU-019", "WU-020"]);
    expect(within(bar()).getByTestId("map-needed-by-count")).toHaveTextContent(
      "4 units, all in s4",
    );

    // Escape clears the selection, and the map stays open with its focus. The
    // next one closes the map, and the focus goes back to the link.
    await user.keyboard("{Escape}");
    expect(mapNode("WU-016")).toHaveAttribute("aria-pressed", "false");
    expect(mapNode("WU-016")).toHaveFocus();
    expect(bar()).not.toHaveAttribute("data-unit");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("region", { name: "Dependencies" })).toBeNull();
    expect(screen.getByRole("button", { name: "Dependencies" })).toHaveFocus();
  });

  it("test_dcb_tc_036_back_to_the_board_puts_the_focus_back_on_the_link", async () => {
    const user = userEvent.setup({ document });
    renderWithProviders(mapTab(v3View(deliveryV3Record())));
    await user.click(screen.getByRole("button", { name: "Dependencies" }));
    await user.click(screen.getByRole("button", { name: "Back to the board" }));
    expect(screen.getByTestId("stack-board-scroll")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Dependencies" })).toHaveFocus();
  });
});

describe("DCB-TC-124: show the button in the board, the strip, the prompt at the open cap and the map", () => {
  it("test_dcb_tc_124_each_button_opens_the_pull_request_of_its_layer", async () => {
    // The ready-cap screen: the open cap is 5, five layers are open, and
    // WU-002 and WU-004 are ready on the trunk with a valid pr.url.
    const view = screenView("ready-cap");
    const record: DeliveryV3Record = {
      ...view.record,
      open: { ...view.record.open, prompt: true },
    };
    renderWithProviders(mapTab({ ...view, record }));
    const label = (unit: string) => `Merge on GitHub: ${unit}, opens in the browser`;
    const wu002 = "https://github.com/demo/demo/pull/412";
    const wu004 = "https://github.com/demo/demo/pull/417";

    // The board has one button on WU-002 and one on WU-004.
    const board = screen.getByRole("region", { name: "Stacks" });
    expect(within(board).getAllByRole("link", { name: label("WU-002") })).toHaveLength(1);
    expect(within(board).getAllByRole("link", { name: label("WU-004") })).toHaveLength(1);
    // The first strip item for the layers that can merge has the button of
    // WU-002, the lowest layer. At the open cap, that item is the prompt,
    // which names each ready layer once.
    const strip = screen.getByRole("region", { name: "Needs you" });
    const firstMergeItem = within(strip)
      .getAllByTestId("needs-you-item")
      .find((item) => within(item).queryAllByTestId("merge-button").length > 0);
    if (firstMergeItem === undefined) throw new Error("no strip item with a merge");
    const stripButton = within(firstMergeItem).getAllByTestId("merge-button")[0];
    // In the strip the button names its unit in its text.
    const stripLabel = "Merge WU-002 on GitHub, opens in the browser";
    expect(stripButton).toHaveAccessibleName(stripLabel);
    // The prompt has one button for WU-002 and one for WU-004.
    const prompt = within(strip).getByTestId("open-cap-prompt");
    expect(within(prompt).getAllByRole("link", { name: stripLabel })).toHaveLength(1);
    expect(
      within(prompt).getAllByRole("link", {
        name: "WU-004: merge on GitHub, opens in the browser",
      }),
    ).toHaveLength(1);

    await userEvent.click(within(board).getByRole("link", { name: label("WU-002") }));
    await userEvent.click(stripButton as HTMLElement);
    await userEvent.click(within(prompt).getByRole("link", { name: stripLabel }));

    // The map: select WU-004, and its button shows in the bar.
    await userEvent.click(screen.getByRole("button", { name: "Dependencies" }));
    await userEvent.click(mapNode("WU-004"));
    const mapButton = within(bar()).getByRole("link", { name: label("WU-004") });
    await userEvent.click(mapButton);

    expect(opened.filter((url) => url === wu002)).toHaveLength(3);
    expect(opened.filter((url) => url === wu004)).toHaveLength(1);
    expect(opened).toHaveLength(4);
  });
});

describe("the map screen fixture", () => {
  it("dcb_tc_037_the_map_shows_the_42_items_of_the_dense_fixture_and_its_longest_label_in_full", async () => {
    const user = userEvent.setup({ document });
    const view = screenView("map");
    const longest = view.record.plan.units
      .map((unit) => unit.title)
      .reduce((a, b) => (b.length > a.length ? b : a), "");
    renderWithProviders(
      <DependencyMap
        record={view.record}
        now={view.now}
        forgeOrigin={view.forgeOrigin}
        initialUnit="WU-004"
        onBack={() => {}}
      />,
    );
    // Each of the 42 items shows, or shows once its fold opens.
    for (const fold of screen.getAllByTestId("map-fold")) await user.click(fold);
    expect(screen.queryAllByTestId("map-fold")).toHaveLength(0);
    expect(screen.getAllByTestId("map-node")).toHaveLength(42);
    // A label cut short keeps its full text available.
    const long = screen
      .getAllByTestId("map-node")
      .find((element) => element.getAttribute("title") === longest);
    expect(long).toBeDefined();
    expect(within(long as HTMLElement).getByTestId("map-node-title")).toHaveTextContent(longest);
    // The map opens on WU-004, with its button.
    expect(bar()).toHaveAttribute("data-unit", "WU-004");
    expect(within(bar()).getByRole("link")).toHaveAccessibleName(
      "Merge on GitHub: WU-004, opens in the browser",
    );
  });
});
