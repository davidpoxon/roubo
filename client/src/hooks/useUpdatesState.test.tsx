import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UpdatesState } from "@roubo/shared/update-contracts";
import {
  checkTime,
  megabytes,
  readyReturnOf,
  releasesOf,
  useUpdatesState,
} from "./useUpdatesState";

const STATE: UpdatesState = {
  support: "full",
  running: { version: "0.6.1", kind: "stable", buildDate: "2026-12-21T09:00:00Z" },
  channel: "edge",
  phase: "current",
  targets: [],
};

const target = (version: string, buildDate: string, blocked = false) => ({
  version,
  kind: "draft" as const,
  buildDate,
  size: 1,
  drops: [],
  held: false,
  blocked,
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useUpdatesState", () => {
  it("keeps a pushed state when the answer to the read comes after it", async () => {
    let answer: (state: UpdatesState) => void = () => undefined;
    let push: (state: UpdatesState) => void = () => undefined;
    const stop = vi.fn();
    vi.stubGlobal("roubo", {
      updates: {
        getState: () => new Promise<UpdatesState>((resolve) => (answer = resolve)),
        onState: (callback: typeof push) => {
          push = callback;
          return stop;
        },
      },
    });
    const { result, unmount } = renderHook(() => useUpdatesState());
    expect(result.current).toEqual({ status: "pending" });
    const pushed: UpdatesState = { ...STATE, phase: "checking" };
    act(() => push(pushed));
    await act(async () => answer(STATE));
    expect(result.current).toEqual({ status: "known", state: pushed });
    unmount();
    expect(stop).toHaveBeenCalledTimes(1);
  });
});

describe("releasesOf", () => {
  it("orders two draft builds of one version by their build date", () => {
    const targets = [
      target("0.6.2-rc.a1b2c3d", "2026-12-22T09:00:00Z"),
      target("0.6.2-rc.0f3e2d1", "2026-12-27T09:00:00Z", true),
    ];
    expect(releasesOf({ ...STATE, targets })).toMatchObject([
      { version: "0.6.2-rc.0f3e2d1", isRunning: false, isBlocked: true },
      { version: "0.6.2-rc.a1b2c3d", isRunning: false, isBlocked: false },
      { version: "0.6.1", isRunning: true },
    ]);
  });

  it("takes a later build that writes an older format of the state for a return", () => {
    const later = { ...target("0.6.2", "2026-12-29T09:00:00Z"), isStateOlder: true as const };
    const state = { ...STATE, targets: [{ ...later, drops: ["The layout."] }], ready: later };
    expect(releasesOf(state)[0]).toMatchObject({ version: "0.6.2", isEarlier: true });
    expect(readyReturnOf(state)).toEqual({ version: "0.6.2", losses: ["the layout"] });
  });

  it("gives the size of the wanted build while it downloads, and not after that", () => {
    const wanted = target("0.6.2", "2026-12-29T09:00:00Z");
    const targets = [wanted, target("0.6.0", "2026-12-07T09:00:00Z")];
    const sizes = (phase: UpdatesState["phase"]) =>
      releasesOf({ ...STATE, phase, wanted, targets }).map(({ downloadSize }) => downloadSize);
    expect(sizes("downloading")).toEqual([1, null, null]);
    expect(sizes("ready")).toEqual([null, null, null]);
  });

  it("puts a running build with no build date last", () => {
    const targets = [target("0.6.0", "2026-12-07T09:00:00Z")];
    const versions = releasesOf({ ...STATE, running: { version: "0.6.1" }, targets });
    expect(versions.map(({ version }) => version)).toEqual(["0.6.0", "0.6.1"]);
  });
});

describe("megabytes", () => {
  it("rounds to whole megabytes, and gives at least one", () => {
    expect([141_700_000, 1].map(megabytes)).toEqual(["142 MB", "1 MB"]);
  });
});

describe("checkTime", () => {
  it("names the day of a check that was not today", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 31, 0, 5) });
    expect(checkTime(new Date(2026, 11, 31, 0, 1).toISOString())).toBe("today at 00:01");
    expect(checkTime(new Date(2026, 11, 30, 23, 59).toISOString())).toBe(
      "on 30 December 2026 at 23:59",
    );
  });
});
