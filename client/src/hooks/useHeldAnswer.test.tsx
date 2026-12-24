import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { passTime, useFakeClock } from "../test/fake-clock";
import { renderHookWithProviders } from "../test/renderWithProviders";
import * as api from "../lib/api";
import { useBenchDetail } from "./useBenches";
import { useDelivery } from "./useDelivery";
import { usePlugins } from "./usePlugins";

vi.mock("../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/api")>();
  return { ...actual, fetchBench: vi.fn(), fetchDelivery: vi.fn(), fetchPlugins: vi.fn() };
});

const POLL_MS = 5_000;

type Read = typeof api.fetchBench | typeof api.fetchDelivery | typeof api.fetchPlugins;

/** Hold each read open, as the network does, until the test answers it. */
function openReads(read: Read) {
  const mock = vi.mocked(read as () => Promise<unknown>);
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
    { name: "the bench", read: api.fetchBench, use: () => useBenchDetail("demo", 1) },
    { name: "the plugins", read: api.fetchPlugins, use: () => usePlugins() },
  ])("holds the error of $name while it reads again, until it has data", async ({ read, use }) => {
    const reads = openReads(read);
    const { result } = renderHookWithProviders<unknown, unknown>(use);
    expect(result.current).toMatchObject({ isPending: true, error: null });

    await reads.fail("not there");
    expect(result.current).toMatchObject({ isPending: false, error: { message: "not there" } });

    await passTime(POLL_MS);
    expect(reads.count()).toBe(2);
    expect(result.current).toMatchObject({ isPending: false, error: { message: "not there" } });

    await reads.answer({ id: 1 });
    expect(result.current).toMatchObject({ isPending: false, error: null, data: { id: 1 } });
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
