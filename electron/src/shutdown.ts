import type { ServerHandleLike } from "./bootstrap.js";

type Logger = Pick<Console, "log" | "warn" | "error">;

export interface ShutdownDeps {
  handle: ServerHandleLike | null;
  timeoutMs: number;
  setTimer?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
  logger?: Logger;
}

export async function shutdownWithTimeout({
  handle,
  timeoutMs,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  logger = console,
}: ShutdownDeps): Promise<void> {
  if (!handle) return;

  logger.log("[roubo] shutting down server...");

  await new Promise<void>((resolve) => {
    const timer = setTimer(() => {
      logger.warn(`[roubo] shutdown timed out after ${timeoutMs}ms; force-quitting`);
      resolve();
    }, timeoutMs);

    handle.shutdown().then(
      () => {
        clearTimer(timer);
        resolve();
      },
      (err: unknown) => {
        clearTimer(timer);
        logger.error("[roubo] shutdown failed:", err);
        resolve();
      },
    );
  });
}

export interface QuitPipelineDeps {
  /** The server that runs, or null when Roubo has none to stop. */
  getServer: () => ServerHandleLike | null;
  /** How long a quit waits for the server. */
  timeoutMs: number;
  /** True when a downloaded build waits for its install. */
  hasReadyBuild: () => boolean;
  /** Install the ready build and start it. It ends Roubo with a quit of its own. */
  quitAndInstall: () => void;
  quit: () => void;
}

/**
 * The end of each quit: the stop of the server, and then the install of a ready build.
 *
 * The server stops the components, the sessions and the plugins, so each quit waits for it:
 * also Quit in the menu, for which Electron does not send `window-all-closed`. `will-quit`
 * comes after the windows closed, so no page can still stop the quit.
 */
export class QuitPipeline {
  readonly #deps: QuitPipelineDeps;
  #phase: "open" | "stopping" | "installing" | "done" = "open";

  constructor(deps: QuitPipelineDeps) {
    this.#deps = deps;
  }

  /** Handle `will-quit` of the app. */
  onWillQuit(event: { preventDefault: () => void }): void {
    const { getServer, hasReadyBuild } = this.#deps;
    // The install ends Roubo with a second quit, which nothing may hold.
    if (this.#phase === "done" || this.#phase === "installing") return;
    if (this.#phase === "open" && !getServer() && !hasReadyBuild()) return;
    event.preventDefault();
    if (this.#phase === "stopping") return;
    this.#phase = "stopping";
    void shutdownWithTimeout({ handle: getServer(), timeoutMs: this.#deps.timeoutMs })
      // Not in this task: a server with nothing to stop answers while Electron still sends
      // `will-quit`, and Electron ignores a quit until the event is over.
      .then(() => void setImmediate(() => this.#end()))
      .catch((err: unknown) => {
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

  #end(): void {
    if (!this.#deps.hasReadyBuild()) {
      this.#quit();
      return;
    }
    this.#phase = "installing";
    this.#deps.quitAndInstall();
  }

  #quit(): void {
    this.#phase = "done";
    this.#deps.quit();
  }
}
