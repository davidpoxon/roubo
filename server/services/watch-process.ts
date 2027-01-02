/**
 * The process that holds the file watches of the server (#2388). On macOS the close of one
 * watch sets up every other one again, and blocks its process until that is done, which takes
 * seconds when the file event service is busy. Here it blocks neither the server nor the end
 * of the desktop app, which ends this process with a signal and closes no watch.
 *
 * `file-watch.ts` starts it. Node runs this file as it is in a checkout, with its types
 * stripped, so it imports no other file of the server.
 */
import fs from "node:fs";
import path from "node:path";
import { watch } from "chokidar";

/** What one watch looks at. */
export type WatchSpec =
  /** The entries directly in a folder, with no look at what each event is about. */
  | { kind: "folder"; dir: string }
  /** A folder and what is below it, without following a symlink. */
  | {
      kind: "tree";
      dir: string;
      /** How deep below the folder. No limit when absent. */
      depth?: number;
      /** The only entries directly in the folder to watch. */
      allow?: readonly string[];
      /** The paths to leave out, each relative to the folder and with `/` between its parts. */
      ignored?: RegExp;
    };

export type WatchRequest = { id: number } & ({ open: WatchSpec } | { close: true });

export type WatchEvent = { id: number } & (
  | { event: "ready" }
  | { event: "change"; path: string }
  /** The watch does not see its folder any more, as after a rename or a removal of it. */
  | { event: "lost" }
  | { event: "error"; code: string }
);

/** How often to look whether chokidar dropped a folder with no event. */
const LOST_POLL_MS = 1_000;

/**
 * How long after its request a watch closes. In a move of a project the close of the old watch
 * then does not block the start of the new one.
 */
const CLOSE_DELAY_MS = 1_000;

interface OpenWatch {
  close: () => unknown;
  isLost: () => boolean;
}

const codeOf = (err: unknown) => (err as NodeJS.ErrnoException).code ?? "unknown";

function openFolder(dir: string, send: (event: string, detail?: object) => void): OpenWatch {
  const watcher = fs.watch(dir, () => send("change", { path: dir }));
  watcher.on("error", (err) => send("error", { code: codeOf(err) }));
  send("ready");
  return { close: () => watcher.close(), isLost: () => false };
}

function openTree(
  { dir, depth, allow, ignored }: Extract<WatchSpec, { kind: "tree" }>,
  send: (event: string, detail?: object) => void,
): OpenWatch {
  // On Linux, inotify reports the watched directory's own rename or deletion
  // as a `rename` of its basename, so chokidar asks about `<dir>/<basename>`
  // before it notices that the root is gone. Ignoring that path drops the
  // root's unlinkDir, and a directory renamed away and back is never re-armed.
  const selfEventPath = path.join(dir, path.basename(dir));
  let isReady = false;
  const watcher = watch(dir, {
    ignoreInitial: true,
    persistent: true,
    // An entry that is a symlink is watched as a link, never followed out.
    followSymlinks: false,
    ignored: (p) => {
      const abs = path.resolve(p);
      const parts = path.relative(dir, abs).split(path.sep);
      if (abs === dir || abs === selfEventPath || parts[0] === "..") return false;
      if (allow && !allow.includes(parts[0])) return true;
      return ignored?.test(parts.join("/")) ?? false;
    },
    ...(depth === undefined ? {} : { depth }),
  });
  watcher.once("ready", () => {
    isReady = true;
    send("ready");
  });
  watcher.on("all", (event, p) => {
    const abs = path.resolve(p);
    // A rename of the watched directory makes chokidar drop its own watch of it with an
    // unlinkDir for the root, even when the directory is back (same inode) at once.
    if (event === "unlinkDir" && abs === dir) send("lost");
    else send("change", { path: abs });
  });
  watcher.on("error", (err) => send("error", { code: codeOf(err) }));
  return {
    close: () => watcher.close(),
    isLost: () => isReady && !Object.hasOwn(watcher.getWatched(), dir),
  };
}

/** Hold the watches that the requests ask for. Returns what takes a request. */
export function serveWatches(send: (event: WatchEvent) => void): (request: WatchRequest) => void {
  const watches = new Map<number, OpenWatch>();

  setInterval(() => {
    for (const [id, { isLost }] of watches) if (isLost()) send({ id, event: "lost" });
  }, LOST_POLL_MS).unref();

  return (request) => {
    const { id } = request;
    if ("close" in request) {
      const closing = watches.get(id);
      watches.delete(id);
      if (closing) setTimeout(closing.close, CLOSE_DELAY_MS);
      return;
    }
    const sendOwn = (event: string, detail?: object) =>
      send({ id, event, ...detail } as WatchEvent);
    try {
      const { open } = request;
      watches.set(
        id,
        open.kind === "tree" ? openTree(open, sendOwn) : openFolder(open.dir, sendOwn),
      );
    } catch (err) {
      sendOwn("error", { code: codeOf(err) });
      sendOwn("ready");
    }
  };
}

// A test imports this file too.
if (process.argv[2] === "serve-watches") {
  const take = serveWatches((event) => process.send?.(event));
  process.on("message", (request) => take(request as WatchRequest));
  // The server ended, also by a crash. An exit would close each watch.
  process.on("disconnect", () => process.kill(process.pid, "SIGKILL"));
  // Ctrl+C in a terminal goes to this process too, and the server decides when it ends.
  process.on("SIGINT", () => {});
}
