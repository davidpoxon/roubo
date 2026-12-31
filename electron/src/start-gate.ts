import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BootstrapResult, StateRunner } from "./bootstrap.js";
import { isRecord, UpdateStore } from "./update-store.js";

type OpenStateInput = Parameters<StateRunner["openState"]>[0];

/** Why Roubo did not start. */
export type StartProblem =
  /** A later build wrote the state, in a format that this build does not know. */
  | { kind: "newer"; writtenBy: string; format: number }
  /** A step of the state failed. `title` says what the step changes. */
  | { kind: "failed-step"; step: number; title?: string; reason: string; isPutBack: boolean }
  /** The server did not start. `message` is the text of the error. */
  | { kind: "server"; message: string; isStateChanged: boolean };

export interface StartGateOptions {
  store: UpdateStore;
  running: RouboUpdatesKnownBuild;
  /** The folders of the state. A function, because the app can still move `userData`. */
  roots: () => OpenStateInput["roots"];
  /** Gets each step of the state that ran, and each start of the server that failed. */
  log: (event: "step" | "start-failed", details: Record<string, string>) => void;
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

/** A change of the format in one folder that waits for a good start, or that did not end. */
interface OpenTransition {
  /** The whole record of the format, to compare with an earlier one. */
  text: string;
  /** False when the state files can be partly changed. */
  isComplete: boolean;
}

function openTransition(folder: string | undefined): OpenTransition | null {
  if (folder === undefined) return null;
  try {
    const text = fs.readFileSync(path.join(folder, "state-format.json"), "utf-8");
    const record: unknown = JSON.parse(text);
    if (!isRecord(record) || !isRecord(record.transition)) return null;
    return { text, isComplete: record.format === record.transition.to };
  } catch {
    return null;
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
    const before = this.#openTransitions();
    const result = this.#runner.openState({ roots: roots(), build, log });
    if (result.status === "ready") return null;
    if (result.status === "newer") {
      return { kind: "newer", writtenBy: result.writtenBy.version, format: result.found };
    }
    const { step, title, reason } = result;
    // An update of an earlier start can still wait for a good start. That one is no change.
    const isPutBack = this.#openTransitions().every(
      (after, index) => !after || (after.isComplete && after.text === before[index]?.text),
    );
    return {
      kind: "failed-step",
      step,
      ...(title !== undefined && { title }),
      reason,
      isPutBack,
    };
  }

  #keepFailure(error: unknown): void {
    const { store, running, log, showProblem, startAgain } = this.#options;
    console.error("[roubo] the server did not start:", error);
    const message = String(error);
    // The home folder has the name of the user, and a user can share this log.
    const logged = message.replaceAll(os.homedir(), "~");
    log("start-failed", { version: running.version, message: logged });
    const at = new Date().toISOString();
    store.update({ startFailure: { version: running.version, message, at } });
    // Without the record on the disk, a new process would fail and start again without end.
    const { startFailure: kept } = new UpdateStore(store.folder).get();
    if (isRecord(kept) && kept.at === at) startAgain();
    else showProblem(this.#serverProblem(message));
  }

  #serverProblem(message: string): StartProblem {
    const isStateChanged = this.#openTransitions().some((each) => each !== null);
    return { kind: "server", message, isStateChanged };
  }

  #openTransitions(): (OpenTransition | null)[] {
    const { roubo, userData } = this.#options.roots();
    return [roubo, userData].map(openTransition);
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
