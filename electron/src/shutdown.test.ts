import { describe, it, expect, vi, afterEach } from "vitest";
import { expectConsole } from "../../shared/test/console.js";
import { QuitPipeline, type QuitPipelineDeps, shutdownWithTimeout } from "./shutdown.js";

const makeHandle = (opts?: { rejects?: boolean; hangs?: boolean }) => ({
  port: 0,
  shutdown: opts?.rejects
    ? vi.fn().mockRejectedValue(new Error("shutdown error"))
    : opts?.hangs
      ? vi.fn().mockReturnValue(new Promise(() => {}))
      : vi.fn().mockResolvedValue(undefined),
});

const makeLogger = () => ({
  log: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
});

describe("shutdownWithTimeout", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("null handle: resolves to true at once without logging or calling timers", async () => {
    const setTimer = vi.fn();
    const clearTimer = vi.fn();
    const logger = makeLogger();

    await expect(
      shutdownWithTimeout({ handle: null, timeoutMs: 5000, setTimer, clearTimer, logger }),
    ).resolves.toBe(true);

    expect(setTimer).not.toHaveBeenCalled();
    expect(logger.log).not.toHaveBeenCalled();
  });

  it("fast shutdown: logs start, calls shutdown, clears timer, no warn", async () => {
    const clearTimer = vi.fn();
    const setTimer = vi.fn().mockImplementation((cb: () => void, ms: number) => setTimeout(cb, ms));
    const logger = makeLogger();
    const handle = makeHandle();

    await expect(
      shutdownWithTimeout({ handle, timeoutMs: 5000, setTimer, clearTimer, logger }),
    ).resolves.toBe(true);

    expect(logger.log).toHaveBeenCalledWith("[roubo] shutting down server...");
    expect(handle.shutdown).toHaveBeenCalledOnce();
    expect(clearTimer).toHaveBeenCalledWith(setTimer.mock.results[0].value);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("shutdown rejects: error logged, promise resolves to false, timer cleared", async () => {
    const clearTimer = vi.fn();
    const setTimer = vi.fn().mockImplementation((cb: () => void, ms: number) => setTimeout(cb, ms));
    const logger = makeLogger();
    const handle = makeHandle({ rejects: true });

    await expect(
      shutdownWithTimeout({ handle, timeoutMs: 5000, setTimer, clearTimer, logger }),
    ).resolves.toBe(false);

    expect(logger.error).toHaveBeenCalledWith("[roubo] shutdown failed:", expect.any(Error));
    expect(clearTimer).toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("timeout: resolves to false with warn log when shutdown does not complete in time", async () => {
    vi.useFakeTimers();

    const logger = makeLogger();
    const handle = makeHandle({ hangs: true });

    const promise = shutdownWithTimeout({
      handle,
      timeoutMs: 5000,
      logger,
    });

    vi.advanceTimersByTime(5000);

    await expect(promise).resolves.toBe(false);

    expect(logger.warn).toHaveBeenCalledWith(
      "[roubo] shutdown timed out after 5000ms; force-quitting",
    );
    expect(logger.error).not.toHaveBeenCalled();
  });
});

describe("QuitPipeline", () => {
  const LATER = { version: "0.6.2", kind: "stable", buildDate: "2026-12-29", size: 1 } as const;
  const EARLIER = { ...LATER, version: "0.5.2", buildDate: "2026-09-22", stateFormat: 1 };
  const event = () => ({ preventDefault: vi.fn() });

  /** A pipeline with this build ready, and with no server to stop. */
  function makePipeline(build?: typeof LATER | typeof EARLIER) {
    let ready = build;
    const calls = {
      /** The download of a replaced build takes the place of the ready one. */
      loseBuild: () => void (ready = undefined),
      isApplying: vi.fn(() => false),
      recordFailedReturn: vi.fn(),
      settleCancel: vi.fn(async () => undefined),
      recordInstall: vi.fn(),
      cancelReturn: vi.fn(async () => undefined),
      runDowns: vi.fn<QuitPipelineDeps["runDowns"]>(async () => ({ status: "ready" })),
      quitAndInstall: vi.fn(),
      relaunch: vi.fn(),
      quit: vi.fn(),
    };
    const pipeline = new QuitPipeline({
      getServer: () => null,
      timeoutMs: 5000,
      updater: {
        getState: () => ({ ready }) as RouboUpdatesState,
        readyReturn: () => (ready && "stateFormat" in ready ? ready : undefined),
        recordInstall: calls.recordInstall,
        settleCancel: calls.settleCancel,
        cancelReturn: calls.cancelReturn,
        isApplying: calls.isApplying,
        cancelEnd: async () => undefined,
        recordFailedReturn: calls.recordFailedReturn,
      },
      runDowns: calls.runDowns,
      quitAndInstall: calls.quitAndInstall,
      relaunch: calls.relaunch,
      quit: calls.quit,
    });
    return { pipeline, ...calls };
  }

  it("holds no quit when there is no server to stop and no build to install", () => {
    const first = event();
    makePipeline().pipeline.onWillQuit(first);
    expect(first.preventDefault).not.toHaveBeenCalled();
  });

  it("installs a ready build also before the server runs, and then lets the install end Roubo", async () => {
    const { pipeline, quitAndInstall, recordInstall, runDowns, quit } = makePipeline(LATER);
    const [first, second] = [event(), event()];
    pipeline.onWillQuit(first);
    await vi.waitFor(() => expect(quitAndInstall).toHaveBeenCalledTimes(1));
    expect(first.preventDefault).toHaveBeenCalledTimes(1);
    expect(recordInstall).toHaveBeenCalledBefore(quitAndInstall);
    // An update takes the state to its format itself.
    expect(runDowns).not.toHaveBeenCalled();
    pipeline.onWillQuit(second);
    expect(second.preventDefault).not.toHaveBeenCalled();
    expect(quit).not.toHaveBeenCalled();
  });

  it("ends Roubo when the install fails, and ignores an error before the install", async () => {
    expectConsole("error", /the update did not install/);
    const { pipeline, quitAndInstall, quit } = makePipeline(LATER);
    pipeline.onUpdaterError();
    expect(quit).not.toHaveBeenCalled();
    pipeline.onWillQuit(event());
    await vi.waitFor(() => expect(quitAndInstall).toHaveBeenCalled());
    pipeline.onUpdaterError();
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it("starts Roubo again and keeps the failed return when its build goes during the steps", async () => {
    const { pipeline, loseBuild, runDowns, recordFailedReturn, recordInstall, ...calls } =
      makePipeline(EARLIER);
    runDowns.mockImplementation(async () => {
      loseBuild();
      return { status: "ready" };
    });
    pipeline.onWillQuit(event());
    await vi.waitFor(() => expect(calls.quit).toHaveBeenCalledTimes(1));
    expect(recordFailedReturn.mock.calls).toEqual([[EARLIER]]);
    expect(calls.relaunch).toHaveBeenCalledBefore(calls.quit);
    expect(recordInstall).not.toHaveBeenCalled();
    expect(calls.quitAndInstall).not.toHaveBeenCalled();
  });

  it("tries a failed cancel again only before the install of an update", async () => {
    const { pipeline, settleCancel, ...calls } = makePipeline(LATER);
    pipeline.onWillQuit(event());
    await vi.waitFor(() => expect(calls.quitAndInstall).toHaveBeenCalledTimes(1));
    expect(settleCancel).toHaveBeenCalledTimes(1);
    expect(calls.relaunch).not.toHaveBeenCalled();
  });

  it.each([
    ["starts Roubo again after Apply now", true, 1],
    ["ends Roubo after a plain quit", false, 0],
  ])("%s when the build goes during the stop", async (_, applying, relaunches) => {
    const { pipeline, loseBuild, isApplying, settleCancel, ...calls } = makePipeline(LATER);
    isApplying.mockReturnValue(applying);
    settleCancel.mockImplementation(async () => loseBuild());
    pipeline.onWillQuit(event());
    await vi.waitFor(() => expect(calls.quit).toHaveBeenCalledTimes(1));
    expect(calls.relaunch).toHaveBeenCalledTimes(relaunches);
    expect(calls.quitAndInstall).not.toHaveBeenCalled();
  });

  it("cancels a return and starts Roubo again when the steps of the state do not load", async () => {
    expectConsole("error", /the steps of the return did not run/);
    const { pipeline, runDowns, cancelReturn, relaunch, quitAndInstall, quit } =
      makePipeline(EARLIER);
    runDowns.mockRejectedValue(new Error("no file"));
    pipeline.onWillQuit(event());
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));
    expect(cancelReturn.mock.calls).toEqual([["down-step"]]);
    expect(relaunch).toHaveBeenCalledTimes(1);
    expect(relaunch).toHaveBeenCalledBefore(quit);
    expect(quitAndInstall).not.toHaveBeenCalled();
    // The quit that follows is free, and no error of the cancel quits again.
    const last = event();
    pipeline.onWillQuit(last);
    expect(last.preventDefault).not.toHaveBeenCalled();
    pipeline.onUpdaterError();
    expect(quit).toHaveBeenCalledTimes(1);
  });
});
