import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll } from "vitest";
import { git } from "../../shared/test/git.js";

/** Make a repository on `main` with one empty commit. */
export function initRepository(dir: string): void {
  git(dir, "init", "-q", "-b", "main", "--template=");
  git(dir, "commit", "-q", "--allow-empty", "-m", "Start");
}

/**
 * Make a git repository one time for the tests of the file. The answer copies it
 * to a folder, and gives what `build` gave: to copy a repository is much faster
 * than to run the git commands that make it.
 */
export function useRepository<T>(build: (dir: string) => T): (dir: string) => T {
  let made: { dir: string; answer: T } | undefined;
  beforeAll(() => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "roubo-repository-"));
    made = { dir, answer: build(dir) };
    return () => fs.rmSync(dir, { recursive: true, force: true });
  });
  return (dir) => {
    if (!made) throw new Error("the repository is made before the first test, not sooner");
    fs.cpSync(made.dir, dir, { recursive: true });
    return made.answer;
  };
}
