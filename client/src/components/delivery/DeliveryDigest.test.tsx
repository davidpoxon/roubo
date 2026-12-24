import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Bench } from "@roubo/shared";
import {
  deriveDeliveryDigest,
  type DeliveryDigest,
  type DeliveryDigestEntry,
} from "@roubo/shared/delivery-digest";
import {
  DELIVERY_EVENT_SCHEMA_ID,
  DELIVERY_EVENT_SCHEMA_VERSION,
  type DeliveryEvent,
  type DeliveryRecord,
} from "@roubo/shared/delivery-observation-contract";
import { foldDelivery } from "@roubo/shared/delivery-reducer";
import { makeQueryClient, renderWithProviders } from "../../test/renderWithProviders";
import { fourUnitRecord } from "../../test/delivery-fixtures";
import { server } from "../../test/fake-server";
import { noDeliveryTime } from "../../test/delivery-fixtures";

import DeliveryTabPanel from "./DeliveryTabPanel";
import { returnToMap } from "../../test/delivery-views";

const FETCH_DELIVERY = "GET /projects/:projectId/benches/:benchId/delivery";
const FETCH_DELIVERY_DIGEST = "GET /projects/:projectId/benches/:benchId/delivery/digest";
const MARK_DELIVERY_DIGEST_SEEN = "POST /projects/:projectId/benches/:benchId/delivery/digest/seen";

const bench = {
  id: 3,
  projectId: "demo",
  variant: "specbench",
  status: "active",
  focusedSpecPath: "/repos/demo/.specifications/fixture-spec",
  deliveryBindMode: "launch",
} as unknown as Bench;

function event(
  seq: number,
  type: string,
  payload: Record<string, unknown>,
  unitId?: string,
): DeliveryEvent {
  return {
    $schema: DELIVERY_EVENT_SCHEMA_ID,
    schemaVersion: DELIVERY_EVENT_SCHEMA_VERSION,
    delivery_id: "demo-delivery-1",
    type,
    seq,
    ts: "2026-10-16T10:00:00Z",
    ...(unitId !== undefined && { unit_id: unitId }),
    payload,
  };
}

// The record at seq 7, the operator's last view, and a unit done, a decision
// raised and a gate reached since.
const EVENTS = [
  event(8, "unit.changed", { status: "done" }, "A"),
  event(9, "decision.raised", {
    decision_id: "decision-3",
    question: "Keep the cache per unit or per stack?",
    options: ["per unit", "per stack"],
    default: "per unit",
  }),
  event(10, "decision.raised", {
    decision_id: "decision-4",
    question: "Name the flag --fast or --quick?",
    options: ["--fast", "--quick"],
    default: "--fast",
  }),
  event(11, "gate.reached", { gate_id: "gate-after-b" }),
];

function digestAt(lastViewedSeq: number | null, events = EVENTS): DeliveryDigest {
  return deriveDeliveryDigest({ record: fourUnitRecord(), events, lastViewedSeq });
}

// The four units with decisions in each place a digest link can show: one
// answered (off every pile), two open on the decision pile, and two unreviewed
// agent decisions on the review pile; and one drift entry.
function decisionsRecord(): DeliveryRecord {
  const record = fourUnitRecord();
  const asked = (id: string, unitId: string, raisedAt: string, status: string) => ({
    id,
    question: `Question of ${id}?`,
    options: ["first", "second"],
    default: "first",
    status,
    unit_id: unitId,
    raised_at: raisedAt,
  });
  const decided = (id: string, unitId: string, decidedAt: string) => ({
    ...asked(id, unitId, "2026-10-16T09:00:00Z", "decided"),
    author: "agent",
    chosen: "first",
    rationale: "The fixture needs one.",
    review: { status: "unreviewed" },
    decided_at: decidedAt,
  });
  return {
    ...record,
    review: { status: "pending", unreviewed: ["decision-5", "decision-6"] },
    decisions: [
      asked("decision-1", "B", "2026-10-16T09:01:00Z", "answered"),
      asked("decision-3", "A", "2026-10-16T09:03:00Z", "open"),
      asked("decision-4", "A", "2026-10-16T09:04:00Z", "open"),
      decided("decision-5", "C", "2026-10-16T09:20:00Z"),
      decided("decision-6", "C", "2026-10-16T09:10:00Z"),
    ],
    drift: [
      {
        kind: "spec",
        detail: "prd.md changed",
        summary: "A requirement was reworded",
        detected_at: "2026-10-16T09:30:00Z",
      },
    ],
  };
}

function handDigest(entries: DeliveryDigestEntry[]): DeliveryDigest {
  return { lastViewedSeq: 5, seq: 7, source: "events", entries };
}

function decisionDigestEntry(id: string, status: string): DeliveryDigestEntry {
  return {
    kind: "decision",
    id,
    label: `Question of ${id}?`,
    status,
    previousStatus: null,
    events: ["decision.raised"],
  };
}

beforeEach(() => {
  server.answer("GET /projects/:projectId/benches/:benchId/delivery/time", noDeliveryTime());
  localStorage.clear();
  server.answer(FETCH_DELIVERY, foldDelivery({ record: fourUnitRecord(), events: EVENTS }));
  server.answer("GET /projects/:projectId/benches/:benchId/delivery/crosscheck", {
    disagreements: [],
    refreshedAt: null,
    sourceError: null,
  });
  server.answer(MARK_DELIVERY_DIGEST_SEEN);
  server.answer("GET /projects/:projectId/benches/:benchId/terminals", []);
  server.answer("GET /projects/:projectId/benches/:benchId/delivery/events", {
    events: [],
    acceptedSeq: 11,
  });
  server.answer(
    "GET /projects/:projectId/benches/:benchId/delivery/units/:unitId/diff",
    ({ params }) => ({
      unit: params.unitId,
      base: null,
      head: null,
      diff: "",
      truncated: false,
    }),
  );
});

afterEach(() => {
  cleanup();
});

describe("Since-you-left digest", () => {
  it("SB-TC-023 lists the changes since the last view grouped by unit, decision and gate", async () => {
    server.answer(FETCH_DELIVERY_DIGEST, digestAt(7));
    renderWithProviders(<DeliveryTabPanel bench={bench} />);

    // Step 2: on reopen the digest lists the three kinds of change.
    const digest = await screen.findByTestId("delivery-digest");
    expect(within(digest).getByTestId("delivery-digest-unit")).toHaveTextContent("Base");
    expect(within(digest).getByTestId("delivery-digest-unit")).toHaveTextContent("running to done");
    expect(within(digest).getByTestId("delivery-digest-decision")).toHaveTextContent(
      "Keep the cache per unit or per stack?",
    );
    expect(within(digest).getByTestId("delivery-digest-gate")).toHaveTextContent("gate-after-b");
    expect(within(digest).queryByTestId("delivery-digest-drift")).not.toBeInTheDocument();
    // A digest with entries is not marked seen until it is dismissed.
    expect(server.requests(MARK_DELIVERY_DIGEST_SEEN)).toEqual([]);
  });

  it("SB-TC-023 a unit entry and a gate entry each open their drill-in, and the return to the map gives the focus back", async () => {
    server.answer(FETCH_DELIVERY_DIGEST, digestAt(7));
    const user = userEvent.setup();
    renderWithProviders(<DeliveryTabPanel bench={bench} />);
    const digest = await screen.findByRole("region", { name: "Since you left" });

    // A unit entry opens the unit's drill-in, and the return to the map puts
    // the focus back on the entry.
    await user.click(within(digest).getByRole("button", { name: "Open unit A" }));
    expect(await screen.findByRole("region", { name: "Unit A" })).toBeInTheDocument();
    await returnToMap(user);
    expect(within(digest).getByRole("button", { name: "Open unit A" })).toHaveFocus();

    // A gate entry opens the gate's drill-in.
    await user.click(within(digest).getByRole("button", { name: "Open gate gate-after-b" }));
    expect(await screen.findByRole("region", { name: "Gate gate-after-b" })).toBeInTheDocument();
    await returnToMap(user);
    expect(within(digest).getByRole("button", { name: "Open gate gate-after-b" })).toHaveFocus();
  });

  it("SB-TC-023 a decision entry opens the decisions view and puts its card on top of the pile", async () => {
    server.answer(FETCH_DELIVERY_DIGEST, digestAt(7));
    const user = userEvent.setup();
    renderWithProviders(<DeliveryTabPanel bench={bench} />);
    const digest = await screen.findByRole("region", { name: "Since you left" });

    // A decision entry opens the decisions view, raises its card to the top of
    // the pile and focuses the pile.
    await user.click(within(digest).getByRole("button", { name: "Show decision decision-4" }));
    await waitFor(() =>
      expect(screen.getByTestId("decision-card-decision-4")).toHaveAttribute(
        "data-position",
        "top",
      ),
    );
    expect(screen.getByTestId("delivery-decision-pile-target")).toHaveFocus();
    // The decision link shows the decisions view in place of the map.
    expect(screen.getByRole("region", { name: "Decisions and steering" })).toBeVisible();
    expect(screen.getByTestId("delivery-view-map")).not.toBeVisible();
  });

  it("SB-TC-023 a dismissed digest does not reappear until new events arrive", async () => {
    server.answer(FETCH_DELIVERY_DIGEST, digestAt(7), digestAt(11));
    const user = userEvent.setup();
    const queryClient = makeQueryClient();
    const first = renderWithProviders(<DeliveryTabPanel bench={bench} />, { queryClient });

    // Step 3: dismiss the digest; it is marked seen at the seq it was read at.
    const digest = await screen.findByTestId("delivery-digest");
    await user.click(within(digest).getByRole("button", { name: "Dismiss" }));
    await waitFor(() =>
      expect(server.requests(MARK_DELIVERY_DIGEST_SEEN)).toEqual([
        { path: "/projects/demo/benches/3/delivery/digest/seen", body: { seq: 11 } },
      ]),
    );
    await waitFor(() => expect(screen.queryByTestId("delivery-digest")).not.toBeInTheDocument());

    // Reopened with no new event, it stays away.
    first.unmount();
    renderWithProviders(<DeliveryTabPanel bench={bench} />, { queryClient });
    await screen.findByTestId("delivery-snapshot");
    await waitFor(() => expect(server.requests(FETCH_DELIVERY_DIGEST)).toHaveLength(3));
    expect(screen.queryByTestId("delivery-digest")).not.toBeInTheDocument();
    cleanup();

    // A new event arrives, and the next reopen shows it.
    const later = [...EVENTS, event(12, "unit.changed", { status: "running" }, "B")];
    server.answer(FETCH_DELIVERY, foldDelivery({ record: fourUnitRecord(), events: later }));
    server.answer(FETCH_DELIVERY_DIGEST, digestAt(11, later));
    renderWithProviders(<DeliveryTabPanel bench={bench} />, { queryClient });
    const again = await screen.findByTestId("delivery-digest");
    expect(within(again).getByRole("button", { name: "Open unit B" })).toBeInTheDocument();
    expect(within(again).queryByRole("button", { name: "Open unit A" })).not.toBeInTheDocument();
  });

  it("SB-TC-023 a decision that left the pile links to its unit, never to another decision's card", async () => {
    server.answer(FETCH_DELIVERY, foldDelivery({ record: decisionsRecord(), events: [] }));
    server.answer(
      FETCH_DELIVERY_DIGEST,
      handDigest([
        decisionDigestEntry("decision-3", "open"),
        decisionDigestEntry("decision-1", "answered"),
      ]),
    );
    const user = userEvent.setup();
    renderWithProviders(<DeliveryTabPanel bench={bench} />);
    const digest = await screen.findByTestId("delivery-digest");

    // decision-4 is the newest open decision, so it is on top until a raise.
    expect(screen.getByTestId("decision-card-decision-4")).toHaveAttribute("data-position", "top");
    await user.click(within(digest).getByRole("button", { name: "Show decision decision-3" }));
    await waitFor(() =>
      expect(screen.getByTestId("decision-card-decision-3")).toHaveAttribute(
        "data-position",
        "top",
      ),
    );

    // decision-1 was answered since the last view: its link opens the drill-in
    // of its unit, and the pile keeps decision-3 on top.
    await returnToMap(user);
    await user.click(within(digest).getByRole("button", { name: "Show decision decision-1" }));
    expect(await screen.findByRole("region", { name: "Unit B" })).toBeInTheDocument();
    expect(screen.getByTestId("decision-card-decision-3")).toHaveAttribute("data-position", "top");
    expect(screen.queryByTestId("decision-card-decision-1")).not.toBeInTheDocument();
  });

  it("SB-TC-023 an unreviewed agent decision links to its review card", async () => {
    server.answer(FETCH_DELIVERY, foldDelivery({ record: decisionsRecord(), events: [] }));
    server.answer(
      FETCH_DELIVERY_DIGEST,
      handDigest([decisionDigestEntry("decision-5", "decided")]),
    );
    const user = userEvent.setup();
    renderWithProviders(<DeliveryTabPanel bench={bench} />);
    const digest = await screen.findByTestId("delivery-digest");

    // decision-6 was decided first, so its review card is on top until a raise.
    expect(screen.getByTestId("review-card-decision-6")).toHaveAttribute("data-position", "top");
    await user.click(within(digest).getByRole("button", { name: "Show decision decision-5" }));
    await waitFor(() =>
      expect(screen.getByTestId("review-card-decision-5")).toHaveAttribute("data-position", "top"),
    );
    await waitFor(() => expect(screen.getByTestId("review-card-decision-5")).toHaveFocus());
    // The raised card keeps the focus once the decisions view has shown: the
    // switch from the map does not move it elsewhere.
    expect(screen.getByRole("region", { name: "Decisions and steering" })).toBeVisible();
    expect(screen.getByTestId("delivery-view-map")).not.toBeVisible();
    expect(screen.getByTestId("review-card-decision-5")).toHaveFocus();
  });

  it("SB-TC-023 a drift entry brings the drift ledger into view and focus", async () => {
    server.answer(FETCH_DELIVERY, foldDelivery({ record: decisionsRecord(), events: [] }));
    server.answer(
      FETCH_DELIVERY_DIGEST,
      handDigest([
        {
          kind: "drift",
          id: "drift-0",
          label: "A requirement was reworded",
          status: "spec",
          previousStatus: null,
          events: ["drift.detected"],
        },
      ]),
    );
    const user = userEvent.setup();
    renderWithProviders(<DeliveryTabPanel bench={bench} />);
    const digest = await screen.findByTestId("delivery-digest");
    expect(within(digest).getByTestId("delivery-digest-drift")).toHaveTextContent(
      "A requirement was reworded",
    );
    expect(within(digest).queryByTestId("delivery-digest-from-record")).not.toBeInTheDocument();

    await user.click(
      within(digest).getByRole("button", { name: "Show drift entry A requirement was reworded" }),
    );
    expect(screen.getByTestId("delivery-drift-ledger-target")).toHaveFocus();
    // The drift link shows the cost view in place of the map.
    expect(screen.getByRole("region", { name: "Cost, health and controls" })).toBeVisible();
    expect(screen.getByTestId("delivery-view-map")).not.toBeVisible();
  });

  it("SB-TC-023 a digest read from the record says so", async () => {
    server.answer(FETCH_DELIVERY_DIGEST, {
      ...digestAt(7),
      lastViewedSeq: 3,
      source: "record",
    });
    renderWithProviders(<DeliveryTabPanel bench={bench} />);
    const digest = await screen.findByTestId("delivery-digest");
    expect(digest).toHaveAttribute("data-source", "record");
    expect(within(digest).getByTestId("delivery-digest-from-record")).toHaveTextContent(
      "no longer in the event log",
    );
  });

  it("SB-TC-023 the events that arrive while no digest shows are marked seen as the tab closes", async () => {
    server.answer(FETCH_DELIVERY_DIGEST, digestAt(11));
    const queryClient = makeQueryClient();
    const view = renderWithProviders(<DeliveryTabPanel bench={bench} />, { queryClient });
    await screen.findByTestId("delivery-snapshot");
    await waitFor(() => expect(server.requests(FETCH_DELIVERY_DIGEST)).toHaveLength(1));
    // The digest lists nothing and the server holds this seq: nothing to mark.
    expect(server.requests(MARK_DELIVERY_DIGEST_SEEN)).toEqual([]);

    // An event arrives live while the tab is open.
    const later = [...EVENTS, event(12, "unit.changed", { status: "running" }, "B")];
    server.answer(FETCH_DELIVERY, foldDelivery({ record: fourUnitRecord(), events: later }));
    await queryClient.invalidateQueries({ queryKey: ["delivery", "demo", 3] });
    await waitFor(() =>
      expect(queryClient.getQueryData<{ seq: number }>(["delivery", "demo", 3])?.seq).toBe(12),
    );
    expect(server.requests(MARK_DELIVERY_DIGEST_SEEN)).toEqual([]);

    view.unmount();
    expect(server.requests(MARK_DELIVERY_DIGEST_SEEN)).toEqual([
      { path: "/projects/demo/benches/3/delivery/digest/seen", body: { seq: 12 } },
    ]);
    expect(server.requests(MARK_DELIVERY_DIGEST_SEEN)).toHaveLength(1);
  });

  it("SB-TC-023 a digest left on screen is not marked seen as the tab closes", async () => {
    server.answer(FETCH_DELIVERY_DIGEST, digestAt(7));
    const view = renderWithProviders(<DeliveryTabPanel bench={bench} />);
    await screen.findByTestId("delivery-digest");
    view.unmount();
    expect(server.requests(MARK_DELIVERY_DIGEST_SEEN)).toEqual([]);
  });

  it("SB-TC-023 the first view marks the delivery seen, so the next digest starts from it", async () => {
    server.answer(FETCH_DELIVERY_DIGEST, digestAt(null));
    renderWithProviders(<DeliveryTabPanel bench={bench} />);

    await screen.findByTestId("delivery-snapshot");
    await waitFor(() =>
      expect(server.requests(MARK_DELIVERY_DIGEST_SEEN)).toEqual([
        { path: "/projects/demo/benches/3/delivery/digest/seen", body: { seq: 11 } },
      ]),
    );
    expect(server.requests(MARK_DELIVERY_DIGEST_SEEN)).toHaveLength(1);
    expect(screen.queryByTestId("delivery-digest")).not.toBeInTheDocument();
  });
});
