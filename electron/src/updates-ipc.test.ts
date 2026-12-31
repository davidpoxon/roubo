import { describe, expect, it, vi } from "vitest";
import { registerUpdatesIpc } from "./updates-ipc.js";

describe("registerUpdatesIpc", () => {
  it("answers a page with the state of the updater, and checks when the page asks", async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const state = { support: "full", phase: "current" } as RouboUpdatesState;
    const check = vi.fn(async () => undefined);
    registerUpdatesIpc(
      { handle: (channel, handler) => void handlers.set(channel, handler as () => unknown) },
      { getState: () => state, check },
    );
    expect(await handlers.get("updates:getState")?.({})).toBe(state);
    expect(check).not.toHaveBeenCalled();
    await handlers.get("updates:check")?.({});
    expect(check).toHaveBeenCalledTimes(1);
  });
});
