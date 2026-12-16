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
    expect(rows.map((row) => row.getAttribute("data-seq"))).toEqual(["7", "9"]);
    expect(rows[0]).toHaveTextContent("9 min ago");
    expect(rows[0]).toHaveTextContent("owes code · coder, round 1 of 3");
    expect(rows[1]).toHaveTextContent("agent started as coder");
    expect(screen.getByRole("heading", { name: "Timeline of WU-005" })).toBeInTheDocument();
    expect(regions(container)).not.toContain("stack-board");

    await user.click(screen.getByRole("button", { name: "Back to the stacks" }));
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
    expect(screen.getByTestId("unit-merge-first")).toHaveTextContent("merge WU-002 first");
    expect(screen.getByTestId("unit-wait")).toHaveTextContent(
      "waits for the units it depends on · 10 min ago · on WU-002",
    );
    expect(within(screen.getByTestId("unit-rounds")).getByText("No round yet")).toBeInTheDocument();
  });

  it("shows the number of the pull request of the unit as text, and makes no link of a URL from the record", async () => {
    vi.mocked(api.fetchDeliveryV3Timeline).mockResolvedValue({ events: [] });
    const user = userEvent.setup();
    const record = v3FixtureRecord();
    const withUrl = (url: string): DeliveryV3View => ({
      ...v3View(),
      record: {
        ...record,
        stacks: record.stacks.map((stack) => ({
          ...stack,
          layers: stack.layers.map((layer) =>
            layer.unit === "WU-002" ? { ...layer, pr: { number: 412, url } } : layer,
          ),
        })),
      },
    });
    const { rerender } = renderWithProviders(
      <V3DeliveryTab
        view={withUrl("https://github.com/demo/demo/pull/412")}
        projectId="demo"
        benchId={4}
      />,
    );
    await user.click(openLayer("WU-002"));
    expect(screen.getByTestId("unit-pr")).toHaveTextContent("#412");
    expect(within(screen.getByTestId("unit-pr")).queryByRole("link")).toBeNull();

    rerender(<V3DeliveryTab view={withUrl("javascript:alert(1)")} projectId="demo" benchId={4} />);
    expect(screen.getByTestId("unit-pr")).toHaveTextContent("#412");
    expect(document.querySelector('a[href^="javascript:"]')).toBeNull();
  });
});

describe("the PR fact of the unit view", () => {
  it("gives no link for a PR whose URL is not on https://github.com/, and names the PR as text", async () => {
    vi.mocked(api.fetchDeliveryV3Timeline).mockResolvedValue({ events: [] });
    const record = v3FixtureRecord();
    const unsafe = { number: 412, url: "javascript:alert(1)" };
    for (const stack of record.stacks) {
      for (const layer of stack.layers) if (layer.unit === "WU-002") layer.pr = unsafe;
    }
    for (const unit of record.units) if (unit.id === "WU-002") unit.pr = unsafe;
    renderWithProviders(
      <V3DeliveryTab
        view={{ ...v3View(), record }}
        projectId="demo"
        benchId={4}
        initialUnit="WU-002"
      />,
    );
    const facts = await screen.findByTestId("unit-facts");
    expect(within(facts).getByTestId("pr-no-link")).toHaveTextContent("PR #412");
    expect(within(facts).queryByRole("link")).toBeNull();
    expect(document.querySelector('a[href^="javascript"]')).toBeNull();
  });
});
