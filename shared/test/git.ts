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
  return execFileSync("git", [...CONFIG, ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trimEnd();
}
