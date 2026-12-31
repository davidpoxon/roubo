#!/usr/bin/env node
// ClientReachGuard (issue #2040). 19 modules of the client were in no page of the
// app: only their own tests loaded them, 216 tests for code that no user could
// reach. This guard follows the imports from the scripts of client/index.html, and
// fails for a module of client/src that they do not reach.
//
// Test files, client/src/test and declaration files do not have to be reached, and
// an import of theirs reaches nothing. An `import type` counts as an import, and
// `import.meta.glob("<pattern>")` imports each file that the pattern matches. An
// import with a computed path is not seen: the client has none.
//
// Correct a failure in one of two ways: use the module in the app, or remove it with
// its tests.
//
// Run with: npm run lint:client-reach

import { execFileSync } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const HTML = "client/index.html";
const TEST = /\.test\.tsx?$|^client\/src\/test\//;

const modules = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "client/src"], {
  encoding: "utf8",
})
  .split("\n")
  .filter((file) => /\.tsx?$/.test(file) && !file.endsWith(".d.ts") && !TEST.test(file))
  .filter((file) => existsSync(file));

const entries = [
  ...readFileSync(HTML, "utf8").matchAll(/<script\b[^>]*\bsrc="\/(src\/[^"]+)"/g),
].map(([, src]) => `client/${src}`);
if (entries.length === 0) {
  console.error(`ClientReachGuard: ${HTML} loads no script of client/src.`);
  process.exit(1);
}

const { config } = ts.readConfigFile("client/tsconfig.json", ts.sys.readFile);
const { options } = ts.parseJsonConfigFileContent(config, ts.sys, "client");
const cache = ts.createModuleResolutionCache(process.cwd(), (name) => name, options);

/** The modules of the repository that `file` imports. */
function importsOf(file) {
  const text = readFileSync(file, "utf8");
  const patterns = [...text.matchAll(/import\.meta\.glob(?:<[^(]*>)?\(\s*"([^"]+)"/g)];
  const matched = patterns.flatMap(([, pattern]) =>
    globSync(path.join(path.dirname(file), pattern)),
  );
  const { importedFiles } = ts.preProcessFile(text, true, true);
  const imported = importedFiles.flatMap(({ fileName }) => {
    const from = path.resolve(file);
    const { resolvedModule } = ts.resolveModuleName(fileName, from, options, ts.sys, cache);
    return resolvedModule ? [path.relative(".", resolvedModule.resolvedFileName)] : [];
  });
  return [...matched, ...imported];
}

const reached = new Set();
const open = [...entries];
while (open.length > 0) {
  const file = open.pop();
  if (reached.has(file) || !file.startsWith("client/src/") || !/\.tsx?$/.test(file)) continue;
  reached.add(file);
  open.push(...importsOf(file));
}

const lost = modules.filter((file) => !reached.has(file));
if (lost.length > 0) {
  console.error(
    `ClientReachGuard: no page of the app uses ${lost.length} module(s) of the client:\n`,
  );
  for (const file of lost) console.error(`  ${file}`);
  console.error("\nUse each one in the app, or remove it with its tests.");
  process.exit(1);
}
console.log(`ClientReachGuard: the app reaches all ${modules.length} modules of the client.`);
