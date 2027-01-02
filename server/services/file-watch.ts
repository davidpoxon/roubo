/**
 * The file watches of the server, which a process of their own holds: see `watch-process.ts`
 * for the reason (#2388). The process starts with the first watch, and starts again for the
 * next one when it ended by itself.
 */
import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { WatchEvent, WatchRequest, WatchSpec } from "./watch-process.js";

export type { WatchSpec };

/** What a watch tells its owner. Nothing comes during the call that opens it, nor after its close. */
export interface WatchHandlers {
  onReady?: () => void;
  /** Something changed at this absolute path. */
  onChange: (absPath: string) => void;
  /** The watch sees nothing any more. Its owner closes it, and can open a new one. */
  onLost?: () => void;
  onError?: (code: string) => void;
}

export interface FileWatch {
  /** End the watch. This never blocks. */
  close: () => void;
}

/** After this many ends of the process within the time, Roubo does not start it again yet. */
const MAX_ENDS = 3;
const ENDS_WINDOW_MS = 60_000;

const handlers = new Map<number, WatchHandlers>();
let lastId = 0;
let watchProcess: ChildProcess | null = null;
let ends: number[] = [];

// A checkout has the source, and a build has the compiled file beside the server.
const PROCESS_FILE = fileURLToPath(
  new URL(
    import.meta.url.endsWith(".ts") ? "./watch-process.ts" : "./watch-process.js",
    import.meta.url,
  ),
);

/** Tell an owner that its watch is lost. It may open a new one, and can fail in that. */
function tellLost(owner: WatchHandlers | undefined): void {
  try {
    owner?.onLost?.();
  } catch (err) {
    console.warn(`[file-watch] a watch was not opened again: ${String(err)}`);
  }
}

function noteEnd(reason: unknown): void {
  ends.push(Date.now());
  console.warn(`[file-watch] the process of the file watches ended: ${String(reason)}`);
}

function startProcess(): ChildProcess {
  const started = fork(PROCESS_FILE, ["serve-watches"], {
    execArgv: [],
    // Keeps a RegExp as it is.
    serialization: "advanced",
  });
  // The watches do not keep the server alive.
  started.unref();
  started.channel?.unref();
  started.on("message", (message) => {
    const event = message as WatchEvent;
    const owner = handlers.get(event.id);
    if (event.event === "ready") owner?.onReady?.();
    else if (event.event === "change") owner?.onChange(event.path);
    else if (event.event === "lost") tellLost(owner);
    else owner?.onError?.(event.code);
  });
  const onEnd = (reason: unknown) => {
    if (watchProcess !== started) return;
    watchProcess = null;
    noteEnd(reason);
    const owners = [...handlers.values()];
    handlers.clear();
    for (const owner of owners) tellLost(owner);
  };
  started.on("error", onEnd);
  started.on("exit", (code, signal) => onEnd(signal ?? code));
  return started;
}

function send(request: WatchRequest): void {
  // A process that ended, or that could not start and has no channel, tells it with its own
  // event, so the error of a send says nothing new.
  if (watchProcess?.connected) watchProcess.send(request, () => {});
}

/** Watch a folder. An error of the watch does not end it. */
export function openWatch(spec: WatchSpec, owner: WatchHandlers): FileWatch {
  const id = ++lastId;
  handlers.set(id, owner);
  const close = () => {
    if (handlers.delete(id)) send({ id, close: true });
  };
  ends = ends.filter((at) => at > Date.now() - ENDS_WINDOW_MS);
  if (!watchProcess && ends.length < MAX_ENDS) {
    try {
      watchProcess = startProcess();
    } catch (err) {
      noteEnd(err);
    }
  }
  if (watchProcess) {
    send({ id, open: spec });
  } else {
    // No events for now. The poll of an input watch still finds each change, and the list of
    // the jigs is read again when its cache expires.
    queueMicrotask(() => handlers.get(id)?.onReady?.());
    setTimeout(() => tellLost(handlers.get(id)), ENDS_WINDOW_MS).unref();
  }
  return { close };
}

/** End the process of the watches, and with it each watch that is still open. */
export function endWatchProcess(): void {
  const ending = watchProcess;
  watchProcess = null;
  handlers.clear();
  // No signal that it can handle: an exit of its own would close each watch.
  ending?.kill("SIGKILL");
}
