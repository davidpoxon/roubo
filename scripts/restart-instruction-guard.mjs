#!/usr/bin/env node
// RestartInstructionGuard (HR-FR-019, HR-TC-044). Fails when the docs or the
// client tell the user to restart Roubo. Roubo applies a change of roubo.yaml,
// a plugin directory, a setting, a state file or a project registration while
// it runs, so an instruction to restart or relaunch it for one of those is
// false.
//
// A match is a verb (`restart`, `relaunch` or `reopen`, in any case and
// inflection, with or without a hyphen after `re`) followed by the app
// (`Roubo`, `the app`, `your app`, `this app`, `the desktop app`, `your Roubo`
// or `of Roubo`). Markdown and JSX markup and line breaks between the words do
// not hide a match. Other wordings, such as `quit Roubo and reopen it`, pass.
//
// Every match needs its own allow marker on a line that it spans:
// `restart-guard: allow: <reason>`, with the reason that the restart is still
// needed, such as a change that Roubo refuses to apply live. A marker with no
// reason allows nothing. In Markdown, put the marker in an HTML comment so it
// does not render.
//
// The scan covers the tracked files under docs/ and client/src, and README.md.
// Test files are left out, since no user reads them, and so are binary files.
//
// Run with: npm run lint:restart-instructions

import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** The paths the guard scans, as git pathspecs. */
export const SCAN_PATHS = [
  "docs",
  "client/src",
  "README.md",
  ":(exclude,glob)client/src/**/*.test.ts",
  ":(exclude,glob)client/src/**/*.test.tsx",
  ":(exclude)client/src/test",
];

const ALLOWANCE = /restart-guard: allow:[ \t]*[A-Za-z]/g;

// What can stand between two words: space, Markdown emphasis, code and link
// marks, a non-breaking space, a JSX space expression and an HTML or JSX tag.
const GAP = String.raw`(?:\s|&nbsp;|\{\s*["'\x60]\s*["'\x60]\s*\}|<\/?[A-Za-z][^<>]*>|[*_~\x60\[\]"'>])+`;
const VERB = String.raw`re-?(?:start|launch|open)(?:s|es|ed|ing)?`;
const APP = String.raw`(?:of${GAP})?(?:(?:(?:the|your)${GAP})?roubo|(?:the|your|this)${GAP}(?:desktop${GAP})?app)`;
const INSTRUCTION = new RegExp(String.raw`\b${VERB}${GAP}${APP}\b`, "gi");

/**
 * Return one finding per match in `contents` that no marker allows, as
 * `{ key: "path:line", text }`, where the line is the one the match starts on.
 */
export function findRestartInstructions(path, contents) {
  if (contents.includes("\0")) return [];
  const lines = contents.split("\n");
  const allowances = lines.map((line) => line.match(ALLOWANCE)?.length ?? 0);
  const lineOf = (index) => contents.slice(0, index).split("\n").length - 1;

  const findings = [];
  for (const match of contents.matchAll(INSTRUCTION)) {
    const first = lineOf(match.index);
    const last = lineOf(match.index + match[0].length - 1);
    let allowing = first;
    while (allowing <= last && allowances[allowing] === 0) allowing += 1;
    if (allowing <= last) {
      allowances[allowing] -= 1;
      continue;
    }
    findings.push({ key: `${path}:${first + 1}`, text: lines[first].trim() });
  }
  return findings;
}

/** Scan every tracked file under the scan paths of the repository at `cwd`. */
export function scanTrackedFiles(cwd) {
  const files = execFileSync("git", ["ls-files", "-z", "--", ...SCAN_PATHS], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter(Boolean);
  const findings = [];
  for (const file of files) {
    let contents;
    try {
      contents = readFileSync(join(cwd, file), "utf8");
    } catch {
      // A tracked path deleted in the working tree.
      continue;
    }
    findings.push(...findRestartInstructions(file, contents));
  }
  return findings;
}

// Only run the CLI when invoked directly, not when imported.
if (import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const findings = scanTrackedFiles(process.cwd());

  if (findings.length > 0) {
    console.error(
      `Found ${findings.length} instruction(s) to restart Roubo.\n` +
        "Roubo applies a change of roubo.yaml, a plugin, a setting, a state file or a project registration " +
        "while it runs, so describe what happens live instead. When a restart is still needed, such as for a " +
        'change that Roubo refuses to apply live, put "restart-guard: allow: <reason>" on the line, once for ' +
        "each instruction.\n",
    );
    for (const f of findings) console.error(`  ${f.key}: ${f.text}`);
    process.exit(1);
  }

  console.log("No instructions to restart Roubo found.");
}
