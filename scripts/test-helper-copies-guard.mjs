#!/usr/bin/env node
// TestHelperCopiesGuard (issue #1976). Test files shared nothing and copied
// their helpers: a change of one type then needed the same edit in up to 19
// files, and two copies with one name could build different data. The shared
// helpers are now in the test folders that docs/testing.md names. This guard
// fails when two files hold the same helper again.
//
// A helper is a function or a class of a test file or of a shared test folder,
// of three lines or more. It is a copy of one in another file when
//
//   - its code is the same, apart from texts, numbers, its own name and an
//     `export`, or
//   - it has the same name, and 80% or more of its code is the same.
//
// Two different helpers may have one name. A copy that has a new name and is
// partly rewritten passes: the guard cannot tell it from a second helper.
// A renamed copy of a helper that calls itself and also a method of its own name
// passes too.
//
// The guard compares the syntax trees, so comments and layout do not count.
//
// Run with: npm run lint:test-helper-copies

import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const MIN_LINES = 3;
const NEAR = 0.8;

const TEST_FILE = /\.(?:test\.tsx?|spec\.ts)$/;
const TEST_FOLDER = /(?:^|\/)(?:test|_support)\/[^/]+\.tsx?$/;

/**
 * @typedef {object} Helper
 * @property {string} file
 * @property {number} line
 * @property {string} name
 * @property {string[]} code the nodes of its syntax tree, with each text and number as one mark
 * @property {string[]} keys its code as one string. The first has a mark at each use of its own
 *   name, for a helper that calls itself. The second has one at its declaration only, for a helper
 *   that calls a method of the same name.
 */

const isText = (node) =>
  ts.isStringLiteralLike(node) ||
  ts.isNumericLiteral(node) ||
  ts.isTemplateHead(node) ||
  ts.isTemplateMiddleOrTemplateTail(node) ||
  ts.isJsxText(node);

// A shared helper has an `export`, and a copy of it in a test file has none.
const isExport = (node) =>
  node.kind === ts.SyntaxKind.ExportKeyword || node.kind === ts.SyntaxKind.DefaultKeyword;

/** The nodes of the tree of `root`, in order. `isOwnName` finds the name of the helper itself. */
function codeOf(root, isOwnName) {
  const code = [];
  const walk = (node) => {
    if (isExport(node)) return;
    if (isText(node)) code.push("text");
    else if (ts.isIdentifier(node)) code.push(isOwnName(node) ? "itself" : `'${node.text}`);
    else if (ts.isRegularExpressionLiteral(node)) code.push(node.text);
    else {
      code.push(`${node.kind}:${node.operator ?? ""}`);
      const before = code.length;
      ts.forEachChild(node, walk);
      if (code.length > before) code.push(")");
    }
  };
  walk(root);
  return code;
}

/** The identifier with the name of the helper that `node` declares, or undefined. */
function helperName(node) {
  if (ts.isFunctionDeclaration(node) && node.body) return node.name;
  if (ts.isClassDeclaration(node)) return node.name;
  if (!ts.isVariableStatement(node)) return undefined;
  const [{ name, initializer }] = node.declarationList.declarations;
  const isFunction =
    initializer !== undefined &&
    (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer));
  return isFunction && ts.isIdentifier(name) ? name : undefined;
}

/**
 * The helpers of one file, also those inside a `describe` or another function.
 *
 * @param {string} file
 * @param {string} text
 * @returns {Helper[]}
 */
export function helpersOf(file, text) {
  const kind = file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind);
  const helpers = [];
  const visit = (node) => {
    const name = helperName(node);
    if (name !== undefined) {
      const first = source.getLineAndCharacterOfPosition(node.getStart(source)).line;
      const last = source.getLineAndCharacterOfPosition(node.end).line;
      if (last - first + 1 >= MIN_LINES) {
        const code = codeOf(node, ({ text }) => text === name.text);
        const declared = codeOf(node, (identifier) => identifier === name);
        const keys = [code.join(" "), declared.join(" ")];
        helpers.push({ file, line: first + 1, name: name.text, code, keys });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return helpers;
}

/** The part of the code that two helpers share, from 0 to 1, in runs of three nodes. */
export function likeness(a, b) {
  const runs = (code) => code.slice(2).map((_, i) => code.slice(i, i + 3).join(" "));
  const left = new Map();
  for (const run of runs(a)) left.set(run, (left.get(run) ?? 0) + 1);
  let shared = 0;
  for (const run of runs(b)) {
    const count = left.get(run) ?? 0;
    if (count === 0) continue;
    shared += 1;
    left.set(run, count - 1);
  }
  return (2 * shared) / Math.max(1, a.length + b.length - 4);
}

/**
 * Each helper that is a copy of one in another file, with the first such helper.
 *
 * @param {Helper[]} helpers
 * @returns {{ copy: Helper, of: Helper, same: boolean }[]}
 */
export function copiesIn(helpers) {
  const copies = [];
  const byCode = new Map();
  const byName = new Map();
  for (const helper of helpers) {
    const twin = helper.keys
      .flatMap((key) => byCode.get(key) ?? [])
      .find((other) => other.file !== helper.file);
    const near = byName
      .get(helper.name)
      ?.find((other) => other.file !== helper.file && likeness(other.code, helper.code) >= NEAR);
    if (twin !== undefined) copies.push({ copy: helper, of: twin, same: true });
    else if (near !== undefined) copies.push({ copy: helper, of: near, same: false });
    for (const key of helper.keys) byCode.set(key, [...(byCode.get(key) ?? []), helper]);
    byName.set(helper.name, [...(byName.get(helper.name) ?? []), helper]);
  }
  return copies;
}

// Only run the CLI when invoked directly.
if (import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "*.ts", "*.tsx"], {
    encoding: "utf8",
  })
    .split("\n")
    .filter((file) => TEST_FILE.test(file) || TEST_FOLDER.test(file))
    // A shared helper comes first, so a report names it as the one to use.
    .sort((a, b) => Number(TEST_FILE.test(a)) - Number(TEST_FILE.test(b)) || (a < b ? -1 : 1));
  const helpers = files.flatMap((file) => helpersOf(file, readFileSync(file, "utf8")));
  const copies = copiesIn(helpers);
  for (const { copy, of, same } of copies) {
    console.error(
      `${copy.file}:${copy.line} \`${copy.name}\` is ${same ? "a copy" : "almost a copy"} of \`${of.name}\` in ${of.file}:${of.line}`,
    );
  }
  if (copies.length > 0) {
    console.error(
      `\n${copies.length} copied test helper(s). Use the one in the shared test folder, or move it there first: see "Where a helper or a guard goes" in docs/testing.md.`,
    );
    process.exit(1);
  }
  console.log(`No copy among the ${helpers.length} helpers of ${files.length} test files.`);
}
