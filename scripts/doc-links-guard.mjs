#!/usr/bin/env node
// DocLinksGuard (issue #1934). A document links to files of this repository:
// docs/testing.md names six test files as good examples, for instance. A rename
// of such a file breaks the link, and nothing else says so.
//
// This guard reads each tracked Markdown file and fails when a relative link or
// image names a file or a folder that is not tracked, or a heading that the
// target document does not have. It reads committed files only, and it opens no
// URL.
//
// Left out: `.claude/skills/`, which holds vendored copies.
//
// Run with: npm run lint:doc-links

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const SKIPPED = [".claude/skills/"];

const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
  .split("\0")
  .filter(Boolean);
const known = new Set(tracked);
for (const file of tracked) {
  for (let dir = path.posix.dirname(file); dir !== "."; dir = path.posix.dirname(dir)) {
    known.add(dir);
  }
}
known.add(".");

/** Blanks out fenced blocks, and keeps the line numbers. */
function withoutFences(text) {
  let fence = null;
  return text.split("\n").map((line) => {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence === null && mark) {
      fence = mark;
      return "";
    }
    if (fence !== null) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = null;
      return "";
    }
    return line;
  });
}

/** The anchors that GitHub gives to the headings of a document. */
function anchorsOf(file) {
  const seen = new Map();
  const anchors = new Set();
  for (const line of withoutFences(readFileSync(file, "utf8"))) {
    for (const [, id] of line.matchAll(/<a\s[^>]*(?:id|name)="([^"]+)"/g)) anchors.add(id);
    const heading = /^ {0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(line)?.[1];
    if (heading === undefined) continue;
    const slug = heading
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
      .replaceAll(" ", "-");
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    anchors.add(count === 0 ? slug : `${slug}-${count}`);
  }
  return anchors;
}

const anchorCache = new Map();
function hasAnchor(file, anchor) {
  if (!anchorCache.has(file)) anchorCache.set(file, anchorsOf(file));
  return anchorCache.get(file).has(anchor);
}

const LINK =
  /\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)|^\s*\[[^\]]+\]:\s*<?([^\s>]+)>?|\s(?:src|href)="([^"]+)"/g;

const problems = [];
let checked = 0;
for (const file of tracked) {
  if (!file.endsWith(".md") || SKIPPED.some((prefix) => file.startsWith(prefix))) continue;
  withoutFences(readFileSync(file, "utf8")).forEach((line, index) => {
    // An inline code span holds an example, not a link.
    for (const match of line
      .replace(/`[^`]*`/g, (code) => " ".repeat(code.length))
      .matchAll(LINK)) {
      const link = match[1] ?? match[2] ?? match[3];
      if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(link)) continue;
      checked += 1;
      const [target, anchor] = link.split("#");
      const resolved =
        target === ""
          ? file
          : path.posix.normalize(
              path.posix.join(path.posix.dirname(file), decodeURIComponent(target)),
            );
      const at = `${file}:${index + 1}: ${link}`;
      if (!known.has(resolved.replace(/\/$/, ""))) {
        problems.push(`${at}: no tracked file or folder has this path.`);
      } else if (anchor && resolved.endsWith(".md") && !hasAnchor(resolved, anchor)) {
        problems.push(`${at}: ${resolved} has no heading with this anchor.`);
      }
    }
  });
}

if (problems.length > 0) {
  console.error("A document links to something that this repository does not have:\n");
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log(`Each of the ${checked} relative links of the documents has its target.`);
