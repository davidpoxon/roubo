import { describe, expect, it, vi } from "vitest";
import { registerUpdatesIpc } from "./updates-ipc.js";

describe("registerUpdatesIpc", () => {
  it("answers a page with the state of the updater, and does what the page asks", async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const state = { support: "full", phase: "current" } as RouboUpdatesState;
    const check = vi.fn(async () => undefined);
    const setChannel = vi.fn(async () => undefined);
    const chooseTarget = vi.fn();
    const cancelReady = vi.fn(async () => undefined);
    const applyNow = vi.fn();
    const notes = { version: "0.6.2", reviewed: true, body: "" };
    const getNotes = vi.fn(async () => notes);
    const markNotesShown = vi.fn();
    registerUpdatesIpc(
      { handle: (channel, handler) => void handlers.set(channel, handler as () => unknown) },
      {
        getState: () => state,
        check,
        setChannel,
        chooseTarget,
        cancelReady,
        applyNow,
        getNotes,
        markNotesShown,
      },
    );
    expect(await handlers.get("updates:getState")?.({})).toBe(state);
    expect(check).not.toHaveBeenCalled();
    await handlers.get("updates:check")?.({});
    expect(check).toHaveBeenCalledTimes(1);
    await handlers.get("updates:setChannel")?.({}, "edge");
    expect(setChannel.mock.calls).toEqual([["edge"]]);
    await handlers.get("updates:chooseTarget")?.({}, "0.6.2");
    expect(chooseTarget.mock.calls).toEqual([["0.6.2"]]);
    await handlers.get("updates:cancelReady")?.({});
    expect(cancelReady).toHaveBeenCalledTimes(1);
    expect(applyNow).not.toHaveBeenCalled();
    await handlers.get("updates:applyNow")?.({});
    expect(applyNow).toHaveBeenCalledTimes(1);
    expect(await handlers.get("updates:getNotes")?.({}, "0.6.2")).toBe(notes);
    expect(getNotes.mock.calls).toEqual([["0.6.2"]]);
    await handlers.get("updates:markNotesShown")?.({}, "0.6.2");
    expect(markNotesShown.mock.calls).toEqual([["0.6.2"]]);
  });
});
