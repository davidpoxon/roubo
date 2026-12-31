import { BrowserWindow, type IpcMain } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { StartProblem } from "./start-gate.js";
import { isRecord, type UpdateStore } from "./update-store.js";
import type { UpdaterController } from "./updater-controller.js";

const FOLDER = path.dirname(fileURLToPath(import.meta.url));

/** What the page of the recovery window shows. */
export interface RecoveryState {
  /** The version of the build that runs. */
  running: string;
  problem: StartProblem;
  /** The version that the page offers in place of this build. Absent when Roubo knows none. */
  offered?: string;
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

  constructor(options: RecoveryWindowOptions) {
    this.#options = options;
  }

  /** Open the window on this problem. A window that is open reads the new state itself. */
  show(problem: StartProblem): void {
    this.#problem = problem;
    if (this.#window) return;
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
    return {
      running: running.version,
      problem: this.#problem,
      ...(offered !== undefined && { offered }),
      logFile,
    };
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
  }: { recovery: RecoveryWindow; updater: Updater; tryAgain: () => Promise<void> },
): void {
  ipcMain.handle("recovery:getState", () => recovery.getState());
  ipcMain.handle("recovery:chooseTarget", async (_event, version: string) => {
    // The user can be faster than the check of the start, and the updater takes only a
    // build that it knows from the feed.
    const isKnown = updater.getState().targets.some((build) => build.version === version);
    if (!isKnown) await updater.check();
    updater.chooseTarget(version);
  });
  ipcMain.handle("recovery:applyNow", () => updater.applyNow());
  ipcMain.handle("recovery:tryAgain", tryAgain);
}
