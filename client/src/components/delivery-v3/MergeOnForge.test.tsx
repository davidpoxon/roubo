// @vitest-environment jsdom
// The merge of a layer on the forge (DCB-WU-029): the button "Merge on
// GitHub" on the board, in the strip, in the merge view and in the unit view,
// the forge facts and the note beside it, and the wait for the merge.
//
// DCB-TC-122 to DCB-TC-127 at the level of the tab: each record is a view of
// the tab, and each "write a record" is a new view.
import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeliveryV3Layer, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { MERGE_NOTE, NO_VALID_PR_URL_TEXT } from "@roubo/shared/delivery-v3/selectors/can-merge";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import * as api from "../../lib/api";
import { v3Layer, v3RecordWithStacks } from "../../test/delivery-v3-fixture";
import { renderWithProviders } from "../../test/renderWithProviders";
import V3DeliveryTab from "./V3DeliveryTab";

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  fetchDeliveryV3Timeline: vi.fn(),
  sendDeliveryV3Control: vi.fn(),
}));

const NOW = "2026-12-15T10:00:00.000Z";
const URL_412 = "https://github.com/demo/roubo/pull/412";
const BUTTON = "Merge on GitHub: WU-002, opens in the browser";
// The button of the strip names its unit in its text.
const STRIP_BUTTON = "Merge WU-002 on GitHub, opens in the browser";

function minutesBefore(minutes: number, at = NOW): string {
  return new Date(Date.parse(at) - minutes * 60_000).toISOString();
}

function wu002(extra: Partial<DeliveryV3Layer> = {}): DeliveryV3Layer {
  return v3Layer("WU-002", "ready", {
    pr: { number: 412, url: URL_412 },
    head: "a1b2c3d4e5",
    checks: "passed",
    wait: { reason: "operator_merge", since: minutesBefore(12), on: [] },
    owed: { kind: "merge", by: "operator", round: 0, limit: 3 },
    forge: {
      merge_state: "clean",
      draft: false,
      required: [
        { name: "test", source: "check_run", result: "passed" },
        { name: "lint", source: "check_run", result: "passed" },
        { name: "DCO", source: "status", result: "passed" },
      ],
    },
    ...extra,
  });
}

/** WU-002 ready on the trunk, WU-003 ready on WU-002, WU-005 published. */
function recordOf(layer = wu002(), patch: Partial<DeliveryV3Record> = {}): DeliveryV3Record {
  const record = v3RecordWithStacks(
    [
      {
        id: "s1",
        layers: [
          layer,
          v3Layer("WU-003", "ready", {
            base: "WU-002",
            pr: { number: 415, url: "https://github.com/demo/roubo/pull/415" },
            wait: { reason: "dependency", since: minutesBefore(10), on: ["WU-002"] },
          }),
        ],
      },
      {
        id: "s2",
        layers: [
          v3Layer("WU-005", "published", {
            pr: { number: 417, url: "https://github.com/demo/roubo/pull/417" },
          }),
        ],
      },
    ],
    patch,
  );
  return { ...record, host: { ...record.host, run_seen_at: NOW }, ...patch };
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

function layerOf(unit: string): HTMLElement {
  const layer = document.querySelector<HTMLElement>(
    `[data-testid="stack-layer"][data-unit="${unit}"]`,
  );
  if (layer === null) throw new Error(`no layer ${unit}`);
  return layer;
}

function strip(): HTMLElement {
  return screen.getByRole("region", { name: "Needs you" });
}

function render(view: DeliveryV3View) {
  const result = renderWithProviders(<V3DeliveryTab view={view} projectId="demo" benchId={4} />);
  return {
    ...result,
    write: (next: DeliveryV3View) =>
      result.rerender(<V3DeliveryTab view={next} projectId="demo" benchId={4} />),
  };
}

let opened: string[] = [];

beforeEach(() => {
  opened = [];
  vi.mocked(api.fetchDeliveryV3Timeline).mockReset();
  vi.mocked(api.fetchDeliveryV3Timeline).mockResolvedValue({ events: [] });
  vi.mocked(api.sendDeliveryV3Control).mockReset();
  // The fake opener of outside links: it records each URL that a link or a
  // call opens in a new browsing context.
  vi.spyOn(window, "open").mockImplementation((url) => {
    opened.push(String(url));
    return null;
  });
  document.addEventListener("click", recordLinkOpen);
});

afterEach(() => {
  document.removeEventListener("click", recordLinkOpen);
  vi.restoreAllMocks();
});

// A press of a link that opens in a new browsing context: the opener records
// its URL, and the test stops the navigation, which jsdom does not do.
function recordLinkOpen(event: MouseEvent): void {
  const link = (event.target as Element | null)?.closest("a[href]");
  if (link === null || link === undefined) return;
  if (link.getAttribute("target") === "_blank") opened.push(link.getAttribute("href") ?? "");
  event.preventDefault();
}

describe("DCB-TC-122 the button shows only on a layer that is ready with no base", () => {
  it("test_dcb_tc_122_offers_the_button_on_wu_002_only_and_keeps_it_for_a_stopped_host_and_a_wound_down_delivery", () => {
    const { write } = render(viewOf(recordOf()));
    expect(within(layerOf("WU-002")).getByRole("link", { name: BUTTON })).toHaveTextContent(
      "Merge on GitHub",
    );
    expect(within(strip()).getByRole("link", { name: STRIP_BUTTON })).toHaveTextContent(
      "Merge WU-002 on GitHub",
    );
    expect(within(layerOf("WU-003")).queryByRole("link")).toBeNull();
    expect(layerOf("WU-003")).toHaveTextContent("WU-002 must merge first");
    expect(within(layerOf("WU-005")).queryByRole("link")).toBeNull();
    expect(screen.getAllByTestId("merge-button")).toHaveLength(2);

    // The last beat of the host is 121 seconds old: the host stopped.
    const stopped = recordOf();
    write(viewOf({ ...stopped, host: { ...stopped.host, run_seen_at: minutesBefore(121 / 60) } }));
    expect(within(strip()).getByText("The host session stopped")).toBeInTheDocument();
    // The layer says that the operator can still merge.
    expect(within(layerOf("WU-002")).getByTestId("layer-merge-held")).toHaveTextContent(
      "You can merge now. The kernel moves the layers above when a host runs again.",
    );
    expect(within(layerOf("WU-002")).getByRole("link", { name: BUTTON })).toBeInTheDocument();

    write(viewOf(recordOf(wu002(), { phase: "wound_down" })));
    expect(within(layerOf("WU-002")).getByRole("link", { name: BUTTON })).toBeInTheDocument();
    expect(within(strip()).getByRole("link", { name: STRIP_BUTTON })).toBeInTheDocument();
    expect(within(layerOf("WU-002")).getByTestId("layer-merge-held")).toBeInTheDocument();

    write(viewOf(recordOf(wu002({ base: "WU-001" }))));
    expect(within(layerOf("WU-002")).queryByRole("link")).toBeNull();
    expect(screen.queryByTestId("merge-button")).toBeNull();
  });
});

describe("DCB-TC-123 a URL that fails the check gives no button", () => {
  // An empty text and no URL fail the record type, so the reader never gives
  // them to the tab. The tab still gives no button if a view holds one.
  const BAD_URLS: Array<string | null> = [
    "javascript:alert(1)",
    "http://github.com/demo/roubo/pull/412",
    "https://github.com/demo/roubo/issues/412",
    "https://github.com/demo/roubo/pull/41x",
    "",
    null,
  ];

  it("test_dcb_tc_123_shows_the_text_of_no_valid_url_for_each_bad_url_and_opens_nothing", async () => {
    const user = userEvent.setup();
    const { write } = render(viewOf(recordOf()));
    for (const url of BAD_URLS) {
      write(viewOf(recordOf(wu002({ pr: { number: 412, url: url as string } }))));
      expect(within(layerOf("WU-002")).queryByRole("link"), String(url)).toBeNull();
      expect(within(strip()).queryByRole("link"), String(url)).toBeNull();
      expect(layerOf("WU-002"), String(url)).toHaveTextContent(NO_VALID_PR_URL_TEXT);
      expect(strip(), String(url)).toHaveTextContent(NO_VALID_PR_URL_TEXT);
      expect(document.querySelector('a[href^="javascript"]')).toBeNull();
      // Nothing on the layer or in the strip opens a URL.
      for (const text of within(layerOf("WU-002")).getAllByText(NO_VALID_PR_URL_TEXT)) {
        await user.click(text);
      }
    }
    expect(opened).toEqual([]);

    write(viewOf(recordOf(wu002({ pr: { number: 412, url: URL_412 } }))));
    const link = within(layerOf("WU-002")).getByRole("link", { name: BUTTON });
    expect(link).toHaveAttribute("href", URL_412);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.getAttribute("rel")?.split(" ")).toEqual(
      expect.arrayContaining(["noopener", "noreferrer"]),
    );
    expect(screen.queryByText(NO_VALID_PR_URL_TEXT)).toBeNull();
  });

  it("test_dcb_tc_123_the_merge_view_of_a_bad_url_names_the_pr_and_gives_no_button", async () => {
    const user = userEvent.setup();
    render(viewOf(recordOf(wu002({ pr: { number: 412, url: "javascript:alert(1)" } }))));
    await user.click(within(layerOf("WU-002")).getAllByRole("button")[0] as HTMLElement);
    const merge = document.querySelector<HTMLElement>('[data-region="merge"]');
    if (merge === null) throw new Error("no merge view");
    expect(within(merge).getByTestId("forge-pr")).toHaveTextContent("#412 no valid URL");
    expect(merge).toHaveTextContent(NO_VALID_PR_URL_TEXT);
    expect(within(merge).queryByRole("link")).toBeNull();
  });

  it("test_dcb_tc_123_opens_the_pr_on_the_forge_origin_of_the_project_and_no_other_host", async () => {
    const GHE_URL = "https://ghe.example.com/acme/app/pull/412";
    const user = userEvent.setup();
    const ghe = (record: DeliveryV3Record): DeliveryV3View => ({
      ...viewOf(record),
      forgeOrigin: "https://ghe.example.com",
    });
    const { write } = render(ghe(recordOf(wu002({ pr: { number: 412, url: GHE_URL } }))));
    const link = within(layerOf("WU-002")).getByRole("link", { name: BUTTON });
    expect(link).toHaveAttribute("href", GHE_URL);
    expect(within(strip()).getByRole("link", { name: STRIP_BUTTON })).toHaveAttribute(
      "href",
      GHE_URL,
    );
    await user.click(link);
    expect(opened).toEqual([GHE_URL]);

    // A URL of github.com is of another host than the forge of the project.
    write(ghe(recordOf()));
    expect(within(layerOf("WU-002")).queryByRole("link")).toBeNull();
    expect(within(strip()).queryByRole("link")).toBeNull();
    expect(layerOf("WU-002")).toHaveTextContent(NO_VALID_PR_URL_TEXT);
    expect(opened).toEqual([GHE_URL]);
  });

  it("test_dcb_tc_123_gives_no_button_for_a_url_of_another_pr_than_the_number", () => {
    // The bench names PR #412, so a URL of PR #415 is no valid URL of it.
    render(
      viewOf(
        recordOf(wu002({ pr: { number: 412, url: "https://github.com/demo/roubo/pull/415" } })),
      ),
    );
    expect(within(layerOf("WU-002")).queryByRole("link")).toBeNull();
    expect(within(strip()).queryByRole("link")).toBeNull();
    expect(layerOf("WU-002")).toHaveTextContent(NO_VALID_PR_URL_TEXT);
  });
});

describe("DCB-TC-125 the forge facts and the note beside the button", () => {
  it("test_dcb_tc_125_shows_the_merge_state_the_draft_flag_each_context_the_head_and_the_note", async () => {
    const user = userEvent.setup();
    const { write } = render(viewOf(recordOf()));
    await user.click(within(layerOf("WU-002")).getAllByRole("button")[0] as HTMLElement);
    const merge = document.querySelector<HTMLElement>('[data-region="merge"]');
    if (merge === null) throw new Error("no merge view");
    expect(within(merge).getByTestId("forge-merge-state")).toHaveTextContent("clean");
    expect(within(merge).getByTestId("forge-draft")).toHaveTextContent("no");
    const contexts = within(merge).getAllByTestId("forge-context");
    expect(contexts.map((context) => context.textContent)).toEqual([
      "✓ test passed",
      "✓ lint passed",
      "✓ DCO passed",
    ]);
    expect(within(merge).getByTestId("forge-head")).toHaveTextContent(/^a1b2c3d$/);
    expect(within(merge).getByTestId("merge-note")).toHaveTextContent(MERGE_NOTE);
    expect(within(merge).getByRole("link", { name: BUTTON })).toBeInTheDocument();

    // The layer is published, a draft, and lint failed.
    const published = wu002({ state: "published", wait: null });
    write(
      viewOf(
        recordOf({
          ...published,
          forge: {
            merge_state: "blocked",
            draft: true,
            required: [
              { name: "test", source: "check_run", result: "passed" },
              { name: "lint", source: "check_run", result: "failed" },
              { name: "DCO", source: "status", result: "passed" },
            ],
          },
        }),
      ),
    );
    expect(within(merge).getByTestId("forge-draft")).toHaveTextContent("yes");
    const lint = within(merge)
      .getAllByTestId("forge-context")
      .find((context) => context.getAttribute("data-context") === "lint");
    expect(lint).toHaveTextContent("lint failed");
    expect(screen.queryByTestId("merge-button")).toBeNull();
    expect(merge).toHaveTextContent("This layer cannot merge now: it is published.");
  });

  it("test_dcb_tc_125_the_unit_view_shows_the_forge_facts_and_the_note_in_full", async () => {
    const user = userEvent.setup();
    render(viewOf(recordOf()));
    await user.click(within(layerOf("WU-002")).getAllByRole("button")[0] as HTMLElement);
    await user.click(screen.getByRole("button", { name: "Timeline of the unit" }));
    const facts = screen.getByTestId("unit-layer-panel");
    expect(within(facts).getByTestId("forge-merge-state")).toHaveTextContent("clean");
    expect(within(facts).getByTestId("forge-draft")).toHaveTextContent("no");
    expect(within(facts).getAllByTestId("forge-context")).toHaveLength(3);
    expect(within(facts).getByTestId("forge-head")).toHaveTextContent(/^a1b2c3d$/);
    // The forge facts stand in the panel LAYER, after the panels UNIT and
    // ROUNDS, and the note and the button stand beside them (DCB-FR-066).
    const unit = screen.getByTestId("unit-facts");
    expect(within(unit).queryByTestId("forge-merge-state")).toBeNull();
    expect(unit.compareDocumentPosition(facts) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const merge = within(facts).getByTestId("unit-merge");
    expect(merge).toHaveTextContent(MERGE_NOTE);
    expect(within(merge).getByRole("link", { name: BUTTON })).toBeInTheDocument();
  });

  it("test_dcb_tc_125_the_note_is_in_full_in_the_strip_and_the_tooltip_of_the_button_on_the_board", () => {
    render(viewOf(recordOf()));
    expect(within(strip()).getByTestId("merge-note")).toHaveTextContent(MERGE_NOTE);
    expect(within(layerOf("WU-002")).getByRole("link", { name: BUTTON })).toHaveAttribute(
      "title",
      MERGE_NOTE,
    );
    expect(within(layerOf("WU-002")).queryByTestId("merge-note")).toBeNull();
  });
});

describe("DCB-TC-126 the wait for the merge with its age and the merge queue text", () => {
  it("test_dcb_tc_126_shows_the_age_of_the_wait_says_the_merge_queue_and_ends_with_the_merge", async () => {
    const user = userEvent.setup();
    const { write } = render(viewOf(recordOf()));
    expect(within(layerOf("WU-002")).getByTestId("layer-merge-wait")).toHaveTextContent(
      "Waits for the merge · 12 min",
    );

    await user.click(within(layerOf("WU-002")).getAllByRole("button")[0] as HTMLElement);
    expect(screen.getByTestId("merge-queue")).toHaveTextContent(
      "A merge queue or an automatic merge on the forge can delay the merge.",
    );
    await user.click(screen.getByRole("button", { name: "Timeline of the unit" }));
    expect(screen.getByTestId("unit-merge-queue")).toHaveTextContent(
      "A merge queue or an automatic merge on the forge can delay the merge.",
    );
    await user.click(screen.getByRole("button", { name: "Back to the board" }));

    // The clock moves 5 minutes on, and the record does not change.
    write(viewOf(recordOf(), new Date(Date.parse(NOW) + 5 * 60_000).toISOString()));
    expect(within(layerOf("WU-002")).getByTestId("layer-merge-wait")).toHaveTextContent(
      "Waits for the merge · 17 min",
    );

    // The record shows the unit as merged while its layer is still ready.
    const unitMerged = recordOf();
    write(
      viewOf({
        ...unitMerged,
        units: unitMerged.units.map((unit) =>
          unit.id === "WU-002" ? { ...unit, status: "merged" as const } : unit,
        ),
      }),
    );
    expect(screen.queryByText(/Waits for the merge/)).toBeNull();
    expect(screen.queryByTestId("merge-button")).toBeNull();
    // A merged unit has no merge left: the layer shows no "can merge".
    expect(layerOf("WU-002")).toHaveAttribute("data-can-merge", "false");
    expect(within(layerOf("WU-002")).queryByTestId("layer-can-merge")).toBeNull();

    write(viewOf(recordOf(wu002({ state: "merged", wait: null }))));
    expect(document.querySelector('[data-unit="WU-002"]')).toBeNull();
    expect(screen.queryByText(/Waits for the merge/)).toBeNull();
  });
});

describe("DCB-TC-121 the merge view after the merge", () => {
  it("test_dcb_tc_121_the_open_merge_view_shows_the_unit_as_merged", async () => {
    const user = userEvent.setup();
    const { write } = render(viewOf(recordOf()));
    await user.click(within(layerOf("WU-002")).getAllByRole("button")[0] as HTMLElement);
    expect(screen.getByRole("link", { name: BUTTON })).toBeInTheDocument();

    // The record shows the unit as merged while its layer is still ready.
    const unitMerged = recordOf();
    write(
      viewOf({
        ...unitMerged,
        units: unitMerged.units.map((unit) =>
          unit.id === "WU-002" ? { ...unit, status: "merged" as const } : unit,
        ),
      }),
    );
    expect(screen.getByTestId("merge-merged")).toHaveTextContent(
      "The record shows WU-002 as merged.",
    );
    expect(screen.queryByTestId("merge-cannot")).toBeNull();
    expect(screen.queryByRole("link", { name: BUTTON })).toBeNull();

    // The layer is merged too.
    write(viewOf(recordOf(wu002({ state: "merged", wait: null }))));
    expect(screen.getByTestId("merge-merged")).toHaveTextContent(
      "The record shows WU-002 as merged.",
    );
    expect(screen.queryByTestId("merge-cannot")).toBeNull();
    expect(screen.queryByText(/Waits for the merge/)).toBeNull();
  });
});

describe("DCB-TC-127 a press of the button starts no merge", () => {
  it("test_dcb_tc_127_a_press_opens_the_url_and_writes_no_control", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    render(viewOf(recordOf()));
    fetchSpy.mockClear();
    await user.click(within(layerOf("WU-002")).getByRole("link", { name: BUTTON }));
    await user.click(within(strip()).getByRole("link", { name: STRIP_BUTTON }));
    expect(opened).toEqual([URL_412, URL_412]);
    expect(api.sendDeliveryV3Control).not.toHaveBeenCalled();
    // The press sends no request at all: it neither writes a control nor
    // reaches a route of the server.
    await act(async () => {});
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
