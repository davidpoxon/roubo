// Fails when the built app is missing or older than its sources (#2112).
//
// The browser tests drive the built app, so with an old build they pass or fail
// for code that is no longer there. playwright.config.ts runs this check before
// it starts a server.
//
// The age is the time of the file on disk. A checkout, a pull and an edit all give
// a changed file a new time, so each of them asks for a new build. A file that was
// only deleted does not show, and neither does a dependency that changed only in
// package-lock.json.

import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// Each output that a browser run reads, with the sources that its build bundles.
// The desktop app also loads the server, whose bundle holds shared/.
const OUTPUTS = {
  "plugin-sdk/dist/index.js": ["plugin-sdk"],
  "client/dist/index.html": ["client", "shared", "design-tokens"],
  "server/dist/index.js": ["server", "shared"],
  "electron/dist/main.js": ["electron", "shared"],
  "e2e/fixtures/stubbed-plugin/dist/index.js": [
    "e2e/fixtures/stubbed-plugin",
    "shared",
    "plugin-sdk",
  ],
  "e2e/fixtures/clasp-deploy-stub/dist/index.js": ["e2e/fixtures/clasp-deploy-stub", "plugin-sdk"],
};

// The files of these folders that no output holds: tests, documents, what a stub
// reads as it runs, hidden files such as the swap file of an editor, and the icons in
// electron/build, which `npm run electron:make` writes again after the build.
const NOT_BUILT =
  /\.test\.tsx?$|\.md$|(^|\/)(test|__fixtures__|scenarios)\/|roubo-plugin\.yaml$|(^|\/)\.[^/]*$|^electron\/build\//;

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
