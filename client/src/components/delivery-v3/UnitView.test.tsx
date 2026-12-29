// The unit view of the v3 Delivery tab (DCB-WU-002, the `unit` screen): a
// pressed layer opens it with the timeline of the unit from GET
// .../delivery/v3/timeline?unit=, the row "Owes" and the panel "Rounds".
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { DeliveryV3Event, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { DELIVERY_VIEW_REFETCH_MS } from "../../hooks/useDeliveryView";
import { passTime, useFakeClock } from "../../test/fake-clock";
import { renderWithProviders } from "../../test/renderWithProviders";
import V3DeliveryTab from "./V3DeliveryTab";
import { shownRegions } from "../../test/regions";
import { deliveryV3Record } from "../../../../shared/test/delivery";
import { v3View, unitElement } from "../../test/delivery-v3";
import { refusal, server } from "../../test/fake-server";

const FETCH_DELIVERY_V3_TIMELINE = "GET /projects/:projectId/benches/:benchId/delivery/v3/timeline";
const NOT_V3 = refusal(409, {
  error: "The delivery of this bench is not of contract 3",
  code: "NOT_V3_DELIVERY",
  contract: "old",
});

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

/** The value of the fact `label` of the unit. */
const factOf = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling;

describe("the unit view", () => {
  it("opens from a selected layer with the timeline of the unit, and goes back to the board", async () => {
    server.answer(FETCH_DELIVERY_V3_TIMELINE, { events: EVENTS });
    const user = userEvent.setup();
    renderWithProviders(<V3DeliveryTab view={v3View()} projectId="demo" benchId={4} />);
    await user.click(within(unitElement("WU-005")).getByRole("button"));

    expect(server.requests(FETCH_DELIVERY_V3_TIMELINE)).toEqual([
      { path: "/projects/demo/benches/4/delivery/v3/timeline?unit=WU-005" },
    ]);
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
    expect(shownRegions()).not.toContain("stack-board");

    await user.click(screen.getByRole("button", { name: "Back to the board" }));
    expect(shownRegions()).toContain("stack-board");
  });

  it("shows the row Owes with the obligation of the unit and the panel Rounds with the result of each round", async () => {
    const record = deliveryV3Record();
    const view: DeliveryV3View = {
      ...v3View(),
      record: {
        ...record,
        units: record.units.map((unit) => (unit.id === "WU-005" ? { ...unit, rounds: 2 } : unit)),
      },
    };
    server.answer(FETCH_DELIVERY_V3_TIMELINE, {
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
    await user.click(within(unitElement("WU-005")).getByRole("button"));

    expect(screen.getByTestId("unit-owes")).toHaveTextContent("owes code · coder, round 1 of 3");
    const rounds = screen.getByTestId("unit-rounds");
    expect(within(rounds).getByRole("heading")).toHaveTextContent("Rounds 2 of 3");
    await waitFor(() =>
      expect(rounds.querySelector('[data-round="1"]')).toHaveTextContent("Round 1agent returned"),
    );
    expect(rounds.querySelector('[data-round="2"]')).toHaveTextContent("Round 2in progress");
  });

  it("keeps saying that the timeline cannot be read while it reads it again", async () => {
    useFakeClock();
    try {
      server.answer(FETCH_DELIVERY_V3_TIMELINE, NOT_V3);
      const user = userEvent.setup();
      renderWithProviders(<V3DeliveryTab view={v3View()} projectId="demo" benchId={4} />);
      await user.click(within(unitElement("WU-003")).getByRole("button"));
      expect(await screen.findByRole("alert")).toBeInTheDocument();

      // The next read does not answer yet.
      server.hold(FETCH_DELIVERY_V3_TIMELINE);
      await passTime(DELIVERY_VIEW_REFETCH_MS);

      expect(server.requests(FETCH_DELIVERY_V3_TIMELINE)).toHaveLength(2);
      expect(screen.getByRole("alert")).toHaveTextContent(
        "The timeline of this unit cannot be read now",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the facts of the unit when its timeline cannot be read", async () => {
    server.answer(FETCH_DELIVERY_V3_TIMELINE, NOT_V3);
    const user = userEvent.setup();
    renderWithProviders(<V3DeliveryTab view={v3View()} projectId="demo" benchId={4} />);
    await user.click(within(unitElement("WU-003")).getByRole("button"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The timeline of this unit cannot be read now",
    );
    expect(screen.getByTestId("unit-owes")).toHaveTextContent("nothing");
    expect(screen.getByTestId("unit-merge-first")).toHaveTextContent("WU-002 must merge first");
    expect(screen.getByTestId("unit-wait")).toHaveTextContent(
      "waits for the units it depends on · 10 min ago · on WU-002",
    );
    const rounds = screen.getByTestId("unit-rounds");
    expect(within(rounds).getByText("No round yet")).toBeInTheDocument();
    expect(rounds).toHaveTextContent("At the limit, the kernel asks you");
  });

  it("says that a delivery in auto mode gives more rounds by itself", async () => {
    server.answer(FETCH_DELIVERY_V3_TIMELINE, { events: [] });
    const view = v3View(deliveryV3Record({ contract: "3.3.0", mode: "auto" }));
    renderWithProviders(<V3DeliveryTab view={view} projectId="demo" benchId={4} />);
    await userEvent.click(within(unitElement("WU-003")).getByRole("button"));
    expect(screen.getByRole("region", { name: /^Rounds/ })).toHaveTextContent(
      "At the limit, the delivery gives more rounds by itself",
    );
  });

  it("dcb_wu_029_keeps_the_pull_request_of_a_unit_with_no_layer_and_shows_each_time_in_utc", async () => {
    server.answer(FETCH_DELIVERY_V3_TIMELINE, {
      events: [{ ...(EVENTS[0] as DeliveryV3Event), at: "2026-12-15T11:31:00+02:00" }],
    });
    const record = deliveryV3Record();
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
    server.answer(FETCH_DELIVERY_V3_TIMELINE, { events: [] });
    const record = deliveryV3Record();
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

  it("dcb_wu_029_shows_the_id_and_the_title_of_the_unit", async () => {
    server.answer(FETCH_DELIVERY_V3_TIMELINE, { events: [] });
    const user = userEvent.setup();
    renderWithProviders(<V3DeliveryTab view={v3View()} projectId="demo" benchId={4} />);
    await user.click(within(unitElement("WU-005")).getByRole("button"));
    const title = screen.getByTestId("unit-title");
    const title005 = deliveryV3Record().plan.units.find((unit) => unit.id === "WU-005")?.title;
    expect(title).toHaveTextContent(`WU-005${title005 ?? ""}`);
  });

  it("dcb_wu_029_shows_the_facts_of_the_unit", async () => {
    server.answer(FETCH_DELIVERY_V3_TIMELINE, { events: [] });
    const user = userEvent.setup();
    renderWithProviders(<V3DeliveryTab view={v3View()} projectId="demo" benchId={4} />);
    await user.click(within(unitElement("WU-005")).getByRole("button"));
    expect(screen.getByTestId("unit-state")).toHaveTextContent("started");
    expect(screen.getByTestId("unit-stack")).toHaveTextContent("s2, above WU-004");
    // The model and the effort of the unit; its role shows with what it owes.
    expect(screen.getByTestId("unit-agent")).toHaveTextContent(/^\S+, \S+$/);
    expect(screen.getByTestId("unit-agent")).not.toHaveTextContent("coder");
    expect(screen.getByTestId("unit-needs")).toHaveTextContent("WU-004");
    expect(factOf("Needed by")).toHaveTextContent(/^WU-006$/);
    // What the unit cost so far, against the estimate of the plan.
    expect(factOf("Cost")).toHaveTextContent(/^USD 0\.80 of 2\.50$/);
    expect(factOf("Checks")).toHaveTextContent(/^none$/);
  });

  // The screen of `id`, in a delivery whose plan also has the unit WU-099: the
  // first unit of the plan with `patch`, and nothing about it in the record.
  function openWithUnplaced(id: string, patch: Partial<DeliveryV3Record["plan"]["units"][number]>) {
    server.answer(FETCH_DELIVERY_V3_TIMELINE, { events: [] });
    const record = deliveryV3Record();
    const [first] = record.plan.units;
    if (first === undefined) throw new Error("no unit in the plan");
    const units = [...record.plan.units, { ...first, ...patch, id: "WU-099" }];
    renderWithProviders(
      <V3DeliveryTab
        view={{ ...v3View(), record: { ...record, plan: { ...record.plan, units } } }}
        projectId="demo"
        benchId={4}
        initialView={{ name: "unit", unit: id }}
      />,
    );
  }

  it("names the trunk below the first layer of a stack", () => {
    openWithUnplaced("WU-004", {});
    expect(factOf("Stack")).toHaveTextContent(/^s2, on the trunk$/);
  });

  it("names only the stack of a unit that has no layer", () => {
    openWithUnplaced("WU-099", { stack: "s2" });
    expect(factOf("Stack")).toHaveTextContent(/^s2$/);
  });

  it("says what a unit has not, for a unit that the plan names and the record does not", () => {
    openWithUnplaced("WU-099", {
      stack: null,
      depends_on: [],
      role: null,
      model: null,
      effort: null,
    });
    expect(factOf("State")).toHaveTextContent(/^not in the record$/);
    expect(factOf("Waits for")).toHaveTextContent(/^nothing$/);
    expect(factOf("Owes")).toHaveTextContent(/^nothing$/);
    expect(factOf("Stack")).toHaveTextContent(/^no stack$/);
    expect(factOf("Agent")).toHaveTextContent(/^no agent in the plan$/);
    expect(factOf("Cost")).toHaveTextContent(/^no cost in the record$/);
    expect(factOf("Needs")).toHaveTextContent(/^no unit$/);
    expect(factOf("Needed by")).toHaveTextContent(/^no unit$/);
    expect(factOf("Layer")).toHaveTextContent(/^no layer$/);
  });
});
