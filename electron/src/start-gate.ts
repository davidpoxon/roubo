import fs from "node:fs";
import path from "node:path";
import type { BootstrapResult, StateRunner } from "./bootstrap.js";
import { isRecord, UpdateStore } from "./update-store.js";

type OpenStateInput = Parameters<StateRunner["openState"]>[0];

/** Why Roubo did not start. */
export type StartProblem =
  /** A later build wrote the state, in a format that this build does not know. */
  | { kind: "newer"; writtenBy: string }
  /** A step of the state failed. `title` says what the step changes. */
  | { kind: "failed-step"; step: number; title?: string; reason: string; isPutBack: boolean }
  /** The server did not start. `message` is the text of the error. */
  | { kind: "server"; message: string; isStateChanged: boolean };

export interface StartGateOptions {
  store: UpdateStore;
  running: RouboUpdatesKnownBuild;
  /** The folders of the state. A function, because the app can still move `userData`. */
  roots: () => OpenStateInput["roots"];
  log: OpenStateInput["log"];
  /** Null when the server opens the state itself. */
  loadRunner: () => Promise<StateRunner | null>;
  startServer: () => Promise<BootstrapResult>;
  /** Open the app on the server. True once its main window has loaded. */
  openApp: (started: BootstrapResult) => Promise<boolean>;
  /** Show the problem in place of the app. */
  showProblem: (problem: StartProblem) => void;
  /** End this process, and start Roubo in a new one. */
  startAgain: () => void;
}

/** True while a change of the format in this folder waits for a good start, or did not end. */
function hasOpenTransition(folder: string | undefined): boolean {
  if (folder === undefined) return false;
  try {
    const file = path.join(folder, "state-format.json");
    const record: unknown = JSON.parse(fs.readFileSync(file, "utf-8"));
    return isRecord(record) && record.transition !== undefined;
  } catch {
    return false;
  }
}

/**
 * Opens the state before the server loads, and starts the server only on state that this
 * build can use. For each other start it shows the problem, with no server.
 *
 * A server that throws can leave a part of itself behind in the process. So the gate keeps
 * the failure in the update record and starts Roubo again, and the new process shows it.
 */
export class StartGate {
  readonly #options: StartGateOptions;
  #runner: StateRunner | null = null;
  #opening: Promise<void> | null = null;

  constructor(options: StartGateOptions) {
    this.#options = options;
  }

  /** Start Roubo, or show why the start before this one failed. */
  async start(): Promise<void> {
    const { store, running, showProblem } = this.#options;
    const { startFailure: failure } = store.get();
    // The failure of another build says nothing about this one.
    if (
      isRecord(failure) &&
      failure.version === running.version &&
      typeof failure.message === "string"
    ) {
      showProblem(this.#serverProblem(failure.message));
      return;
    }
    await this.tryAgain();
  }

  /** Open the state and start the server. A call during a start waits for that start. */
  tryAgain(): Promise<void> {
    this.#opening ??= this.#open().finally(() => (this.#opening = null));
    return this.#opening;
  }

  async #open(): Promise<void> {
    const { store, startServer, openApp, showProblem } = this.#options;
    let started: BootstrapResult;
    try {
      const problem = await this.#openState();
      if (problem) {
        showProblem(problem);
        return;
      }
      started = await startServer();
    } catch (error) {
      this.#keepFailure(error);
      return;
    }
    if (store.get().startFailure !== undefined) store.update({ startFailure: undefined });
    if (await openApp(started)) this.#markGoodStart();
  }

  async #openState(): Promise<StartProblem | null> {
    const { roots, running, log, loadRunner } = this.#options;
    this.#runner = await loadRunner();
    if (!this.#runner) return null;
    const { version, buildDate } = running;
    const build = { version, ...(buildDate !== undefined && { buildDate }) };
    const result = this.#runner.openState({ roots: roots(), build, log });
    if (result.status === "ready") return null;
    if (result.status === "newer") return { kind: "newer", writtenBy: result.writtenBy.version };
    const { step, title, reason } = result;
    return {
      kind: "failed-step",
      step,
      ...(title !== undefined && { title }),
      reason,
      isPutBack: !this.#isStateChanged(),
    };
  }

  #keepFailure(error: unknown): void {
    const { store, running, showProblem, startAgain } = this.#options;
    console.error("[roubo] the server did not start:", error);
    const message = String(error);
    const at = new Date().toISOString();
    store.update({ startFailure: { version: running.version, message, at } });
    // Without the record on the disk, a new process would fail and start again without end.
    const { startFailure: kept } = new UpdateStore(store.folder).get();
    if (isRecord(kept) && kept.at === at) startAgain();
    else showProblem(this.#serverProblem(message));
  }

  #serverProblem(message: string): StartProblem {
    return { kind: "server", message, isStateChanged: this.#isStateChanged() };
  }

  #isStateChanged(): boolean {
    const { roubo, userData } = this.#options.roots();
    return [roubo, userData].some(hasOpenTransition);
  }

  #markGoodStart(): void {
    try {
      this.#runner?.markGoodStart({ roots: this.#options.roots() });
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      console.warn(`[roubo] the safety copy of the state was not deleted (${code ?? "unknown"})`);
    }
  }
}
