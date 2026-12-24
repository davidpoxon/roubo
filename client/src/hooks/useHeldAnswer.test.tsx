import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { passTime, useFakeClock } from "../test/fake-clock";
import { renderHookWithProviders } from "../test/renderWithProviders";
import { useAllBenches, useBenchDetail, useProjectBenches } from "./useBenches";
import { DELIVERY_TIME_REFETCH_MS, useDelivery, useDeliveryTime } from "./useDelivery";
import { usePlugins } from "./usePlugins";
import { refusal, server } from "../test/fake-server";

const POLL_MS = 5_000;

type Route = Parameters<typeof server.requests>[0];

/** Hold each read open, as the network does, until the test answers it. */
function openReads(route: Route) {
  let read = server.hold(route);
  const release = (answer: unknown) =>
    act(async () => {
      const held = read;
      read = server.hold(route);
      held.release(answer as never);
      await vi.advanceTimersByTimeAsync(1);
    });
  return {
    count: () => server.requests(route).length,
    fail: (message: string) => release(refusal(500, { error: message })),
    answer: release,
  };
}

beforeEach(() => {
  useFakeClock();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a read on an interval that answers with an error", () => {
  it.each<{ name: string; read: Route; use: () => unknown; every?: number }>([
    {
      name: "the delivery",
      read: "GET /projects/:projectId/benches/:benchId/delivery",
      use: () => useDelivery("demo", 1),
    },
    {
      name: "the time split",
      read: "GET /projects/:projectId/benches/:benchId/delivery/time",
      use: () => useDeliveryTime("demo", 1, 7),
      every: DELIVERY_TIME_REFETCH_MS,
    },
    {
      name: "the bench",
      read: "GET /projects/:projectId/benches/:benchId",
      use: () => useBenchDetail("demo", 1),
    },
    {
      name: "the benches of a project",
      read: "GET /projects/:projectId/benches",
      use: () => useProjectBenches("demo"),
    },
    { name: "all benches", read: "GET /benches", use: () => useAllBenches() },
    { name: "the plugins", read: "GET /plugins", use: () => usePlugins() },
  ])(
    "holds the error of $name while it reads again, until it has data",
    async ({ read, use, every = POLL_MS }) => {
      const reads = openReads(read);
      const { result } = renderHookWithProviders<unknown, unknown>(use);
      expect(result.current).toMatchObject({ isPending: true, error: null });

      await reads.fail("not there");
      expect(result.current).toMatchObject({ isPending: false, error: { message: "not there" } });

      await passTime(every);
      expect(reads.count()).toBe(2);
      expect(result.current).toMatchObject({ isPending: false, error: { message: "not there" } });

      await reads.answer([]);
      expect(result.current).toMatchObject({ isPending: false, error: null, data: [] });
    },
  );

  it("holds the error of a new time split over the split that it read before", async () => {
    const reads = openReads("GET /projects/:projectId/benches/:benchId/delivery/time");
    const { rerender, result } = renderHookWithProviders<unknown, { seq: number }>(
      ({ seq }) => useDeliveryTime("demo", 1, seq),
      { initialProps: { seq: 1 } },
    );
    await reads.answer({ open: true });

    rerender({ seq: 2 });
    expect(result.current).toMatchObject({ data: { open: true }, error: null });
    await reads.fail("unreadable");
    expect(result.current).toMatchObject({ error: { message: "unreadable" } });

    await passTime(DELIVERY_TIME_REFETCH_MS);
    expect(reads.count()).toBe(3);
    expect(result.current).toMatchObject({ data: undefined, error: { message: "unreadable" } });
  });

  it("does not show the error of one bench on a bench that it has not read yet", async () => {
    const reads = openReads("GET /projects/:projectId/benches/:benchId/delivery");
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
