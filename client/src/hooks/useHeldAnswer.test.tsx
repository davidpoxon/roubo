import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { passTime, useFakeClock } from "../test/fake-clock";
import { renderHookWithProviders } from "../test/renderWithProviders";
import { useAllBenches, useBenchDetail, useProjectBenches } from "./useBenches";
import { usePlugins } from "./usePlugins";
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

const FETCH_BENCH = "GET /projects/:projectId/benches/:benchId";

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
  }>([
    {
      name: "the bench",
      open: () => openReads(FETCH_BENCH, makeBench()),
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
  ])("holds the error of $name while it reads again, until it has data", async ({ open, use }) => {
    const reads = open();
    const { result } = renderHookWithProviders<unknown, unknown>(use);
    expect(result.current).toMatchObject({ isPending: true, error: null });

    await reads.fail("not there");
    expect(result.current).toMatchObject({ isPending: false, error: { message: "not there" } });

    await passTime(POLL_MS);
    expect(reads.count()).toBe(2);
    expect(result.current).toMatchObject({ isPending: false, error: { message: "not there" } });

    await reads.answer();
    expect(result.current).toMatchObject({ isPending: false, error: null, data: reads.data });
  });

  it("holds the error of a later read while it reads again", async () => {
    const reads = openReads(FETCH_BENCH, makeBench());
    const { result } = renderHookWithProviders<unknown, unknown>(() => useBenchDetail("demo", 1));
    await reads.answer();
    await passTime(POLL_MS);
    await reads.fail("unreadable");
    expect(result.current).toMatchObject({ error: { message: "unreadable" } });

    await passTime(POLL_MS);
    expect(reads.count()).toBe(3);
    expect(result.current).toMatchObject({ error: { message: "unreadable" } });
  });

  it("does not show the error of one bench on a bench that it has not read yet", async () => {
    const reads = openReads(FETCH_BENCH, makeBench());
    const { rerender, result } = renderHookWithProviders(
      ({ benchId }: { benchId: number }) => useBenchDetail("demo", benchId),
      { initialProps: { benchId: 1 } },
    );
    await reads.fail("not there");
    expect(result.current.isError).toBe(true);

    rerender({ benchId: 2 });
    expect(result.current.isPending).toBe(true);
  });
});
