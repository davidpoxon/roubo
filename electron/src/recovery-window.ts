import { BrowserWindow, type IpcMain } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { StartProblem } from "./start-gate.js";
import { isRecord, type UpdateStore } from "./update-store.js";
import type { UpdaterController } from "./updater-controller.js";

const FOLDER = path.dirname(fileURLToPath(import.meta.url));

/** What the updater does for the build that the page offers. */
export type RecoveryUpdate =
  | { phase: "checking" }
  | { phase: "downloading"; size: number }
  | { phase: "ready" }
  /** `no-build`: the feed answered, and does not have the build. */
  | { phase: "failed"; reason: NonNullable<RouboUpdatesState["error"]>["reason"] | "no-build" };

/** What the page of the recovery window shows. */
export interface RecoveryState {
  /** The version of the build that runs. */
  running: string;
  problem: StartProblem;
  /** The version that the page offers in place of this build. Absent when Roubo knows none. */
  offered?: string;
  /** Absent while the user has not chosen the build and Roubo can install it. */
  update?: RecoveryUpdate;
  logFile: string;
}

/** `window.rouboRecovery`: all that the page of the recovery window gets from the app. */
export interface RecoveryBridge {
  getState: () => Promise<RecoveryState | null>;
  /** Download the build of this version. */
  chooseTarget: (version: string) => Promise<void>;
  /** Install the ready build now. */
  applyNow: () => Promise<void>;
  /** Start Roubo again. When that fails too, the state has the new problem. */
  tryAgain: () => Promise<void>;
}

type Updater = Pick<UpdaterController, "getState" | "check" | "chooseTarget" | "applyNow">;

export interface RecoveryWindowOptions {
  running: RouboUpdatesKnownBuild;
  store: UpdateStore;
  updater: Updater;
  /** As the user reads it, so with `~` for the home folder. */
  logFile: string;
  windowOpenHandler: Parameters<BrowserWindow["webContents"]["setWindowOpenHandler"]>[0];
}

/**
 * The window that Roubo opens in place of the app when it does not start. Its page is a file
 * of the app and needs no server. A close of the window ends Roubo, because no other window
 * is open.
 */
export class RecoveryWindow {
  readonly #options: RecoveryWindowOptions;
  #window: BrowserWindow | null = null;
  #problem: StartProblem | null = null;
  /** The version that the user chose to install. The updater can download another one. */
  #chosen: string | undefined;

  constructor(options: RecoveryWindowOptions) {
    this.#options = options;
  }

  /** Open the window on this problem. A window that is open reads the new state itself. */
  show(problem: StartProblem): void {
    this.#problem = problem;
    if (this.#window) {
      // The user tried again, and only another build can use this state.
      if (problem.kind === "newer") void this.#lookAgain();
      return;
    }
    const win = new BrowserWindow({
      width: 720,
      height: 520,
      minWidth: 480,
      minHeight: 400,
      title: "Roubo",
      backgroundColor: "#0c0a09",
      webPreferences: { preload: path.join(FOLDER, "recovery-preload.cjs") },
    });
    this.#window = win;
    win.on("closed", () => (this.#window = null));
    win.webContents.setWindowOpenHandler(this.#options.windowOpenHandler);
    win.loadFile(path.join(FOLDER, "recovery", "recovery.html")).catch((error: unknown) => {
      if (this.#window === win) console.error("[roubo] recovery page not loaded:", error);
    });
  }

  /** Bring the window to the front. False when it is not open. */
  focus(): boolean {
    if (!this.#window) return false;
    if (this.#window.isMinimized()) this.#window.restore();
    this.#window.focus();
    return true;
  }

  close(): void {
    this.#window?.close();
  }

  getState(): RecoveryState | null {
    const { running, logFile } = this.#options;
    if (!this.#problem) return null;
    const offered = this.#offered(this.#problem);
    const update = this.#update(this.#problem);
    return {
      running: running.version,
      problem: this.#problem,
      ...(offered !== undefined && { offered }),
      ...(update && { update }),
      logFile,
    };
  }

  /** Download the build of this version. */
  async choose(version: string): Promise<void> {
    const { updater } = this.#options;
    this.#chosen = version;
    // The user can be faster than the check of the start, and the updater takes only a
    // build that it knows from the feed.
    if (!this.#isListed(version)) await updater.check();
    updater.chooseTarget(version);
  }

  #lookAgain(): Promise<void> {
    return this.#chosen === undefined ? this.#options.updater.check() : this.choose(this.#chosen);
  }

  #isListed(version: string): boolean {
    return this.#options.updater.getState().targets.some((build) => build.version === version);
  }

  #update(problem: StartProblem): RecoveryUpdate | undefined {
    const { support, phase, wanted, ready, error } = this.#options.updater.getState();
    if (support === "none") return undefined;
    const chosen = this.#chosen;
    if (chosen !== undefined && chosen === wanted?.version) {
      if (ready) return { phase: "ready" };
      if (error) return { phase: "failed", reason: error.reason };
      return { phase: "downloading", size: wanted.size };
    }
    // Another try can also help here, so the feed is of no interest before the choice.
    if (chosen === undefined && problem.kind !== "newer") return undefined;
    if (phase === "checking") return { phase: "checking" };
    // The updater also downloads the head of the feed, which is not the build of this page.
    if (error && error.reason !== "download-failed") {
      return { phase: "failed", reason: error.reason };
    }
    if (chosen === undefined || this.#isListed(chosen)) return undefined;
    return { phase: "failed", reason: "no-build" };
  }

  /** The build that wrote the state, or else the one that ran before this one. */
  #offered(problem: StartProblem): string | undefined {
    const { updater, store } = this.#options;
    // An install with no updater can install no build.
    if (updater.getState().support === "none") return undefined;
    if (problem.kind === "newer") return problem.writtenBy;
    const { previousBuild } = store.get();
    return isRecord(previousBuild) && typeof previousBuild.version === "string"
      ? previousBuild.version
      : undefined;
  }
}

/** Answer the calls of `window.rouboRecovery` (`recovery-preload.cts`). */
export function registerRecoveryIpc(
  ipcMain: Pick<IpcMain, "handle">,
  {
    recovery,
    updater,
    tryAgain,
  }: {
    recovery: RecoveryWindow;
    updater: Pick<Updater, "applyNow">;
    tryAgain: () => Promise<void>;
  },
): void {
  ipcMain.handle("recovery:getState", () => recovery.getState());
  ipcMain.handle("recovery:chooseTarget", (_event, version: string) => recovery.choose(version));
  ipcMain.handle("recovery:applyNow", () => updater.applyNow());
  ipcMain.handle("recovery:tryAgain", tryAgain);
}
