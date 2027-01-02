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
  /** The version that ran before this build, when no return can reach it. */
  blocked?: string;
  /** A build that the user chose before this start, and that Roubo did not install. */
  droppedChoice?: string;
  /** What the return to the offered build loses, as the steps of the state say it. */
  losses?: string[];
  /** The user chose the return before the page named its losses, so nothing downloads yet. */
  isHeldForLosses?: true;
  /** The version of a return that did not take place. */
  failedReturn?: string;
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

type Updater = Pick<
  UpdaterController,
  "getState" | "findBuild" | "chooseTarget" | "dropChosen" | "applyNow"
>;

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
  /** The version of the build that the updater found last. */
  #found: string | undefined;
  /** What a return to the build that the updater found last does to the state. */
  #foundReturn: { version: string; blocked: boolean; drops: string[] } | undefined;
  /** The version whose losses the page showed. */
  #namedLossesOf: string | undefined;
  /** The version that the user chose before the page named its losses. */
  #heldForLosses: string | undefined;
  /** The search for a build, while it runs and when it failed. */
  #search: RecoveryUpdate | undefined;

  constructor(options: RecoveryWindowOptions) {
    this.#options = options;
  }

  /** Open the window on this problem. A window that is open reads the new state itself. */
  show(problem: StartProblem): void {
    // A build that the user chose for another problem can be one that cannot read this state.
    if (problem.kind === "newer" && this.#problem?.kind !== "newer") this.#forget();
    this.#problem = problem;
    void this.#look(problem);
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

  /** Close the window, because Roubo started. What the user chose in it has no effect then. */
  close(): void {
    this.#forget();
    this.#window?.close();
  }

  /** Take back the choice of the user, also in the updater. */
  #forget(): void {
    const version = this.#chosen ?? this.#heldForLosses;
    if (version !== undefined) void this.#options.updater.dropChosen(version);
    this.#chosen = undefined;
    this.#heldForLosses = undefined;
  }

  getState(): RecoveryState | null {
    const { running, logFile } = this.#options;
    if (!this.#problem) return null;
    const offered = this.#offered(this.#problem);
    const isBlocked = offered !== undefined && this.#isBlocked(this.#problem, offered);
    const losses = offered === undefined || isBlocked ? [] : this.#lossesOf(this.#problem, offered);
    if (losses.length > 0) this.#namedLossesOf = offered;
    const isHeld = losses.length > 0 && this.#heldForLosses === offered;
    const update = this.#update();
    const { failedReturn, droppedChoice } = this.#options.updater.getState();
    return {
      running: running.version,
      problem: this.#problem,
      ...(offered !== undefined && { [isBlocked ? "blocked" : "offered"]: offered }),
      ...(droppedChoice && { droppedChoice: droppedChoice.version }),
      ...(losses.length > 0 && { losses }),
      ...(isHeld && { isHeldForLosses: true as const }),
      ...(failedReturn && { failedReturn: failedReturn.version }),
      ...(update && { update }),
      logFile,
    };
  }

  /** Download the build of this version, after the page named what the return to it loses. */
  async choose(version: string): Promise<void> {
    this.#chosen = version;
    this.#heldForLosses = undefined;
    // The updater takes only a build that it knows from a feed.
    if (this.#found !== version) await this.#find(version);
    // Roubo can start during the search, and then nobody wants the build any more.
    if (this.#chosen !== version) return;
    if (this.#problem && this.#isBlocked(this.#problem, version)) this.#forget();
    // After a search that failed, the updater can still know the build from an older feed.
    else if (this.#found === version) {
      const losses = this.#problem ? this.#lossesOf(this.#problem, version) : [];
      if (losses.length > 0 && this.#namedLossesOf !== version) {
        // The updater keeps the build that it found, for the next choice.
        this.#chosen = undefined;
        this.#heldForLosses = version;
      } else this.#options.updater.chooseTarget(version);
    }
  }

  /**
   * True when a one-way step stands between the state and this build. After a step that
   * failed, the state still has the older format, so nothing stands between.
   */
  #isBlocked(problem: StartProblem, version: string): boolean {
    return problem.kind === "server" && this.#returnTo(version)?.blocked === true;
  }

  /** What the return to this build drops. Nothing after a step that failed, as above. */
  #lossesOf(problem: StartProblem, version: string): string[] {
    return problem.kind === "server" ? (this.#returnTo(version)?.drops ?? []) : [];
  }

  #returnTo(version: string): { blocked: boolean; drops: string[] } | undefined {
    if (this.#foundReturn?.version === version) return this.#foundReturn;
    const { targets } = this.#options.updater.getState();
    return targets.find((target) => target.version === version);
  }

  /** Look for a build that reads the state, or try again to get the one that the user chose. */
  async #look(problem: StartProblem): Promise<void> {
    const { updater } = this.#options;
    if (updater.getState().support === "none") return;
    const chosen = this.#chosen;
    if (problem.kind !== "newer") {
      // Another try can also help here, so Roubo reads the feed only for a chosen build.
      if (chosen === undefined || this.#update()?.phase !== "failed") return;
      this.#found = undefined;
      return this.choose(chosen);
    }
    await this.#find(problem.writtenBy, problem.format);
    if (chosen === undefined || this.#found === undefined) return;
    // The feed can have dropped the chosen build. The page then offers the other one.
    if (this.#found === chosen) updater.chooseTarget(chosen);
    else this.#forget();
  }

  async #find(version: string, format?: number): Promise<void> {
    this.#found = undefined;
    this.#search = { phase: "checking" };
    const answer = await this.#options.updater.findBuild(version, format);
    if (answer && "version" in answer) {
      this.#found = answer.version;
      this.#foundReturn = answer;
      this.#search = undefined;
    } else {
      this.#search = { phase: "failed", reason: answer?.reason ?? "no-build" };
    }
  }

  #update(): RecoveryUpdate | undefined {
    const { wanted, ready, error } = this.#options.updater.getState();
    // The updater also downloads the build that it offers, which is not the one of this page.
    const isChosen = this.#chosen !== undefined && this.#chosen === wanted?.version;
    // The user can install a ready build also when the feed is out of reach.
    if (isChosen && ready) return { phase: "ready" };
    if (this.#search || !isChosen) return this.#search;
    // A check that failed does not stop the download.
    if (error?.reason === "download-failed") return { phase: "failed", reason: error.reason };
    return { phase: "downloading", size: wanted.size };
  }

  /** A build that reads the state, or else the one that ran before this one. */
  #offered(problem: StartProblem): string | undefined {
    const { updater, store } = this.#options;
    // An install with no updater can install no build.
    if (updater.getState().support === "none") return undefined;
    if (problem.kind === "newer") {
      return this.#update()?.phase === "ready" ? this.#chosen : this.#found;
    }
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
