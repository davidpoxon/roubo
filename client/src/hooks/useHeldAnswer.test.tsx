import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { passTime, useFakeClock } from "../test/fake-clock";
import { renderHookWithProviders } from "../test/renderWithProviders";
import { useAllBenches, useBenchDetail, useProjectBenches } from "./useBenches";
import { DELIVERY_TIME_REFETCH_MS, useDelivery, useDeliveryTime } from "./useDelivery";
import { usePlugins } from "./usePlugins";
import { deliverySnapshot, noDeliveryTime } from "../test/delivery-fixtures";
import { refusal, server } from "../test/fake-server";
import { makeBench } from "../test/projects";

const POLL_MS = 5_000;

type Route = Parameters<typeof server.hold>[0];
type AnswerOf<R extends Route> = Parameters<ReturnType<typeof server.hold<R>>["release"]>[0];

/** Hold each read open, as the network does, until the test gives its failure or its `data`. */
function openReads<R extends Route>(route: R, data: AnswerOf<R>) {
  let read = server.hold(route);
  const release = (answer: AnswerOf<R>) =>
    act(async () => {
      const held = read;
      read = server.hold(route);
      held.release(answer);
      await vi.advanceTimersByTimeAsync(1);
    });
  return {
    /** The data as the client reads it: JSON has no field that is undefined. */
    data: JSON.parse(JSON.stringify(data)) as unknown,
    count: () => server.requests(route).length,
    fail: (message: string) => release(refusal(500, { error: message })),
    answer: () => release(data),
  };
}

const FETCH_DELIVERY = "GET /projects/:projectId/benches/:benchId/delivery";
const FETCH_DELIVERY_TIME = "GET /projects/:projectId/benches/:benchId/delivery/time";

beforeEach(() => {
  useFakeClock();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a read on an interval that answers with an error", () => {
  it.each<{
    name: string;
    open: () => ReturnType<typeof openReads>;
    use: () => unknown;
    every?: number;
  }>([
    {
      name: "the delivery",
      open: () => openReads(FETCH_DELIVERY, deliverySnapshot(7)),
      use: () => useDelivery("demo", 1),
    },
    {
      name: "the time split",
      open: () => openReads(FETCH_DELIVERY_TIME, noDeliveryTime()),
      use: () => useDeliveryTime("demo", 1, 7),
      every: DELIVERY_TIME_REFETCH_MS,
    },
    {
      name: "the bench",
      open: () => openReads("GET /projects/:projectId/benches/:benchId", makeBench()),
      use: () => useBenchDetail("demo", 1),
    },
    {
      name: "the benches of a project",
      open: () => openReads("GET /projects/:projectId/benches", [makeBench()]),
      use: () => useProjectBenches("demo"),
    },
    {
      name: "all benches",
      open: () => openReads("GET /benches", [makeBench()]),
      use: () => useAllBenches(),
    },
    {
      name: "the plugins",
      open: () => openReads("GET /plugins", { hostApiVersion: "1.0.0", plugins: [] }),
      use: () => usePlugins(),
    },
  ])(
    "holds the error of $name while it reads again, until it has data",
    async ({ open, use, every = POLL_MS }) => {
      const reads = open();
      const { result } = renderHookWithProviders<unknown, unknown>(use);
      expect(result.current).toMatchObject({ isPending: true, error: null });

      await reads.fail("not there");
      expect(result.current).toMatchObject({ isPending: false, error: { message: "not there" } });

      await passTime(every);
      expect(reads.count()).toBe(2);
      expect(result.current).toMatchObject({ isPending: false, error: { message: "not there" } });

      await reads.answer();
      expect(result.current).toMatchObject({ isPending: false, error: null, data: reads.data });
    },
  );

  it("holds the error of a new time split over the split that it read before", async () => {
    const reads = openReads(FETCH_DELIVERY_TIME, noDeliveryTime());
    const { rerender, result } = renderHookWithProviders<unknown, { seq: number }>(
      ({ seq }) => useDeliveryTime("demo", 1, seq),
      { initialProps: { seq: 1 } },
    );
    await reads.answer();

    rerender({ seq: 2 });
    expect(result.current).toMatchObject({ data: noDeliveryTime(), error: null });
    await reads.fail("unreadable");
    expect(result.current).toMatchObject({ error: { message: "unreadable" } });

    await passTime(DELIVERY_TIME_REFETCH_MS);
    expect(reads.count()).toBe(3);
    expect(result.current).toMatchObject({ data: undefined, error: { message: "unreadable" } });
  });

  it("does not show the error of one bench on a bench that it has not read yet", async () => {
    const reads = openReads(FETCH_DELIVERY, deliverySnapshot(7));
    const { rerender, result } = renderHookWithProviders(
      ({ benchId }: { benchId: number }) => useDelivery("demo", benchId),
      { initialProps: { benchId: 1 } },
    );
    await reads.fail("not there");
    expect(result.current.isError).toBe(true);

    rerender({ benchId: 2 });
    expect(result.current.isPending).toBe(true);
  });
});
