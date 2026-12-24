import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { passTime, useFakeClock } from "../test/fake-clock";
import { renderHookWithProviders } from "../test/renderWithProviders";
import * as api from "../lib/api";
import { useAllBenches, useBenchDetail, useProjectBenches } from "./useBenches";
import { DELIVERY_TIME_REFETCH_MS, useDelivery, useDeliveryTime } from "./useDelivery";
import { usePlugins } from "./usePlugins";

vi.mock("../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/api")>();
  return {
    ...actual,
    fetchAllBenches: vi.fn(),
    fetchBench: vi.fn(),
    fetchBenches: vi.fn(),
    fetchDelivery: vi.fn(),
    fetchDeliveryTime: vi.fn(),
    fetchPlugins: vi.fn(),
  };
});

const POLL_MS = 5_000;

/** Hold each read open, as the network does, until the test answers it. */
function openReads(read: (...args: never[]) => Promise<unknown>) {
  const mock = vi.mocked(read);
  let settle: { resolve: (data: unknown) => void; reject: (error: Error) => void };
  mock.mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        settle = { resolve, reject };
      }),
  );
  return {
    count: () => mock.mock.calls.length,
    fail: (message: string) =>
      act(async () => {
        settle.reject(new Error(message));
        await vi.advanceTimersByTimeAsync(1);
      }),
    answer: (data: unknown) =>
      act(async () => {
        settle.resolve(data);
        await vi.advanceTimersByTimeAsync(1);
      }),
  };
}

beforeEach(() => {
  useFakeClock();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a read on an interval that answers with an error", () => {
  it.each([
    { name: "the delivery", read: api.fetchDelivery, use: () => useDelivery("demo", 1) },
    {
      name: "the time split",
      read: api.fetchDeliveryTime,
      use: () => useDeliveryTime("demo", 1, 7),
      every: DELIVERY_TIME_REFETCH_MS,
    },
    { name: "the bench", read: api.fetchBench, use: () => useBenchDetail("demo", 1) },
    {
      name: "the benches of a project",
      read: api.fetchBenches,
      use: () => useProjectBenches("demo"),
    },
    { name: "all benches", read: api.fetchAllBenches, use: () => useAllBenches() },
    { name: "the plugins", read: api.fetchPlugins, use: () => usePlugins() },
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
    const reads = openReads(api.fetchDeliveryTime);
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
    const reads = openReads(api.fetchDelivery);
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
