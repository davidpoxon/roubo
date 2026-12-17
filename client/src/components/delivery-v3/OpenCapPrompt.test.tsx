// @vitest-environment jsdom
// The prompt at the open cap (DCB-WU-016): the strip has one button for each
// ready layer, from the lowest layer up, and the header counts the open
// layers against the cap (DCB-TC-015, DCB-TC-016). The `ready-cap` screen
// opens from its fixture file.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { DeliveryV3Layer, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { parseScreenFixture, screenFixtureView } from "@roubo/shared/delivery-v3/screen-fixture";
import {
  NO_READY_LAYER_TEXT,
  type OpenCapPrompt as OpenCapPromptModel,
} from "@roubo/shared/delivery-v3/selectors/open-cap";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { renderWithProviders } from "../../test/renderWithProviders";
import { DeliveryViewTab } from "./DeliveryTabSwitch";
import OpenCapPrompt from "./OpenCapPrompt";
import { screenFixtureBench } from "./screen-fixture-bench";

const here = path.dirname(fileURLToPath(import.meta.url));
const SCREENS = path.resolve(here, "../../../../shared/delivery-v3/fixtures/screens");

function readyCapFixture() {
  const parsed = parseScreenFixture(
    JSON.parse(fs.readFileSync(path.join(SCREENS, "ready-cap.json"), "utf8")),
  );
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.fixture;
}

function readyCapView(): DeliveryV3View {
  const view = screenFixtureView(readyCapFixture());
  if (view.contract !== "v3") throw new Error("not a v3 view");
  return view;
}

function withRecord(view: DeliveryV3View, record: DeliveryV3Record): DeliveryV3View {
  return { ...view, record };
}

function renderTab(view: DeliveryV3View) {
  return renderWithProviders(
    <DeliveryViewTab view={view} bench={screenFixtureBench(readyCapFixture())} />,
  );
}

function strip(): HTMLElement {
  return screen.getByRole("region", { name: "Needs you" });
}

// The ready layers that the prompt names, from the lowest layer up.
function promptLayers(): string[] {
  const units = within(strip()).getByTestId("open-cap-prompt").getAttribute("data-units") ?? "";
  return units === "" ? [] : units.split(" ");
}

function capItem(): HTMLElement {
  const item = within(strip())
    .getAllByTestId("needs-you-item")
    .find((element) => element.getAttribute("data-kind") === "cap");
  if (item === undefined) throw new Error("no cap item in the strip");
  return item;
}

function layer(unit: string, state: DeliveryV3Layer["state"], base: string | null) {
  const number = 400 + Number(unit.slice(3));
  return {
    unit,
    base,
    state,
    pr: { number, url: `https://github.com/demo/demo/pull/${number}` },
    head: null,
    checks: "passed" as const,
    wait: null,
    forge: null,
    owed: null,
  };
}

/** The ready-cap record after the merge of WU-002 on the forge. */
function afterMergeOfWu002(record: DeliveryV3Record): DeliveryV3Record {
  return {
    ...record,
    stacks: record.stacks.map((stack) => ({
      ...stack,
      layers: stack.layers.map((entry) =>
        entry.unit === "WU-002" ? { ...entry, state: "merged" as const, wait: null } : entry,
      ),
    })),
    units: record.units.map((unit) =>
      unit.id === "WU-002" ? { ...unit, status: "merged" as const } : unit,
    ),
    open: {
      count: 4,
      cap: 5,
      units: ["WU-003", "WU-004", "WU-005", "WU-006"],
      ready_units: ["WU-004"],
    },
  };
}

describe("DCB-TC-015 the prompt at the open cap of five", () => {
  it("test_dcb_tc_015_the_ready_cap_screen_shows_the_prompt_and_5_of_5_open_2_ready", () => {
    const { container } = renderTab(readyCapView());
    expect(
      [...container.querySelectorAll("[data-region]")].map((element) =>
        element.getAttribute("data-region"),
      ),
    ).toEqual(["header", "main-session", "needs-you", "stack-board", "rail"]);
    expect(screen.getByTestId("v3-header-open")).toHaveTextContent("5 of 5 open · 2 ready");

    const prompt = within(strip()).getByTestId("open-cap-prompt");
    expect(within(capItem()).getByTestId("needs-you-title")).toHaveTextContent(
      "The open cap is reached: 5 of 5 layers are open",
    );
    // The item names the unit that the cap holds, and how to merge.
    expect(capItem()).toHaveTextContent(
      "No new unit starts until a layer merges. The cap holds WU-008.",
    );
    expect(within(capItem()).getByTestId("merge-note")).toHaveTextContent(
      "Merge one layer at a time. The kernel moves each layer above.",
    );
    // Each layer of open.ready, from the lowest layer up.
    expect(promptLayers()).toEqual(["WU-002", "WU-004"]);
    const links = within(prompt).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("aria-label"))).toEqual([
      "Merge WU-002 on GitHub, opens in the browser",
      "WU-004: merge on GitHub, opens in the browser",
    ]);
    expect(links.map((link) => link.textContent)).toEqual(["Merge WU-002 on GitHub↗", "WU-004↗"]);
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "https://github.com/demo/demo/pull/412",
      "https://github.com/demo/demo/pull/417",
    ]);
    // The strip keeps one primary button: the first layer of the prompt.
    expect(links.map((link) => link.getAttribute("data-variant"))).toEqual([
      "primary",
      "secondary",
    ]);
    // The prompt offers each merge, so no merge item repeats it.
    expect(
      within(strip())
        .getAllByTestId("needs-you-item")
        .map((item) => item.getAttribute("data-kind")),
    ).toEqual(["cap", "decision"]);
    expect(within(strip()).getAllByTestId("merge-button")).toHaveLength(2);
  });

  it("test_dcb_tc_015_after_a_merge_on_the_forge_the_strip_shows_no_prompt_and_4_of_5_open", () => {
    const view = readyCapView();
    const { rerender } = renderTab(view);
    expect(within(strip()).getByTestId("open-cap-prompt")).toBeInTheDocument();

    rerender(
      <DeliveryViewTab
        view={withRecord(view, afterMergeOfWu002(view.record))}
        bench={screenFixtureBench(readyCapFixture())}
      />,
    );
    expect(within(strip()).queryByTestId("open-cap-prompt")).toBeNull();
    expect(screen.getByTestId("v3-header-open")).toHaveTextContent("4 of 5 open");
    // WU-004 keeps its merge item.
    expect(
      within(strip()).getByRole("link", { name: "Merge WU-004 on GitHub, opens in the browser" }),
    ).toHaveAttribute("href", "https://github.com/demo/demo/pull/417");
  });
});

describe("DCB-WU-016 the one primary button of the strip with the prompt", () => {
  function variants(): Array<string | null> {
    return within(strip())
      .getAllByTestId("merge-button")
      .map((button) => button.getAttribute("data-variant"));
  }

  it("dcb_wu_016_gives_the_primary_button_to_the_next_layer_when_the_first_has_no_valid_url", () => {
    const view = readyCapView();
    const record: DeliveryV3Record = {
      ...view.record,
      stacks: view.record.stacks.map((stack) => ({
        ...stack,
        layers: stack.layers.map((entry) =>
          entry.unit === "WU-002" && entry.pr !== null
            ? { ...entry, pr: { ...entry.pr, url: "https://example.com/not/a/pull" } }
            : entry,
        ),
      })),
    };
    renderTab(withRecord(view, record));
    expect(promptLayers()).toEqual(["WU-002", "WU-004"]);
    expect(within(strip()).getByTestId("merge-no-url")).toBeInTheDocument();
    expect(variants()).toEqual(["primary"]);
    expect(within(strip()).getByRole("link")).toHaveAttribute(
      "aria-label",
      "Merge WU-004 on GitHub, opens in the browser",
    );
  });

  it("dcb_wu_016_keeps_the_primary_button_on_the_prompt_when_it_is_the_first_item_before_the_final_approval", () => {
    const view = readyCapView();
    renderTab(withRecord(view, { ...view.record, phase: "awaiting_approval" }));
    expect(capItem()).toHaveAttribute("data-first", "true");
    expect(variants()).toEqual(["primary", "secondary"]);
    // The final approval is a later item: its button is secondary.
    expect(
      screen
        .getByRole("button", { name: "Give the final approval" })
        .className.split(/\s+/)
        .includes("bg-accent"),
    ).toBe(false);
  });

  it("dcb_wu_016_keeps_each_merge_button_of_the_prompt_secondary_beside_a_stopped_host", () => {
    const view = readyCapView();
    const record: DeliveryV3Record = {
      ...view.record,
      host: { ...view.record.host, run_seen_at: "2026-12-15T09:00:00Z" },
    };
    renderTab(withRecord(view, record));
    expect(
      within(strip())
        .getAllByTestId("needs-you-item")
        .map((item) => item.getAttribute("data-kind")),
    ).toContain("stopped");
    expect(variants()).toEqual(["secondary", "secondary"]);
  });
});

describe("DCB-TC-016 the open cap of the record, and a cap of 0", () => {
  it("test_dcb_tc_016_a_cap_of_2_with_two_open_layers_shows_the_prompt_and_2_of_2_open", () => {
    const view = readyCapView();
    const record: DeliveryV3Record = {
      ...view.record,
      settings: { ...view.record.settings, open_cap: 2 },
      stacks: [
        {
          id: "s1",
          repo: "roubo",
          status: "open",
          layers: [layer("WU-002", "ready", null), layer("WU-003", "open", "WU-002")],
        },
      ],
      open: {
        count: 2,
        cap: 2,
        units: ["WU-002", "WU-003"],
        ready_units: ["WU-002"],
        prompt: true,
      },
    };
    renderTab(withRecord(view, record));
    expect(within(strip()).getByTestId("open-cap-prompt")).toBeInTheDocument();
    expect(promptLayers()).toEqual(["WU-002"]);
    expect(screen.getByTestId("v3-header-open")).toHaveTextContent("2 of 2 open");
  });

  it("test_dcb_tc_016_a_cap_of_0_with_eight_open_layers_shows_no_prompt_and_8_open", () => {
    const view = readyCapView();
    const units = ["WU-002", "WU-003", "WU-004", "WU-005", "WU-006", "WU-007", "WU-008", "WU-009"];
    const record: DeliveryV3Record = {
      ...view.record,
      settings: { ...view.record.settings, open_cap: 0 },
      stacks: [
        {
          id: "s1",
          repo: "roubo",
          status: "open",
          layers: units.map((unit, index) =>
            layer(unit, "open", index === 0 ? null : (units[index - 1] ?? null)),
          ),
        },
      ],
      open: { count: 8, cap: 0, units, ready_units: [], prompt: true },
    };
    renderTab(withRecord(view, record));
    expect(within(strip()).queryByTestId("open-cap-prompt")).toBeNull();
    expect(screen.getByTestId("v3-header-open")).toHaveTextContent("8 open");
    expect(screen.getByTestId("v3-header-open")).not.toHaveTextContent(" of ");
    expect(screen.queryByTestId("v3-header-meter")).toBeNull();
  });
});

describe("DCB-WU-016 the layers of the prompt", () => {
  const offer = (unit: string, url: string | null) => ({ unit, pr: 412, url, wait: null });
  const PROMPT: OpenCapPromptModel = {
    count: 3,
    cap: 3,
    text: "",
    note: "",
    held: [],
    since: null,
    layers: [
      {
        unit: "WU-002",
        title: "Show the header",
        stack: "s1",
        merge: offer("WU-002", null),
        cannot: null,
      },
      {
        unit: "WU-003",
        title: "Show the board",
        stack: "s1",
        merge: null,
        cannot: "WU-002 must merge first",
      },
    ],
  };

  it("dcb_wu_016_gives_no_button_for_a_pr_url_that_fails_its_check_and_says_so", () => {
    render(<OpenCapPrompt prompt={PROMPT} />);
    expect(screen.queryAllByTestId("merge-button")).toHaveLength(0);
    // The text names the layer, which has no button to name it.
    expect(screen.getByTestId("merge-no-url")).toHaveTextContent(
      "WU-002: The record gives no valid pull request URL",
    );
  });

  it("dcb_tc_015_names_each_ready_layer_whose_pr_url_fails_its_check_beside_the_button_of_another", () => {
    const prompt: OpenCapPromptModel = {
      ...PROMPT,
      layers: [
        {
          unit: "WU-002",
          title: "Read the record",
          stack: "s1",
          merge: offer("WU-002", "https://github.com/demo/roubo/pull/412"),
          cannot: null,
        },
        {
          unit: "WU-004",
          title: "Show the rail",
          stack: "s2",
          merge: offer("WU-004", null),
          cannot: null,
        },
        {
          unit: "WU-006",
          title: "Show the digest",
          stack: "s3",
          merge: offer("WU-006", null),
          cannot: null,
        },
      ],
    };
    render(<OpenCapPrompt prompt={prompt} />);
    // One button, for the layer with a valid URL, which names its unit.
    expect(screen.getAllByTestId("merge-button")).toHaveLength(1);
    expect(screen.getByTestId("merge-button")).toHaveTextContent("Merge WU-002 on GitHub");
    // The two other ready layers show by name too.
    expect(screen.getByTestId("merge-no-url")).toHaveTextContent(
      "WU-004, WU-006: The record gives no valid pull request URL",
    );
  });

  it("dcb_wu_016_the_first_button_names_its_unit_in_full_and_is_primary_only_for_the_first_item", () => {
    const prompt: OpenCapPromptModel = {
      ...PROMPT,
      layers: [
        {
          unit: "WU-002",
          title: "Show the header",
          stack: "s1",
          merge: offer("WU-002", "https://github.com/demo/demo/pull/412"),
          cannot: null,
        },
        {
          unit: "WU-004",
          title: null,
          stack: "s2",
          merge: offer("WU-004", "https://github.com/demo/demo/pull/417"),
          cannot: null,
        },
      ],
    };
    const { rerender } = render(<OpenCapPrompt prompt={prompt} primary />);
    const buttons = () => screen.getAllByTestId("merge-button");
    expect(buttons().map((button) => button.textContent)).toEqual([
      "Merge WU-002 on GitHub↗",
      "WU-004↗",
    ]);
    expect(buttons().map((button) => button.getAttribute("data-variant"))).toEqual([
      "primary",
      "secondary",
    ]);
    rerender(<OpenCapPrompt prompt={prompt} />);
    expect(buttons().map((button) => button.getAttribute("data-variant"))).toEqual([
      "secondary",
      "secondary",
    ]);
  });
});

describe("DCB-WU-016 the cap item of the strip says why a ready layer cannot merge", () => {
  it("dcb_wu_016_names_what_must_merge_first_for_a_ready_layer_off_the_trunk", () => {
    const view = readyCapView();
    const record: DeliveryV3Record = {
      ...view.record,
      settings: { ...view.record.settings, open_cap: 2 },
      stacks: [
        {
          id: "s1",
          repo: "roubo",
          status: "open",
          layers: [layer("WU-002", "ready", null), layer("WU-003", "ready", "WU-002")],
        },
      ],
      open: {
        count: 2,
        cap: 2,
        units: ["WU-002", "WU-003"],
        ready_units: ["WU-002", "WU-003"],
        prompt: true,
      },
    };
    renderTab(withRecord(view, record));
    expect(promptLayers()).toEqual(["WU-002", "WU-003"]);
    expect(capItem()).toHaveTextContent("WU-003 cannot merge yet: WU-002 must merge first.");
    expect(within(capItem()).getAllByTestId("merge-button")).toHaveLength(1);
  });

  it("dcb_wu_016_says_that_no_layer_is_ready_when_the_prompt_names_none", () => {
    const view = readyCapView();
    const record: DeliveryV3Record = {
      ...view.record,
      settings: { ...view.record.settings, open_cap: 1 },
      stacks: [
        { id: "s1", repo: "roubo", status: "open", layers: [layer("WU-002", "open", null)] },
      ],
      open: { count: 1, cap: 1, units: ["WU-002"], ready_units: [], prompt: true },
    };
    renderTab(withRecord(view, record));
    expect(capItem()).toHaveTextContent(NO_READY_LAYER_TEXT);
    expect(within(capItem()).queryByTestId("merge-note")).toBeNull();
    expect(within(capItem()).queryByTestId("merge-button")).toBeNull();
  });
});
