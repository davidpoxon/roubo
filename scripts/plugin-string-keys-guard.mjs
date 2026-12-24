#!/usr/bin/env node
// PluginStringKeysGuard (IP-NFR-025, IP-TC-155, issue #1890). The text that an
// integration-plugin component shows to the user sits in a module-scope
// STRINGS or LABELS record (see docs/plugin-sdk.md, or
// EnablePluginPromptModal.tsx for the convention). This guard walks the JSX of
// each opted-in file and fails on inline English text, and on an English
// string literal in an attribute that the user sees or hears.
//
// Components outside the list are not covered. Add a file to OPTED_IN when a
// new integration-plugin component lands.
//
// The check was a test file until #1890. Its subject is source text and not
// what the app does, so it runs in the `lint` job.
//
// Run with: npm run lint:string-keys

import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

export const OPTED_IN = [
  "client/src/components/EnablePluginPromptModal.tsx",
  "client/src/components/IssueSourceTile.tsx",
  "client/src/components/MissingPluginDialog.tsx",
  "client/src/components/PluginConfigureDialog.tsx",
  "client/src/components/SwitchIntegrationDialog.tsx",
  "client/src/components/settings/plugins/ConnectionStatusPill.tsx",
  "client/src/components/settings/plugins/ErroredBanner.tsx",
  "client/src/components/settings/plugins/IncompatibleBanner.tsx",
  "client/src/components/settings/plugins/InstallPluginDialog.tsx",
  "client/src/components/settings/plugins/InvalidBanner.tsx",
  "client/src/components/settings/plugins/PluginCard.tsx",
  "client/src/components/settings/plugins/PluginIcon.tsx",
  "client/src/components/settings/plugins/PluginsTab.tsx",
  "client/src/components/settings/plugins/SourceLabel.tsx",
  "client/src/components/settings/plugins/StatusPill.tsx",
  "client/src/components/settings/plugins/UninstallPluginDialog.tsx",
  "client/src/components/settings/plugins/ViewLogsDialog.tsx",
  "client/src/components/settings/plugins/install-screens.tsx",
];

const USER_VISIBLE_ATTRS = new Set([
  "aria-label",
  "aria-description",
  "aria-roledescription",
  "aria-placeholder",
  "title",
  "placeholder",
  "alt",
  "label",
  "description",
  "error",
  "errorMessage",
]);

const HAS_ENGLISH_WORD = /[A-Za-z]{2,}/;

function attrName(attr) {
  const name = attr.name;
  if (ts.isIdentifier(name)) return name.text;
  return `${name.namespace.text}-${name.name.text}`;
}

function lineOf(node, file) {
  return file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
}

function isJsxChild(node) {
  const parent = node.parent;
  return !!parent && (ts.isJsxElement(parent) || ts.isJsxFragment(parent));
}

// The strings inside a `const STRINGS = { ... }` or `const LABELS = { ... }`
// record are the keyed text. Some entries are React nodes (a fragment that puts
// a `<code>` span between two pieces of prose), so every node below such a
// declaration is exempt.
function isInsideStringsRecord(node) {
  let cur = node.parent;
  while (cur) {
    if (ts.isVariableDeclaration(cur) && ts.isIdentifier(cur.name)) {
      const name = cur.name.text;
      if (name === "STRINGS" || name === "LABELS") return true;
    }
    cur = cur.parent;
  }
  return false;
}

/**
 * The inline English of one TSX source text.
 *
 * @param {string} fileName - the name of the file, for the parser.
 * @param {string} src - the contents of the file.
 * @returns {{line: number, kind: string, detail: string}[]}
 */
export function inlineEnglishIn(fileName, src) {
  const file = ts.createSourceFile(fileName, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const violations = [];

  const visit = (node) => {
    if (isInsideStringsRecord(node)) {
      ts.forEachChild(node, visit);
      return;
    }
    if (ts.isJsxText(node)) {
      const trimmed = node.text.trim();
      if (trimmed.length > 0 && HAS_ENGLISH_WORD.test(trimmed)) {
        violations.push({
          line: lineOf(node, file),
          kind: "jsx-text",
          detail: trimmed.slice(0, 80),
        });
      }
    } else if (ts.isJsxExpression(node) && isJsxChild(node) && node.expression) {
      const expr = node.expression;
      if (
        (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) &&
        HAS_ENGLISH_WORD.test(expr.text)
      ) {
        violations.push({
          line: lineOf(node, file),
          kind: "jsx-child-string",
          detail: `{${JSON.stringify(expr.text).slice(0, 80)}}`,
        });
      } else if (ts.isTemplateExpression(expr)) {
        const headHasEnglish = HAS_ENGLISH_WORD.test(expr.head.text);
        const spansHaveEnglish = expr.templateSpans.some((s) =>
          HAS_ENGLISH_WORD.test(s.literal.text),
        );
        if (headHasEnglish || spansHaveEnglish) {
          violations.push({
            line: lineOf(node, file),
            kind: "jsx-child-string",
            detail: "inline template literal in JSX child",
          });
        }
      }
    } else if (ts.isJsxAttribute(node)) {
      const name = attrName(node);
      if (USER_VISIBLE_ATTRS.has(name) && node.initializer) {
        const init = node.initializer;
        let literal;
        if (ts.isStringLiteral(init)) {
          literal = init.text;
        } else if (ts.isJsxExpression(init) && init.expression) {
          const e = init.expression;
          if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) {
            literal = e.text;
          }
        }
        if (literal !== undefined && HAS_ENGLISH_WORD.test(literal)) {
          violations.push({
            line: lineOf(node, file),
            kind: "jsx-attribute",
            detail: `${name}=${JSON.stringify(literal).slice(0, 80)}`,
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(file);
  return violations;
}

// Only run the CLI when invoked directly.
if (import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const problems = [];
  for (const relPath of OPTED_IN) {
    const abs = resolve(process.cwd(), relPath);
    let src;
    try {
      src = readFileSync(abs, "utf8");
    } catch {
      problems.push(`  ${relPath}: the file is in the list of this guard and is not there.`);
      continue;
    }
    for (const v of inlineEnglishIn(abs, src)) {
      problems.push(`  ${relPath}:${v.line} [${v.kind}] ${v.detail}`);
    }
  }

  if (problems.length > 0) {
    console.error(
      `Found ${problems.length} problem(s) with inline English in integration-plugin components. ` +
        "Put the text in a module-scope STRINGS or LABELS record " +
        "(see docs/plugin-sdk.md, EnablePluginPromptModal.tsx).\n",
    );
    for (const problem of problems) console.error(problem);
    process.exit(1);
  }

  console.log(
    `No inline English in the JSX of ${OPTED_IN.length} integration-plugin component(s).`,
  );
}
