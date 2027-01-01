// What the steps of the release notes agree on, with no model: the pull requests of a range of
// two tags, the ones that no user meets, and the names of the private repositories.
//
// It reads git only, so the checkout needs its whole history and its tags.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";

export const REPOSITORY = "davidpoxon/roubo";

const repoRoot = path.resolve(import.meta.dirname, "../..");

/** Something that the reader of the output can correct, such as a wrong argument. */
export class InputError extends Error {}

export function git(...args) {
  return execFileSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/* The range. */

function commitOf(tag) {
  try {
    return git("rev-parse", "--verify", "--quiet", "--end-of-options", `${tag}^{commit}`).trim();
  } catch {
    throw new InputError(
      `${tag} is no tag of this checkout. Fetch the tags and the whole history.`,
    );
  }
}

/** The number in `title (#12)`, which GitHub gives to each squash commit. */
const PULL_OF_SUBJECT = /\(#(\d+)\)$/;

/**
 * Each commit after the tag `from` up to the tag `to`, the oldest one first. `number` is its pull
 * request, or null for a commit that names none.
 *
 * @returns {{ sha: string, subject: string, message: string, number: number | null }[]}
 */
export function readRange(from, to) {
  if (git("rev-parse", "--is-shallow-repository").trim() === "true") {
    throw new InputError("This checkout is shallow. Fetch the tags and the whole history.");
  }
  const range = `${commitOf(from)}..${commitOf(to)}`;
  return git("log", "--reverse", "-z", "--format=%H%n%B", range)
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const [sha, subject, ...message] = entry.split("\n");
      const number = PULL_OF_SUBJECT.exec(subject.trim())?.[1];
      return {
        sha,
        subject,
        message: message.join("\n").trim(),
        number: number === undefined ? null : Number(number),
      };
    });
}

/* The rule step. */

/** The pins of the contracts. Their change can need an action of the user, so it is no test. */
export const PINS = "shared/__fixtures__/contract-baselines/published.json";

const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const TEST_FOLDER = /(^e2e|\/test|\/fixtures|\/__fixtures__|\/_support)\//;
const TEST_SETUP = new Set([
  "vitest.config.ts",
  "playwright.config.ts",
  "eslint-suppressions.json",
]);

const CLASSES = [
  {
    name: "tests",
    has: (file) =>
      file !== PINS && (TEST_FILE.test(file) || TEST_FOLDER.test(file) || TEST_SETUP.has(file)),
  },
  { name: "docs", has: (file) => file.startsWith("docs/") || file.endsWith(".md") },
  {
    name: "CI",
    // The other scripts run in CI or by the maintainer only. npm runs these at an install.
    has: (file) =>
      file.startsWith(".github/") ||
      file === "eslint.config.js" ||
      (file.startsWith("scripts/") && !file.startsWith("scripts/postinstall/")),
  },
];

/**
 * Why a change of these files is nothing that a user meets, or null when a model must read it.
 *
 * @param {string[]} files
 */
export function reasonToOmit(files) {
  const names = new Set();
  for (const file of files) {
    const found = CLASSES.find(({ has }) => has(file));
    if (!found) return null;
    names.add(found.name);
  }
  if (names.size === 0) return "changes no file";
  return `changes only ${[...names].sort().join(", ")}`;
}

/** The files that a commit changes against its first parent. A file that moved counts at both places. */
export function filesOf(sha) {
  const args = ["--no-renames", "--name-only", "-r", "-z"];
  return git("diff-tree", ...args, `${sha}^`, sha)
    .split("\0")
    .filter(Boolean);
}

/* The private repositories. */

/**
 * SHA-256 digests of the lowercased names, so that this public file does not spell them out, as
 * in `scripts/repo-reference-guard.mjs`.
 */
const PRIVATE_SHA256 = new Set([
  "ad866df05e1fb8fd227108a0b9bbfcbd34c35429c10c203fb5c13f1358fe9777",
  "ba5d0ed7a60f04c6b04aa4228dac402cd9c4c23571f39efd7a7aeb5c43d66afb",
  "60096006eb5d4fe6661d492a3237b117492d638bd88435bce6c77bb550981246",
]);
/** The most words, with a hyphen between them, that one of the names has. */
const NAME_WORDS = 3;

const isPrivateName = (name) => PRIVATE_SHA256.has(createHash("sha256").update(name).digest("hex"));

export function namesPrivateRepository(text) {
  for (const [token] of text.toLowerCase().matchAll(/[a-z0-9]+(?:-[a-z0-9]+)*/g)) {
    const words = token.split("-");
    for (let start = 0; start < words.length; start += 1) {
      for (let end = start + 1; end <= Math.min(start + NAME_WORDS, words.length); end += 1) {
        if (isPrivateName(words.slice(start, end).join("-"))) return true;
      }
    }
  }
  return false;
}

const SENTENCES = new Intl.Segmenter("en", { granularity: "sentence" });
/** An empty line, or the start of a list item, a heading, a quote or a table row. */
const BLOCK = /\n\s*\n|\n(?=\s*(?:[-*+>|#]|\d+[.)]\s))/;

/** The text with no sentence that names a private repository. A sentence can be on many lines. */
export function dropPrivateSentences(text) {
  return text
    .split(BLOCK)
    .map((block) =>
      [...SENTENCES.segment(block.replace(/\s*\n\s*/g, " "))]
        .map(({ segment }) => segment)
        .filter((sentence) => !namesPrivateRepository(sentence))
        .join("")
        .trim(),
    )
    .filter(Boolean)
    .join("\n");
}
