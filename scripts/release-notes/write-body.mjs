// Writes the checked notes as the body of a release that is still a draft on GitHub:
//
//   node scripts/release-notes/write-body.mjs --tag <tag> --body <file>
//
// The body ends with a comment that has the digest of its text. The script replaces a body only
// when the text still has that digest, when the body is empty, or when each line has the form of
// the list of titles that GitHub generates. Each other body is one that the maintainer wrote or
// edited, so it stays. It cannot see that somebody removed or changed a title of that list.
//
// It reads and writes the release through `gh`, in the repository of GH_REPO or of the checkout.
// Exit code 0: the release has the notes, or a line says why it keeps its body. 1: a call failed.
// 2: an argument is wrong.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { InputError } from "./rules.mjs";

const DIGEST = /<!-- release-notes sha256:([0-9a-f]{64}) -->/;
/** The page of the release shows it above the notes. The app shows only what is below a heading. */
const NOT_REVIEWED = "_Nobody reviewed these notes._";

/** The forms of a line in the list of titles that GitHub generates. */
const GENERATED = [
  /^## (?:What's Changed|New Contributors)$/,
  /^\* .+ in https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/,
  /^\*\*Full Changelog\*\*: https:\/\/github\.com\/\S+$/,
  /^<!-- Release notes generated .*-->$/,
];

/** The text of a body without the comment, and the digest in the comment, if there is one. */
export function readBody(body) {
  const digest = DIGEST.exec(body)?.[1];
  // A browser sends each line end as CRLF, also when the maintainer changed nothing.
  return { text: body.replace(DIGEST, "").replaceAll("\r\n", "\n").trim(), digest };
}

export const digestOf = (text) => createHash("sha256").update(text).digest("hex");

const isGenerated = (text) =>
  text
    .split("\n")
    .filter((line) => line.trim())
    .every((line) => GENERATED.some((form) => form.test(line.trim())));

/** Whether a person wrote or changed the body. */
export function isEdited(body) {
  const { text, digest } = readBody(body);
  return digest === undefined ? !isGenerated(text) : digest !== digestOf(text);
}

function gh(...args) {
  return execFileSync("gh", args, { encoding: "utf8", stdio: ["pipe", "pipe", "inherit"] });
}

function writeBody(tag, notes) {
  const fields = "body,isDraft,isPrerelease";
  const release = JSON.parse(gh("release", "view", tag, "--json", fields));
  if (!release.isDraft) {
    return `The release ${tag} is public already, so the run wrote nothing.`;
  }
  if (isEdited(release.body)) {
    return `The run kept an edited body: a person wrote or changed the text of ${tag}. It wrote nothing.`;
  }
  if (!notes) return `The draft has no note, so the release ${tag} keeps its body.`;

  const text = release.isPrerelease ? `${NOT_REVIEWED}\n\n${notes}` : notes;
  const body = `${text}\n\n<!-- release-notes sha256:${digestOf(text)} -->\n`;
  execFileSync("gh", ["release", "edit", tag, "--notes-file", "-"], {
    input: body,
    stdio: ["pipe", "inherit", "inherit"],
  });
  return `The release ${tag} has the notes.`;
}

const USAGE = "Usage: node scripts/release-notes/write-body.mjs --tag <tag> --body <file>";

function readArguments() {
  const text = { type: "string" };
  let values;
  try {
    ({ values } = parseArgs({ options: { tag: text, body: text } }));
  } catch (error) {
    throw new InputError(`${error.message}\n${USAGE}`);
  }
  if (!values.tag || !values.body) throw new InputError(USAGE);
  return values;
}

if (import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try {
    const { tag, body } = readArguments();
    console.log(writeBody(tag, readBody(fs.readFileSync(body, "utf8")).text));
  } catch (error) {
    console.error(error instanceof InputError ? error.message : error);
    process.exitCode = error instanceof InputError ? 2 : 1;
  }
}
