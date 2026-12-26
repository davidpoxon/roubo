// Fails when the built app is missing or older than its sources (#2112).
//
// The browser tests drive the built app, so with an old build they pass or fail
// for code that is no longer there. playwright.config.ts runs this check before
// it starts a server.
//
// The age is the time of the file on disk. A checkout, a pull and an edit all give
// a changed file a new time, so each of them asks for a new build. A file that was
// only deleted does not show.

import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// Each output that a browser run reads, with the sources that its build bundles.
const OUTPUTS = {
  "plugin-sdk/dist/index.js": ["plugin-sdk"],
  "client/dist/index.html": ["client", "shared"],
  "server/dist/index.js": ["server", "shared", "plugin-sdk"],
  "e2e/fixtures/stubbed-plugin/dist/index.js": [
    "e2e/fixtures/stubbed-plugin",
    "shared",
    "plugin-sdk",
  ],
  "e2e/fixtures/clasp-deploy-stub/dist/index.js": [
    "e2e/fixtures/clasp-deploy-stub",
    "shared",
    "plugin-sdk",
  ],
};

// The files of these folders that no build reads.
const NOT_BUILT = /\.test\.tsx?$|(^|\/)(test|__fixtures__)\/|\.md$/;

const timeOf = (file) => statSync(path.join(ROOT, file), { throwIfNoEntry: false })?.mtimeMs;

// Git leaves out the outputs and the dependencies, and has a new file too.
const sources = execFileSync(
  "git",
  ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--"].concat([
    ...new Set(Object.values(OUTPUTS).flat()),
  ]),
  { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
)
  .split("\0")
  .filter((file) => file !== "" && !NOT_BUILT.test(file))
  .map((file) => ({ file, time: timeOf(file) ?? 0 }));

const problems = Object.entries(OUTPUTS).flatMap(([output, folders]) => {
  const built = timeOf(output);
  if (built === undefined) return [`${output} is missing`];
  const newer = sources.find(
    ({ file, time }) => time > built && folders.some((folder) => file.startsWith(`${folder}/`)),
  );
  return newer === undefined ? [] : [`${output} is older than ${newer.file}`];
});

if (problems.length > 0) {
  console.error(
    [
      "The browser tests drive the built app, and this build is not of the code here:",
      ...problems.map((problem) => `  ${problem}`),
      "Run `npm run build`, and then run the tests again.",
    ].join("\n"),
  );
  process.exit(1);
}
