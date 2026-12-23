// The modules of one quarter's mutation sample (#1937, docs/testing.md).

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const SAMPLE_SIZE = 8;
// A shorter module has too few places to break to say much about its tests.
const MIN_LINES = 60;
const SOURCES = ["client/src", "electron", "plugin-sdk/src", "server", "shared"];

export function quarterOf(date) {
  return `${date.getUTCFullYear()}-Q${Math.floor(date.getUTCMonth() / 3) + 1}`;
}

/**
 * The modules that have a unit test or a DOM test beside them, in an order that the
 * name of the quarter gives, and the first eight of them. So each quarter has another
 * sample, and a second run of the same quarter has the same one.
 */
export function sampleOf(quarter) {
  const files = execFileSync("git", ["ls-files", ...SOURCES], { encoding: "utf8" }).split("\n");
  const tracked = new Set(files);
  const hasTest = (file) => {
    const base = file.replace(/\.tsx?$/, "");
    return tracked.has(`${base}.test.ts`) || tracked.has(`${base}.test.tsx`);
  };
  const rank = (file) => createHash("sha256").update(`${quarter} ${file}`).digest("hex");
  return files
    .filter((file) => /\.tsx?$/.test(file) && !/\.d\.ts$/.test(file) && hasTest(file))
    .filter((file) => readFileSync(file, "utf8").split("\n").length >= MIN_LINES)
    .sort((a, b) => rank(a).localeCompare(rank(b)))
    .slice(0, SAMPLE_SIZE);
}
