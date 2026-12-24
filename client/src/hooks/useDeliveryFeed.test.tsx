import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, waitFor } from "@testing-library/react";
import {
  DELIVERY_EVENT_SCHEMA_ID,
  DELIVERY_EVENT_SCHEMA_VERSION,
  type DeliveryEvent,
} from "@roubo/shared/delivery-observation-contract";
import type { DeliverySnapshot } from "@roubo/shared/delivery-reducer";
import { makeQueryClient, renderHookWithProviders } from "../test/renderWithProviders";
import { useDeliveryFeed } from "./useDeliveryFeed";
import { useNotificationStream } from "./useNotificationStream";
import { deliverySnapshot } from "../test/delivery-fixtures";
import { server } from "../test/fake-server";

const FETCH_DELIVERY = "GET /projects/:projectId/benches/:benchId/delivery";
const FETCH_DELIVERY_EVENTS = "GET /projects/:projectId/benches/:benchId/delivery/events";

const snapshot = (seq: number, gap?: DeliverySnapshot["gap"]) =>
  deliverySnapshot(seq, { deliveryId: "d1", ...(gap !== undefined && { gap }) });

function event(seq: number, unitId = "C", deliveryId = "d1"): DeliveryEvent {
  return {
    $schema: DELIVERY_EVENT_SCHEMA_ID,
    schemaVersion: DELIVERY_EVENT_SCHEMA_VERSION,
    delivery_id: deliveryId,
    type: "unit.changed",
    seq,
    ts: "2026-10-16T09:40:00Z",
    unit_id: unitId,
    payload: { status: "running" },
  };
}

interface MockSource {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  onopen: ((event: Event) => void) | null;
  readyState: number;
  close: () => void;
}

let source: MockSource;

beforeEach(() => {
  vi.stubGlobal(
    "EventSource",
    vi.fn(function MockEventSource() {
      source = { onmessage: null, onerror: null, onopen: null, readyState: 1, close: vi.fn() };
      return source;
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function fireFrame(seq: number): void {
  source.onmessage?.({
    data: JSON.stringify({
      type: "delivery",
      projectId: "p1",
      benchId: 1,
      change: "snapshot",
      seq,
    }),
  } as MessageEvent);
}

describe("useDeliveryFeed", () => {
  it("fetches the snapshot and the unit's events on mount", async () => {
    server.answer(FETCH_DELIVERY, snapshot(9));
    server.answer(FETCH_DELIVERY_EVENTS, {
      events: [event(8), event(9)],
      acceptedSeq: 9,
    });

    const { result } = renderHookWithProviders(() => useDeliveryFeed("p1", 1, { unit: "C" }));

    await waitFor(() => expect(result.current.snapshot.data?.seq).toBe(9));
    await waitFor(() => expect(result.current.events.data?.acceptedSeq).toBe(9));
    expect(server.requests(FETCH_DELIVERY)).toHaveLength(1);
    expect(server.requests(FETCH_DELIVERY_EVENTS)).toEqual([
      { path: "/projects/p1/benches/1/delivery/events?unit=C" },
    ]);
    expect(result.current.events.data?.events.map((e) => e.seq)).toEqual([8, 9]);
  });

  it("reads the snapshot again and the events whole on a stream gap", async () => {
    server.answer(FETCH_DELIVERY, snapshot(9, { expected: 10, got: 12 }), snapshot(12));
    server.answer(FETCH_DELIVERY_EVENTS, {
      events: [event(9)],
      acceptedSeq: 9,
    });

    const { result } = renderHookWithProviders(() => useDeliveryFeed("p1", 1));

    await waitFor(() => expect(result.current.snapshot.data?.seq).toBe(12));
    expect(server.requests(FETCH_DELIVERY)).toHaveLength(2);
    expect(result.current.snapshot.data?.gap).toBeUndefined();
    // After the reset the list is read with no `after`: none of it is kept.
    await waitFor(() => expect(server.requests(FETCH_DELIVERY_EVENTS)).toHaveLength(2));
    expect(server.requests(FETCH_DELIVERY_EVENTS)).toEqual([
      { path: "/projects/p1/benches/1/delivery/events" },
      { path: "/projects/p1/benches/1/delivery/events" },
    ]);
  });

  it("applies a delivery frame: the snapshot is read again and the new events appended", async () => {
    const queryClient = makeQueryClient();
    server.answer(FETCH_DELIVERY, snapshot(9));
    server.answer(FETCH_DELIVERY_EVENTS, {
      events: [event(8), event(9)],
      acceptedSeq: 9,
    });

    const { result } = renderHookWithProviders(
      () => {
        useNotificationStream();
        return useDeliveryFeed("p1", 1, { unit: "C" });
      },
      { queryClient },
    );
    await waitFor(() => expect(result.current.events.data?.acceptedSeq).toBe(9));

    server.answer(FETCH_DELIVERY, snapshot(11));
    server.answer(FETCH_DELIVERY_EVENTS, {
      events: [event(11)],
      acceptedSeq: 11,
    });
    act(() => fireFrame(11));

    await waitFor(() => expect(result.current.snapshot.data?.seq).toBe(11));
    await waitFor(() => expect(result.current.events.data?.acceptedSeq).toBe(11));
    expect(server.requests(FETCH_DELIVERY_EVENTS)[1].path).toBe(
      "/projects/p1/benches/1/delivery/events?after=9&unit=C",
    );
    expect(result.current.events.data?.events.map((e) => e.seq)).toEqual([8, 9, 11]);

    // A frame at the seq the client holds changes nothing.
    act(() => fireFrame(11));
    expect(server.requests(FETCH_DELIVERY)).toHaveLength(2);
  });

  it("reads the events whole when the bench's log started again", async () => {
    const queryClient = makeQueryClient();
    server.answer(FETCH_DELIVERY, snapshot(9));
    server.answer(FETCH_DELIVERY_EVENTS, {
      events: [event(8), event(9)],
      acceptedSeq: 9,
    });

    const { result } = renderHookWithProviders(
      () => {
        useNotificationStream();
        return useDeliveryFeed("p1", 1);
      },
      { queryClient },
    );
    await waitFor(() => expect(result.current.events.data?.acceptedSeq).toBe(9));

    server.answer(FETCH_DELIVERY, snapshot(12));
    server.answer(
      FETCH_DELIVERY_EVENTS,
      { events: [event(10, "C", "d2")], acceptedSeq: 10 },
      {
        events: [event(1, "C", "d2"), event(2, "C", "d2")],
        acceptedSeq: 2,
      },
    );
    act(() => fireFrame(12));

    await waitFor(() => expect(result.current.events.data?.acceptedSeq).toBe(2));
    expect(result.current.events.data?.events.map((e) => [e.delivery_id, e.seq])).toEqual([
      ["d2", 1],
      ["d2", 2],
    ]);
  });
});
