import cp from "node:child_process";
import dgram from "node:dgram";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, expect } from "vitest";

// What a test may reach (docs/testing.md, #1935):
//
// - No test writes outside the temp directory. `setup-home.ts` covers what the
//   code writes under the home directory, and this guard the rest, such as the
//   repository itself.
// - A unit test and a DOM test start no process, run no git, watch no file and
//   open no socket. A test that needs one of them is an integration test or a
//   journey, and its name says so.
//
// Each call is caught where Node makes it, and not in the text of the test file,
// because most of these calls come from the code that a test calls. Not seen:
// what a child process writes, and a write through a link that points to a path
// that does not exist.
const calls: string[] = [];

// Set after the last hook of the file. What Vitest then writes itself, the
// coverage of the file or a snapshot, is not a call of a test.
let fileDone = false;

function refuse(
  target: object,
  key: string,
  // What the call does, or null for a call that the test may make.
  what: (args: unknown[]) => string | null,
): void {
  const real = Reflect.get(target, key) as ((...args: unknown[]) => unknown) | undefined;
  // Not each function has a form with a callback, one that blocks and one with a
  // promise.
  if (real === undefined) return;
  const guarded = function (this: unknown, ...args: unknown[]) {
    const call = fileDone ? null : what(args);
    if (call === null) return Reflect.apply(real, this, args);
    calls.push(call);
    const error = new Error(`A test does not do this: ${call}`);
    if (target === fs.promises && key !== "watch") return Promise.reject(error);
    throw error;
  };
  // `util.promisify` finds the promise form of a function on the function.
  Object.defineProperties(guarded, Object.getOwnPropertyDescriptors(real));
  Object.defineProperty(target, key, { configurable: true, writable: true, value: guarded });
}

const realPath = fs.realpathSync.native;
const TEMP = realPath(os.tmpdir());

/** The path with its links followed, as far as the path exists. */
function followed(file: string): string {
  try {
    return realPath(file);
  } catch {
    const parent = path.dirname(file);
    return parent === file ? file : path.join(followed(parent), path.basename(file));
  }
}

// Vitest runs no hook in a file whose tests are all skipped, and writes the
// coverage of that file too.
const COVERAGE = path.join(followed(path.resolve("coverage")), ".tmp");

type Outside = (target: unknown) => boolean;

function outside(where: (file: string) => string, tempItself: boolean): Outside {
  return (target) => {
    // Anything else is a file that is open already, and `open` was the check.
    if (typeof target !== "string" && !Buffer.isBuffer(target) && !(target instanceof URL)) {
      return false;
    }
    const name = String(target);
    const file = where(path.resolve(name.startsWith("file:") ? fileURLToPath(name) : name));
    if (file === TEMP) return !tempItself;
    return ![TEMP + path.sep, COVERAGE, os.devNull].some((allowed) => file.startsWith(allowed));
  };
}

const parentFollowed = (file: string) =>
  path.join(followed(path.dirname(file)), path.basename(file));

// A call that changes what a path points to follows a link at the end of the
// path. A call that makes or removes the entry itself does not.
const content = outside(followed, false);
const newEntry = outside((file) => (followed(file) === TEMP ? TEMP : parentFollowed(file)), true);
const oldEntry = outside(parentFollowed, false);

const writes =
  (isOutside: Outside, ...positions: number[]) =>
  (args: unknown[]) => {
    const target = positions.map((position) => args[position]).find(isOutside);
    return target === undefined ? null : `writes ${String(target)}, outside the temp directory`;
  };

const opensToWrite = (flags: unknown) =>
  typeof flags === "string"
    ? /[wa+]/.test(flags)
    : typeof flags === "number" &&
      (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT)) !== 0;

const CONTENT = ["writeFile", "appendFile", "truncate", "utimes", "chmod", "chown"];
const NEW_ENTRY = ["mkdir", "mkdtemp", "mkdtempDisposable"];
const OLD_ENTRY = ["rm", "rmdir", "unlink", "lutimes", "lchmod", "lchown"];
for (const [target, suffix] of [
  [fs, "Sync"],
  [fs, ""],
  [fs.promises, ""],
] as const) {
  for (const key of CONTENT) refuse(target, key + suffix, writes(content, 0));
  for (const key of NEW_ENTRY) refuse(target, key + suffix, writes(newEntry, 0));
  for (const key of OLD_ENTRY) refuse(target, key + suffix, writes(oldEntry, 0));
  for (const key of ["copyFile", "cp"]) refuse(target, key + suffix, writes(content, 1));
  for (const key of ["symlink", "link"]) refuse(target, key + suffix, writes(newEntry, 1));
  refuse(target, `rename${suffix}`, writes(oldEntry, 0, 1));
  refuse(target, `open${suffix}`, (args) =>
    opensToWrite(args[1]) ? writes(content, 0)(args) : null,
  );
}
refuse(fs, "createWriteStream", writes(content, 0));

// The eight `*-live.test.tsx` files start a server too. They are older than the
// names of the levels, and no new file gets that name.
const MAY_REACH_OUT = /\.(int|journey)\.test\.tsx?$|-live\.test\.tsx$/;

if (!MAY_REACH_OUT.test(expect.getState().testPath ?? "")) {
  const rule = "which only an integration test or a journey does";
  const starts = (args: unknown[]) => `starts the process ${String(args[0])}, ${rule}`;
  // `spawn`, `exec`, `execFile` and `fork` all end here.
  refuse(cp.ChildProcess.prototype, "spawn", ([options]) =>
    starts([(options as { file?: string } | undefined)?.file]),
  );
  for (const key of ["spawnSync", "execFileSync", "execSync"]) refuse(cp, key, starts);
  refuse(net.Server.prototype, "listen", () => `opens a server socket, ${rule}`);
  refuse(net.Socket.prototype, "connect", () => `opens a client socket, ${rule}`);
  for (const key of ["bind", "connect", "send"]) {
    refuse(dgram.Socket.prototype, key, () => `opens a datagram socket, ${rule}`);
  }
  const watches = (args: unknown[]) => `watches ${String(args[0])}, ${rule}`;
  refuse(fs, "watch", watches);
  refuse(fs, "watchFile", watches);
  refuse(fs.promises, "watch", watches);
  // `node-pty` starts its process in a native module, so the guard goes on that
  // module when it loads. To load it is not to start one: a test may import code
  // that imports `node-pty`.
  const realDlopen = process.dlopen;
  process.dlopen = ((module: { exports: object }, filename: string, ...rest: []) => {
    realDlopen(module, filename, ...rest);
    if (path.basename(filename) === "pty.node") refuse(module.exports, "fork", starts);
  }) as typeof process.dlopen;
}

// The named imports of a built-in module follow the changes.
syncBuiltinESMExports();

// The code under test can catch the error, so the test fails here also.
function failOnCall(when: string): void {
  const made = [...new Set(calls.splice(0))];
  if (made.length === 0) return;
  throw new Error(
    `${when} reached further than its level allows (docs/testing.md):\n  ${made.join("\n  ")}`,
  );
}
afterEach(() => failOnCall("This test"));
// Vitest runs the `afterAll` hooks from the last to the first, so this one runs
// after each hook of the test file.
afterAll(() => {
  fileDone = true;
  failOnCall("This test file, outside its tests,");
});
