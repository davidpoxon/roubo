import { execFileSync } from "node:child_process";

// A commit of a test needs no identity, signature or hook of the machine.
const CONFIG = [
  "user.name=Test",
  "user.email=test@example.com",
  "commit.gpgsign=false",
  "core.hooksPath=/dev/null",
].flatMap((entry) => ["-c", entry]);

/** Run git in `cwd`, and give its output with no newline at the end. */
export function git(cwd: string, ...args: string[]): string {
  return run(cwd, args, process.env);
}

/** Make a `git` whose commits have `date`, for a test that reads the age of a commit. */
export function gitAt(date: string): typeof git {
  const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  return (cwd, ...args) => run(cwd, args, env);
}

function run(cwd: string, args: string[], env: NodeJS.ProcessEnv): string {
  return execFileSync("git", [...CONFIG, ...args], {
    cwd,
    encoding: "utf8",
    env,
    stdio: ["ignore", "pipe", "pipe"],
  }).trimEnd();
}
