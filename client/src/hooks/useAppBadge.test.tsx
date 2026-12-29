import { waitFor } from "@testing-library/react";
import type { QueryClient } from "@tanstack/react-query";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Bench } from "@roubo/shared";
import { useAppBadge } from "./useAppBadge";
import { makeNotification } from "../../../shared/test/notifications";
import { passTime, useFakeClock } from "../test/fake-clock";
import { server } from "../test/fake-server";
import { makeBench } from "../test/projects";
import { makeQueryClient, renderHookWithProviders } from "../test/renderWithProviders";

const quiet = () => makeBench({ notifications: [makeNotification("info")] });
const waiting = () => makeBench({ notifications: [makeNotification("action-needed")] });

/** The query client tells the hooks of a change in the next task. */
const rendered = () => passTime(0);

describe("useAppBadge", () => {
  const setBadgeCount = vi.fn();
  let queryClient: QueryClient;

  beforeEach(() => {
    useFakeClock();
    queryClient = makeQueryClient();
    setBadgeCount.mockClear();
    Object.defineProperty(window, "roubo", {
      configurable: true,
      value: { setBadgeCount },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(window, "roubo", {
      configurable: true,
      value: undefined,
    });
  });

  /** Shows the mark for `benches`, and forgets the calls up to there. */
  async function showBadgeFor(benches: Bench[]) {
    server.answer("GET /benches", benches);
    const view = renderHookWithProviders(() => useAppBadge(), { queryClient });
    await waitFor(() => expect(queryClient.getQueryData(["benches"])).toEqual(benches));
    await rendered();
    const calls = setBadgeCount.mock.calls.map(([count]) => count as number);
    setBadgeCount.mockClear();
    return { ...view, calls };
  }

  /** Reads the benches again, as a frame of the notification stream does. */
  async function readAgain(benches: Bench[]) {
    server.answer("GET /benches", benches);
    await queryClient.invalidateQueries({ queryKey: ["benches"] });
    await rendered();
  }

  // Another window can show the mark already. StrictMode mounts the hook twice, as in the app.
  it("sends nothing until the benches are read, and then the count", async () => {
    const read = server.hold("GET /benches");
    const options = { queryClient, reactStrictMode: true };
    renderHookWithProviders(() => useAppBadge(), options);
    await rendered();
    expect(setBadgeCount).not.toHaveBeenCalled();
    read.release([waiting()]);
    await waitFor(() => expect(setBadgeCount).toHaveBeenCalled());
    expect(new Set(setBadgeCount.mock.calls.flat())).toEqual(new Set([1]));
  });

  it("leaves the mark alone when the app goes away before the benches are read", async () => {
    server.hold("GET /benches");
    const { unmount } = renderHookWithProviders(() => useAppBadge(), { queryClient });
    await rendered();
    unmount();
    expect(setBadgeCount).not.toHaveBeenCalled();
  });

  it("does not count a notification that needs no action", async () => {
    const { calls } = await showBadgeFor([quiet()]);
    expect(new Set(calls)).toEqual(new Set([0]));
  });

  it("counts the action-needed notifications of all benches", async () => {
    const two = [makeNotification("action-needed"), makeNotification("action-needed")];
    const { calls } = await showBadgeFor([
      waiting(),
      makeBench({ notifications: [...two, makeNotification("info")] }),
    ]);
    expect(calls.at(-1)).toBe(3);
  });

  it("does not throw when window.roubo is undefined", async () => {
    Object.defineProperty(window, "roubo", {
      configurable: true,
      value: undefined,
    });
    await expect(showBadgeFor([])).resolves.toBeDefined();
  });

  it("sends the count when a later read changes it", async () => {
    await showBadgeFor([quiet()]);
    await readAgain([waiting()]);
    expect(setBadgeCount.mock.calls).toEqual([[1]]);
  });

  // The main process sets the mark itself for a new notification. When that one is gone
  // before the read, the count here stays 0, and the mark must still go away.
  it("clears the mark after each read with nothing to do, also when the count stays 0", async () => {
    await showBadgeFor([quiet()]);
    await readAgain([quiet()]);
    expect(setBadgeCount.mock.calls).toEqual([[0]]);
  });

  it("does not send a count above 0 again, which flashes the window again on Linux", async () => {
    await showBadgeFor([waiting()]);
    await readAgain([waiting()]);
    expect(setBadgeCount).not.toHaveBeenCalled();
  });

  it("does not clear the mark for a patch of the cache, which has no new notifications", async () => {
    await showBadgeFor([quiet()]);
    queryClient.setQueryData<Bench[]>(["benches"], (benches) =>
      benches?.map((bench) => ({ ...bench, status: "error" })),
    );
    await rendered();
    expect(setBadgeCount).not.toHaveBeenCalled();
  });

  it("does not clear the mark for a read of the benches of one project", async () => {
    await showBadgeFor([waiting()]);
    const projectBenches = { queryKey: ["benches", "p1"], queryFn: () => Promise.resolve([]) };
    await queryClient.fetchQuery(projectBenches);
    await rendered();
    expect(setBadgeCount).not.toHaveBeenCalled();
  });

  it("clears the mark when the app goes away", async () => {
    const { unmount } = await showBadgeFor([waiting()]);
    unmount();
    expect(setBadgeCount.mock.calls).toEqual([[0]]);
  });
});
