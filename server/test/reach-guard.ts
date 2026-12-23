import cp from "node:child_process";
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
// because most of these calls come from the code that a test calls. What a child
// process writes is not seen.
const calls: string[] = [];

function refuse(
  target: object,
  key: string,
  // What the call does, or null for a call that the test may make.
  what: (args: unknown[]) => string | null,
): void {
  const real = Reflect.get(target, key) as (...args: unknown[]) => unknown;
  const guarded = function (this: unknown, ...args: unknown[]) {
    const call = what(args);
    if (call === null) return Reflect.apply(real, this, args);
    calls.push(call);
    const error = new Error(`A test does not do this: ${call}`);
    if (target === fs.promises) return Promise.reject(error);
    throw error;
  };
  // `util.promisify` finds the promise form of a function on the function.
  Object.defineProperties(guarded, Object.getOwnPropertyDescriptors(real));
  Object.defineProperty(target, key, { configurable: true, writable: true, value: guarded });
}

const WRITABLE = [os.tmpdir(), fs.realpathSync(os.tmpdir())];

function outside(target: unknown): boolean {
  // A number is a file that is open already.
  if (typeof target === "number") return false;
  const name = String(target);
  const file = path.resolve(name.startsWith("file:") ? fileURLToPath(name) : name);
  return file !== os.devNull && !WRITABLE.some((dir) => file.startsWith(dir + path.sep));
}

const writes =
  (...positions: number[]) =>
  (args: unknown[]) => {
    const target = positions.map((position) => args[position]).find(outside);
    return target === undefined ? null : `writes ${String(target)}, outside the temp directory`;
  };

const opensToWrite = (flags: unknown) =>
  typeof flags === "string"
    ? /[wa+]/.test(flags)
    : typeof flags === "number" &&
      (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT)) !== 0;

const ONE_PATH = ["writeFile", "appendFile", "mkdir", "mkdtemp", "rm", "rmdir", "unlink"];
const COPY = ["copyFile", "cp", "symlink", "link"];
for (const [target, suffix] of [
  [fs, "Sync"],
  [fs, ""],
  [fs.promises, ""],
] as const) {
  for (const key of [...ONE_PATH, "truncate", "utimes", "chmod"]) {
    refuse(target, key + suffix, writes(0));
  }
  for (const key of COPY) refuse(target, key + suffix, writes(1));
  refuse(target, `rename${suffix}`, writes(0, 1));
  refuse(target, `open${suffix}`, (args) => (opensToWrite(args[1]) ? writes(0)(args) : null));
}
refuse(fs, "createWriteStream", writes(0));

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
  for (const key of ["watch", "watchFile"]) {
    refuse(fs, key, (args) => `watches ${String(args[0])}, ${rule}`);
  }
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
afterAll(() => failOnCall("This test file, outside its tests,"));
