#!/usr/bin/env node
// SdkDocsGuard (AP-TC-119 S002, issue #1890). docs/plugin-sdk.md documents the
// agent surface of the plugin SDK. This guard checks each name that the
// document must carry against the names that the SDK barrel exports, so the
// document cannot describe something that the SDK no longer ships, and a
// rename cannot leave the document stale.
//
// It reads two committed files: the document, and plugin-sdk/src/index.ts.
//
// The check was a test file until #1890. Its subject is a document and source
// text, and not what the SDK does, so it runs in the `lint` job.
//
// Run with: npm run lint:sdk-docs

import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import ts from "typescript";

export const DOC_PATH = "docs/plugin-sdk.md";
export const BARREL_PATH = "plugin-sdk/src/index.ts";

// The entry point that the document tells an author to call. It must be a
// value export of the barrel, and a fenced example must import it.
const ENTRY_POINT = "defineAgentPlugin";

// The types that the document uses to explain the agent contract. A type
// export is erased when the SDK is built, so the barrel source is the check.
const DOCUMENTED_TYPES = ["AgentContract", "AgentLaunchDescriptor"];

/**
 * The names that a barrel file exports with `export { ... }` declarations.
 *
 * @param {string} src - the contents of the barrel file.
 * @returns {{values: Set<string>, types: Set<string>}}
 */
export function barrelExports(src) {
  const file = ts.createSourceFile("index.ts", src, ts.ScriptTarget.Latest, true);
  const values = new Set();
  const types = new Set();
  for (const statement of file.statements) {
    if (!ts.isExportDeclaration(statement)) continue;
    const clause = statement.exportClause;
    if (!clause || !ts.isNamedExports(clause)) continue;
    for (const element of clause.elements) {
      const typeOnly = statement.isTypeOnly || element.isTypeOnly;
      (typeOnly ? types : values).add(element.name.text);
    }
  }
  return { values, types };
}

/**
 * What the document lacks.
 *
 * @param {string} doc - the contents of docs/plugin-sdk.md.
 * @param {{values: Set<string>, types: Set<string>}} exported - the exports of
 *   the SDK barrel.
 * @returns {string[]} one line for each problem.
 */
export function docProblems(doc, exported) {
  const problems = [];
  // The fenced code blocks of the document, contents only.
  const fenced = [...doc.matchAll(/```[a-z]*\n([\s\S]*?)```/g)].map((m) => m[1]);

  if (!/^##\s+Agent contract\s*$/m.test(doc)) {
    problems.push(`${DOC_PATH}: no "## Agent contract" section.`);
  }

  if (!exported.values.has(ENTRY_POINT)) {
    problems.push(`${BARREL_PATH}: ${ENTRY_POINT} is not a value export of the SDK barrel.`);
  }
  if (!doc.includes(ENTRY_POINT)) {
    problems.push(`${DOC_PATH}: does not name ${ENTRY_POINT}.`);
  }
  const importsEntryPoint = new RegExp(
    `import\\s*{[^}]*${ENTRY_POINT}[^}]*}\\s*from\\s*"@roubo/plugin-sdk"`,
  );
  if (!fenced.some((block) => importsEntryPoint.test(block))) {
    problems.push(
      `${DOC_PATH}: no fenced example imports ${ENTRY_POINT} from "@roubo/plugin-sdk".`,
    );
  }

  // The one method of the contract, named in the document and in a type that
  // the barrel exports.
  if (!doc.includes("translateLaunch")) {
    problems.push(`${DOC_PATH}: does not name the contract method translateLaunch.`);
  }
  if (!exported.types.has("AgentContractMethodName")) {
    problems.push(`${BARREL_PATH}: AgentContractMethodName is not a type export of the barrel.`);
  }

  for (const typeName of DOCUMENTED_TYPES) {
    if (!exported.types.has(typeName)) {
      problems.push(`${BARREL_PATH}: ${typeName} is not a type export of the SDK barrel.`);
    }
    if (!doc.includes(typeName)) {
      problems.push(`${DOC_PATH}: does not describe ${typeName}.`);
    }
  }

  if (!fenced.some((block) => /^\s*kind:\s*agent\s*$/m.test(block))) {
    problems.push(`${DOC_PATH}: no fenced manifest example declares \`kind: agent\`.`);
  }

  if (!/^###\s+Agent compatibility\s*$/m.test(doc)) {
    problems.push(`${DOC_PATH}: no "### Agent compatibility" section.`);
  }
  // The window has two bounds. A document that names the block and neither
  // bound does not tell an author what to write.
  const block = fenced.find((b) => /^\s*agentCompatibility:\s*$/m.test(b));
  if (block === undefined) {
    problems.push(`${DOC_PATH}: no fenced example declares \`agentCompatibility:\`.`);
  } else {
    for (const bound of ["minVersion", "testedCeiling"]) {
      if (!new RegExp(`^\\s*${bound}:`, "m").test(block)) {
        problems.push(`${DOC_PATH}: the agentCompatibility example has no \`${bound}:\`.`);
      }
    }
  }

  return problems;
}

// Only run the CLI when invoked directly.
if (import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const doc = readFileSync(DOC_PATH, "utf8");
  const exported = barrelExports(readFileSync(BARREL_PATH, "utf8"));
  const problems = docProblems(doc, exported);

  if (problems.length > 0) {
    console.error(
      `Found ${problems.length} problem(s) between ${DOC_PATH} and the agent surface of the SDK. ` +
        "Correct the document, or the export, so that the two agree.\n",
    );
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }

  console.log(`${DOC_PATH} documents the agent surface that ${BARREL_PATH} exports.`);
}
