import type { ServerHandleLike, StateModule } from "./bootstrap.js";
import type { UpdaterController } from "./updater-controller.js";

type Logger = Pick<Console, "log" | "warn" | "error">;

export interface ShutdownDeps {
  handle: ServerHandleLike | null;
  timeoutMs: number;
  setTimer?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
  logger?: Logger;
}

/** Stop the server. False when it did not end by itself, so it can still use the state. */
export async function shutdownWithTimeout({
  handle,
  timeoutMs,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  logger = console,
}: ShutdownDeps): Promise<boolean> {
  if (!handle) return true;

  logger.log("[roubo] shutting down server...");

  return new Promise((resolve) => {
    const timer = setTimer(() => {
      logger.warn(`[roubo] shutdown timed out after ${timeoutMs}ms; force-quitting`);
      resolve(false);
    }, timeoutMs);

    handle.shutdown().then(
      () => {
        clearTimer(timer);
        resolve(true);
      },
      (err: unknown) => {
        clearTimer(timer);
        logger.error("[roubo] shutdown failed:", err);
        resolve(false);
      },
    );
  });
}

export interface QuitPipelineDeps {
  /** The server that runs, or null when Roubo has none to stop. */
  getServer: () => ServerHandleLike | null;
  /** How long a quit waits for the server. */
  timeoutMs: number;
  updater: Pick<
    UpdaterController,
    | "getState"
    | "readyReturn"
    | "recordInstall"
    | "settleCancel"
    | "cancelReturn"
    | "isApplying"
    | "cancelEnd"
    | "recordFailedReturn"
  >;
  /** Take the state back to the format of an older build, or leave it as it was. */
  runDowns: (targetFormat: number) => Promise<ReturnType<StateModule["runDowns"]>>;
  /** Install the ready build and start it. It ends Roubo with a quit of its own. */
  quitAndInstall: () => void;
  /** Start Roubo again after its end. */
  relaunch: () => void;
  quit: () => void;
}

/**
 * The end of each quit: the stop of the server, and then the install of a ready build.
 *
 * The server stops the components, the sessions and the plugins, so each quit waits for it:
 * also Quit in the menu, for which Electron does not send `window-all-closed`. `will-quit`
 * comes after the windows closed, so no page can still stop the quit.
 *
 * Before the install of an older build, the steps of the state run back to its format. They
 * can run only while no server uses the state. When the server did not end, or when a step
 * fails, no build installs, and Roubo starts again to say so.
 */
export class QuitPipeline {
  readonly #deps: QuitPipelineDeps;
  #phase: "open" | "stopping" | "installing" | "done" = "open";

  constructor(deps: QuitPipelineDeps) {
    this.#deps = deps;
  }

  /** Handle `will-quit` of the app. */
  onWillQuit(event: { preventDefault: () => void }): void {
    // The install ends Roubo with a second quit, which nothing may hold.
    if (this.#phase === "done" || this.#phase === "installing") return;
    if (this.#phase === "open" && !this.#deps.getServer() && !this.#hasReadyBuild()) return;
    event.preventDefault();
    if (this.#phase === "stopping") return;
    this.#phase = "stopping";
    this.#end().catch((err: unknown) => {
      console.error("[roubo] unexpected quit error:", err);
      process.exit(1);
    });
  }

  /** Handle `error` of the native updater: end Roubo when the install does not. */
  onUpdaterError(): void {
    if (this.#phase !== "installing") return;
    console.error("[roubo] the update did not install, so Roubo ends without it");
    this.#quit();
  }

  async #end(): Promise<void> {
    const { getServer, timeoutMs, updater, quitAndInstall, relaunch } = this.#deps;
    const hasStopped = await shutdownWithTimeout({ handle: getServer(), timeoutMs });
    // Not in this task: a server with nothing to stop answers while Electron still sends
    // `will-quit`, and Electron ignores a quit until the event is over.
    await new Promise((resolve) => setImmediate(resolve));
    // The user can quit right after the cancel of a return. When that cancel fails, the return
    // stays ready and goes on below: macOS can install it at this quit in any case, and the
    // state must then have its format.
    await updater.settleCancel();
    if (!this.#hasReadyBuild()) {
      if (updater.isApplying()) relaunch();
      this.#quit();
      return;
    }
    const target = updater.readyReturn();
    const isStateReady = !target || (hasStopped && (await this.#takeStateTo(target.stateFormat)));
    if (!isStateReady) {
      await updater.cancelReturn(hasStopped ? "down-step" : "server-stop");
      relaunch();
      this.#quit();
      return;
    }
    if (target) {
      // The download of a replaced build can end during the steps, and take the place of the
      // return. This build then starts again and runs its steps up.
      await updater.cancelEnd();
      if (!this.#hasReadyBuild()) {
        updater.recordFailedReturn(target);
        relaunch();
        this.#quit();
        return;
      }
    }
    updater.recordInstall();
    this.#phase = "installing";
    quitAndInstall();
  }

  async #takeStateTo(format: number): Promise<boolean> {
    try {
      const result = await this.#deps.runDowns(format);
      if (result.status === "ready") return true;
      console.error(`[roubo] step ${result.step} of the return failed: ${result.reason}`);
    } catch (err) {
      console.error("[roubo] the steps of the return did not run:", err);
    }
    return false;
  }

  #hasReadyBuild(): boolean {
    return this.#deps.updater.getState().ready !== undefined;
  }

  #quit(): void {
    this.#phase = "done";
    this.#deps.quit();
  }
}
