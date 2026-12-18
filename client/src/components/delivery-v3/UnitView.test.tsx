// @vitest-environment jsdom
// The unit view of the v3 Delivery tab (DCB-WU-002, the `unit` screen): a
// pressed layer opens it with the timeline of the unit from GET
// .../delivery/v3/timeline?unit=, the row "Owes" and the panel "Rounds".
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeliveryV3Event } from "@roubo/shared/delivery-v3/contract";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import * as api from "../../lib/api";
import { renderWithProviders } from "../../test/renderWithProviders";
import { v3FixtureRecord } from "../../test/delivery-v3-fixture";
import V3DeliveryTab from "./V3DeliveryTab";

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  fetchDeliveryV3Timeline: vi.fn(),
}));

const HEAD = { contract: "3.0.0", delivery_id: "demo-delivery-3" };

// The local hour and minute of a time, as the timeline shows an event of
// today, so the case holds in any time zone.
function localClock(at: string): string {
  const date = new Date(at);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const EVENTS: DeliveryV3Event[] = [
  {
    ...HEAD,
    seq: 7,
    at: "2026-12-15T09:31:00Z",
    kind: "owed.changed",
    subject: "WU-005",
    data: { owed: { kind: "code", by: "coder", round: 1, limit: 3 } },
  },
  {
    ...HEAD,
    seq: 9,
    at: "2026-12-15T09:36:00Z",
    kind: "agent.started",
    subject: "dispatch-9",
    data: { unit: "WU-005", role: "coder", state: "running" },
  },
];

function v3View(): DeliveryV3View {
  return {
    contract: "v3",
    now: "2026-12-15T09:40:00Z",
    record: v3FixtureRecord(),
    controls: [],
    history: [],
    session: { id: null, state: "none", attention: null },
  };
}

function regions(container: HTMLElement): string[] {
  return [...container.querySelectorAll("[data-region]")].map(
    (element) => element.getAttribute("data-region") ?? "",
  );
}

function openLayer(unit: string): HTMLElement {
  const layer = document.querySelector<HTMLElement>(`[data-unit="${unit}"]`);
  if (layer === null) throw new Error(`no layer ${unit}`);
  return within(layer).getByRole("button");
}

beforeEach(() => {
  vi.mocked(api.fetchDeliveryV3Timeline).mockReset();
});

describe("the unit view", () => {
  it("opens from a selected layer with the timeline of the unit, and goes back to the board", async () => {
    vi.mocked(api.fetchDeliveryV3Timeline).mockResolvedValue({ events: EVENTS });
    const user = userEvent.setup();
    const { container } = renderWithProviders(
      <V3DeliveryTab view={v3View()} projectId="demo" benchId={4} />,
    );
    await user.click(openLayer("WU-005"));

    expect(api.fetchDeliveryV3Timeline).toHaveBeenCalledWith("demo", 4, "WU-005");
    const timeline = await screen.findByTestId("unit-timeline");
    const rows = within(timeline).getAllByRole("listitem");
    // The newest event stands first, with a short word and a sentence.
    expect(rows.map((row) => row.getAttribute("data-seq"))).toEqual(["9", "7"]);
    expect(rows[1]).toHaveTextContent(localClock("2026-12-15T09:31:00Z"));
    expect(rows[1]?.querySelector("time")).toHaveAttribute("title", "9 min ago");
    expect(rows[1]).toHaveTextContent("Owes code · coder, round 1 of 3");
    expect(within(rows[1] as HTMLElement).getByTestId("unit-timeline-label")).toHaveTextContent(
      /^owes$/,
    );
    expect(rows[0]).toHaveTextContent("The coder started");
    expect(within(rows[0] as HTMLElement).getByTestId("unit-timeline-label")).toHaveTextContent(
      /^start$/,
    );
    expect(rows[0]?.getAttribute("data-kind")).toBe("agent.started");
    expect(screen.getByText("newest first, from the events")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Timeline of WU-005" })).toBeInTheDocument();
    expect(regions(container)).not.toContain("stack-board");

    await user.click(screen.getByRole("button", { name: "Back to the board" }));
    expect(regions(container)).toContain("stack-board");
  });

  it("lays out the unit screen: header, main session and timeline in column 1, the unit facts in column 2", async () => {
    vi.mocked(api.fetchDeliveryV3Timeline).mockResolvedValue({ events: [] });
    const user = userEvent.setup();
    const { container } = renderWithProviders(
      <V3DeliveryTab view={v3View()} projectId="demo" benchId={4} />,
    );
    await user.click(openLayer("WU-005"));
    expect(regions(container)).toEqual(["header", "main-session", "timeline", "unit-facts"]);
    // The timeline and the facts share one row: the facts form column 2.
    const timeline = container.querySelector('[data-region="timeline"]');
    const facts = container.querySelector('[data-region="unit-facts"]');
    expect(timeline?.parentElement).toBe(facts?.parentElement);
    expect(timeline?.parentElement?.className).toContain("lg:flex-row");
    expect(await screen.findByText("No event of this unit reached the bench")).toBeInTheDocument();
  });

  it("shows the row Owes with the obligation of the unit and the panel Rounds with the result of each round", async () => {
    const record = v3FixtureRecord();
    const view: DeliveryV3View = {
      ...v3View(),
      record: {
        ...record,
        units: record.units.map((unit) => (unit.id === "WU-005" ? { ...unit, rounds: 2 } : unit)),
      },
    };
    vi.mocked(api.fetchDeliveryV3Timeline).mockResolvedValue({
      events: [
        ...EVENTS,
        {
          ...HEAD,
          seq: 10,
          at: "2026-12-15T09:37:00Z",
          kind: "agent.returned",
          subject: "dispatch-9",
          data: { unit: "WU-005", role: "coder", state: "returned" },
        },
        {
          ...HEAD,
          seq: 11,
          at: "2026-12-15T09:38:00Z",
          kind: "owed.changed",
          subject: "WU-005",
          data: { owed: { kind: "rework", by: "coder", round: 2, limit: 3 } },
        },
      ],
    });
    const user = userEvent.setup();
    renderWithProviders(<V3DeliveryTab view={view} projectId="demo" benchId={4} />);
    await user.click(openLayer("WU-005"));

    expect(screen.getByTestId("unit-owes")).toHaveTextContent("owes code · coder, round 1 of 3");
    const rounds = screen.getByTestId("unit-rounds");
    expect(within(rounds).getByRole("heading")).toHaveTextContent("Rounds 2 of 3");
    await waitFor(() =>
      expect(rounds.querySelector('[data-round="1"]')).toHaveTextContent("Round 1agent returned"),
    );
    expect(rounds.querySelector('[data-round="2"]')).toHaveTextContent("Round 2in progress");
  });

  it("shows the facts of the unit when its timeline cannot be read", async () => {
    vi.mocked(api.fetchDeliveryV3Timeline).mockRejectedValue(new Error("Not a v3 delivery"));
    const user = userEvent.setup();
    renderWithProviders(<V3DeliveryTab view={v3View()} projectId="demo" benchId={4} />);
    await user.click(openLayer("WU-003"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The timeline of this unit cannot be read now",
    );
    expect(screen.getByTestId("unit-owes")).toHaveTextContent("nothing");
    expect(screen.getByTestId("unit-merge-first")).toHaveTextContent("WU-002 must merge first");
    expect(screen.getByTestId("unit-wait")).toHaveTextContent(
      "waits for the units it depends on · 10 min ago · on WU-002",
    );
    expect(within(screen.getByTestId("unit-rounds")).getByText("No round yet")).toBeInTheDocument();
  });

  it("dcb_wu_029_keeps_the_pull_request_of_a_unit_with_no_layer_and_shows_each_time_in_utc", async () => {
    vi.mocked(api.fetchDeliveryV3Timeline).mockResolvedValue({
      events: [{ ...(EVENTS[0] as DeliveryV3Event), at: "2026-12-15T11:31:00+02:00" }],
    });
    const record = v3FixtureRecord();
    const view: DeliveryV3View = {
      ...v3View(),
      record: {
        ...record,
        // The layer of WU-005 left its stack; its unit still names its PR.
        stacks: record.stacks.map((stack) => ({
          ...stack,
          layers: stack.layers.filter((layer) => layer.unit !== "WU-005"),
        })),
        units: record.units.map((unit) =>
          unit.id === "WU-005"
            ? { ...unit, pr: { number: 420, url: "https://github.com/demo/roubo/pull/420" } }
            : unit,
        ),
      },
    };
    renderWithProviders(
      <V3DeliveryTab
        view={view}
        projectId="demo"
        benchId={4}
        initialView={{ name: "unit", unit: "WU-005" }}
      />,
    );
    expect(screen.getByTestId("unit-pr")).toHaveTextContent("#420");
    const timeline = await screen.findByTestId("unit-timeline");
    expect(within(timeline).getAllByRole("listitem")[0]).toHaveTextContent(
      localClock("2026-12-15T09:31:00Z"),
    );
  });

  it("dcb_wu_029_shows_the_pull_request_of_the_unit_for_a_layer_with_no_pr_and_the_kind", async () => {
    vi.mocked(api.fetchDeliveryV3Timeline).mockResolvedValue({ events: [] });
    const record = v3FixtureRecord();
    const view: DeliveryV3View = {
      ...v3View(),
      record: {
        ...record,
        // The layer of WU-005 names no PR; its unit does.
        units: record.units.map((unit) =>
          unit.id === "WU-005"
            ? { ...unit, pr: { number: 420, url: "https://github.com/demo/roubo/pull/420" } }
            : unit,
        ),
      },
    };
    renderWithProviders(
      <V3DeliveryTab
        view={view}
        projectId="demo"
        benchId={4}
        initialView={{ name: "unit", unit: "WU-005" }}
      />,
    );
    expect(screen.getByTestId("forge-pr")).toHaveTextContent("#420");
    expect(screen.queryByTestId("unit-pr")).toBeNull();
    const labels = [...screen.getByTestId("unit-layer-facts").querySelectorAll("dt")].map(
      (term) => term.textContent,
    );
    expect(labels).toContain("Kind");
    expect(await screen.findByText("No event of this unit reached the bench")).toBeInTheDocument();
  });

  it("dcb_wu_029_shows_the_back_control_and_the_id_and_title_of_the_unit_above_the_two_columns", async () => {
    vi.mocked(api.fetchDeliveryV3Timeline).mockResolvedValue({ events: [] });
    const user = userEvent.setup();
    const { container } = renderWithProviders(
      <V3DeliveryTab view={v3View()} projectId="demo" benchId={4} />,
    );
    await user.click(openLayer("WU-005"));
    const title = screen.getByTestId("unit-title");
    const title005 = v3FixtureRecord().plan.units.find((unit) => unit.id === "WU-005")?.title;
    expect(title).toHaveTextContent(`WU-005${title005 ?? ""}`);
    const back = screen.getByRole("button", { name: "Back to the board" });
    const columns = container.querySelector('[data-region="timeline"]')?.parentElement;
    if (columns === null || columns === undefined) throw new Error("no columns");
    // The back control and the title come before the two columns, and stand
    // in neither of them.
    for (const element of [back, title]) {
      expect(columns.contains(element)).toBe(false);
      expect(
        element.compareDocumentPosition(columns) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  it("dcb_wu_029_gives_the_panels_unit_rounds_and_layer_in_column_2_with_the_facts_in_order", async () => {
    vi.mocked(api.fetchDeliveryV3Timeline).mockResolvedValue({ events: [] });
    const user = userEvent.setup();
    const { container } = renderWithProviders(
      <V3DeliveryTab view={v3View()} projectId="demo" benchId={4} />,
    );
    await user.click(openLayer("WU-005"));
    const column = container.querySelector('[data-region="unit-facts"]');
    if (column === null) throw new Error("no column 2");
    const headings = within(column as HTMLElement).getAllByRole("heading", { level: 3 });
    expect(headings.map((heading) => heading.textContent)).toEqual([
      "Unit",
      expect.stringMatching(/^Rounds/),
      "Layer",
    ]);
    // Each panel is as high as its content: the column does not stretch them.
    expect(column.className).toContain("items-stretch");
    expect(column.parentElement?.className).toContain("lg:items-start");
    const labels = [...screen.getByTestId("unit-facts").querySelectorAll("dt")].map(
      (term) => term.textContent,
    );
    // The panel UNIT holds the eight facts of the prototype and no other.
    expect(labels).toEqual([
      "State",
      "Waits for",
      "Owes",
      "Stack",
      "Agent",
      "Cost",
      "Needs",
      "Needed by",
    ]);
    expect(screen.getByTestId("unit-stack")).toHaveTextContent("s2, above WU-004");
    // The model and the effort of the unit; its role shows with what it owes.
    expect(screen.getByTestId("unit-agent")).toHaveTextContent(/^\S+, \S+$/);
    expect(screen.getByTestId("unit-agent")).not.toHaveTextContent("coder");
    expect(screen.getByTestId("unit-needs")).toHaveTextContent("WU-004");
  });
});
