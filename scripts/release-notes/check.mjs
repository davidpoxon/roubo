// Checks the notes of a release against the commits between two tags, with no model:
//
//   node scripts/release-notes/check.mjs --from <tag> --to <tag> --body <file> [--omitted <file>]
//
// `--omitted` is the list of the pull requests with no note, as JSON: `[{ number, title, reason }]`.
// Without it, each pull request of the range needs a note.
//
// Exit code 0: the body meets each rule. 1: a line names each broken rule. 2: the check did not
// end, for example because an argument is wrong. It reads git and the body only, and it needs the
// whole history.
//
// It prints no private name, because the log of a workflow is public.

import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { git, InputError, namesPrivateRepository, PINS, readRange, REPOSITORY } from "./rules.mjs";

const NEEDS_ACTION = "Needs action";
const HEADINGS = ["New", "Changed", "Fixed", NEEDS_ACTION];
const LEDGER = "schema/state-format.json";

/* The body. The rules for a heading and a note are those of client/src/lib/release-notes.ts. */

const COMMENT = /<!--[\s\S]*?-->/g;
const HEADING = /^#{1,6}\s+(.*)$/;
/** A heading for GitHub, which the app reads as text. */
const OTHER_HEADING = /^ {1,3}#{1,6}\s|^ {0,3}(?:=+|-{2,})\s*$|<h[1-6]\b/i;
const LIST_ITEM = /^\s*[-*+]\s+(.*)$/;
/** GitHub shows no link in a code span. */
const CODE = /(?<![`\\])(`+)(?!`)[^\n]*?(?<!`)\1(?!`)/g;
/** Each Markdown link, and not an image. */
const LINK = /(?<!!)\[([^[\]]*)\]\(([^()\s]*)[^()]*\)/g;
/** The links that the app shows as a link. */
const APP_LINK = /(?<!!)\[([^[\]]+)\]\((https:\/\/[^\s()]+)\)/g;
const BARE_URL = /(?:https?:\/\/|www\.)[^\s()<>[\]"']+/gi;
/** A reference that GitHub shows as a link, such as `#12`, `GH-12` or `owner/name#12`. */
const REFERENCE = /(?<![\w&])(?:([\w.-]+\/[\w.-]+)?#|GH-)(\d{1,6})\b/gi;
const PULL_URL = new RegExp(`^https://github\\.com/${REPOSITORY}/pull/(\\d+)$`);

const SPEC_ID = /\b(?:[A-Z][A-Z0-9]*-)*(?:FR|NFR|US|TC|WU|SPIKE)-\d{3,}\b/g;
const EM_DASH = /\u2014|&mdash;|&#8212;|&#x2014;/i;

/**
 * Each heading, each note with the heading above it, and each line that the app does not show as
 * it is on GitHub.
 */
function readBody(body) {
  const headings = [];
  const notes = [];
  const unread = [];
  let heading;
  /** Whether the next line can go on with the last note. */
  let isOpen = false;
  for (const line of body.replace(COMMENT, " ").split("\n")) {
    const found = HEADING.exec(line)?.[1].trim();
    const item = LIST_ITEM.exec(line)?.[1];
    const text = (item ?? line).trim();
    if (OTHER_HEADING.test(line.replace(CODE, "x"))) {
      unread.push(`a heading is not in the form "## New": ${shorten(text)}`);
    } else if (text && found === undefined && heading === undefined) {
      unread.push(`a text is above the first heading: ${shorten(text)}`);
    }
    if (found !== undefined) {
      heading = found;
      headings.push(found);
      isOpen = false;
    } else if (!text || heading === undefined) {
      isOpen = false;
    } else if (item === undefined && isOpen) {
      notes.at(-1).text += ` ${text}`;
    } else {
      notes.push({ heading, text });
      isOpen = true;
    }
  }
  return { headings, notes, unread };
}

const pullOf = (url) => {
  const number = PULL_URL.exec(url)?.[1];
  return number === undefined ? undefined : Number(number);
};

/** The pull requests that a note links, in the one form that the app shows as a link. */
function pullsOf({ text }) {
  const pulls = [...text.replace(CODE, " ").matchAll(APP_LINK)].map(([, , url]) => pullOf(url));
  return pulls.filter((number) => number !== undefined);
}

const shorten = (text) => {
  if (namesPrivateRepository(text)) return "(a text that names a private repository)";
  return text.length > 70 ? `"${text.slice(0, 70)}..."` : `"${text}"`;
};

function* checkHeadings({ headings, unread }) {
  yield* unread;
  for (const heading of headings) {
    if (!HEADINGS.includes(heading)) {
      yield `the heading ${shorten(heading)} is not one of: ${HEADINGS.join(", ")}`;
    }
  }
}

function* checkLinks({ headings, notes }, inRange) {
  for (const note of notes) {
    if (pullsOf(note).length === 0)
      yield `a note has no link to a pull request: ${shorten(note.text)}`;
  }

  // A code span can be on two lines of a note, so this reads each note as one line.
  const text = [...headings, ...notes.map((note) => note.text)]
    .map((part) => part.replace(CODE, " "))
    .join("\n");
  if (/<a\s/i.test(text)) yield "a link is in HTML and not in Markdown";
  const links = [...text.matchAll(LINK)];
  const bare = text.replace(LINK, " ");
  const urls = [
    ...links.map(([, , url]) => url),
    ...[...bare.matchAll(BARE_URL)].map(([url]) => url.replace(/[.,;:!?]+$/, "")),
  ];
  for (const url of new Set(urls)) {
    if (!inRange.has(pullOf(url))) yield `a link is outside the range: ${shorten(url)}`;
  }
  for (const [, label, url] of links) {
    const number = pullOf(url);
    if (number !== undefined && /^#\d+$/.test(label) && label !== `#${number}`) {
      yield `the link ${label} opens #${number}`;
    }
  }
  for (const [reference, repository, number] of bare.replace(BARE_URL, " ").matchAll(REFERENCE)) {
    if ((repository ?? REPOSITORY) !== REPOSITORY || !inRange.has(Number(number))) {
      yield `a reference is outside the range: ${shorten(reference)}`;
    }
  }
}

/** Also in a comment, because each reader of the release can see its source. */
function* checkWords(body) {
  for (const id of new Set(body.match(SPEC_ID))) yield `the body has the spec id ${id}`;
  for (const [index, line] of body.split("\n").entries()) {
    if (EM_DASH.test(line)) yield `line ${index + 1} has an em dash`;
    if (namesPrivateRepository(line)) yield `line ${index + 1} names a private repository`;
  }
}

/** Each pull request of the range is in a note or in the list, and not in both. */
function* checkRange(range, linked, omitted) {
  const inRange = new Set(range.map(({ number }) => number));
  const listed = new Set();
  for (const { number, reason } of omitted) {
    if (!inRange.has(number)) yield `#${number} has no note, but it is outside the range`;
    if (listed.has(number)) yield `#${number} is two times in the list of those with no note`;
    if (linked.has(number))
      yield `#${number} has a note, and it is in the list of those with no note`;
    if (!reason?.trim()) yield `#${number} has no note and no reason`;
    listed.add(number);
  }
  for (const { sha, number } of range) {
    if (number === null) yield `the commit ${sha.slice(0, 9)} of the range names no pull request`;
    else if (!linked.has(number) && !listed.has(number)) {
      yield `#${number} has no note, and it is not in the list of those with no note`;
    }
  }
}

/* What a user must act on. */

/** The JSON of a file at a commit, or undefined when the commit does not have the file. */
function readAt(commit, file) {
  if (git("ls-tree", "--name-only", commit, "--", file).trim() === "") return undefined;
  return JSON.parse(git("show", `${commit}:${file}`));
}

/**
 * What a user can meet in a file, each with its name and its value. A change of the value between
 * the two tags needs a note.
 *
 * @type {{ file: string, read: (json: any) => [string, string][] }[]}
 */
const SOURCES = [
  {
    file: LEDGER,
    read: (ledger) =>
      (ledger?.steps ?? [])
        .filter(({ oneWay }) => oneWay)
        .map(({ root, to }) => [`the one-way step ${to} of the state ${root}`, "one-way"]),
  },
  {
    file: PINS,
    read: (pins) =>
      Object.entries(pins ?? {})
        // A feed schema is between the release workflow and the app. No user holds such a file.
        .filter(([name]) => !name.startsWith("update-"))
        .map(([name, { version, sha256 }]) => [`the pin of ${name}`, `${version} ${sha256}`]),
  },
];

/**
 * The commits that gave `name` its value at the end of the range. A commit that puts an earlier
 * value back undoes itself and each commit since that value.
 */
function sourcesOf(name, commits) {
  const sources = [];
  for (const commit of commits) {
    const value = commit.after.get(name);
    if (commit.before.get(name) === value) continue;
    const undone = sources.findIndex(({ before }) => before.get(name) === value);
    if (undone === -1) sources.push(commit);
    else sources.length = undone;
  }
  return sources;
}

function* checkNeedsAction(from, to, range, { notes }) {
  const linked = new Set(notes.filter((note) => note.heading === NEEDS_ACTION).flatMap(pullsOf));
  for (const { file, read } of SOURCES) {
    const at = (commit) => new Map(read(readAt(commit, file)));
    const [before, after] = [at(from), at(to)];
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
      (name) => before.get(name) !== after.get(name),
    );
    if (changed.length === 0) continue;

    const touching = new Set(git("log", "--format=%H", `${from}..${to}`, "--", file).split("\n"));
    const commits = range
      .filter(({ sha }) => touching.has(sha))
      .map((commit) => ({ ...commit, before: at(`${commit.sha}^`), after: at(commit.sha) }));
    for (const name of changed) {
      const sources = sourcesOf(name, commits);
      if (sources.length === 0) {
        yield `${NEEDS_ACTION}: no commit of the range has the change of ${name}`;
      }
      for (const { sha, number } of sources) {
        if (!linked.has(number)) {
          const pull = number === null ? `the commit ${sha.slice(0, 9)}` : `#${number}`;
          yield `${NEEDS_ACTION} has no link to ${pull}, which added, changed or removed ${name}`;
        }
      }
    }
  }
}

/**
 * Each broken rule of the notes `body` for the range between the tags `from` and `to`.
 *
 * @param {{
 *   from: string,
 *   to: string,
 *   body: string,
 *   omitted?: { number: number, title: string, reason: string }[],
 * }} notes
 */
export function checkNotes({ from, to, body, omitted = [] }) {
  const range = readRange(from, to);
  const inRange = new Set(range.map(({ number }) => number).filter((number) => number !== null));
  const text = body.replaceAll("\r\n", "\n");
  const read = readBody(text);
  const linked = new Set(read.notes.flatMap(pullsOf));
  return [
    ...checkHeadings(read),
    ...checkLinks(read, inRange),
    ...checkWords(text),
    ...checkRange(range, linked, omitted),
    ...checkNeedsAction(from, to, range, read),
  ];
}

const USAGE =
  "Usage: node scripts/release-notes/check.mjs --from <tag> --to <tag> --body <file> [--omitted <file>]";

function readArguments() {
  const text = { type: "string" };
  let values;
  try {
    ({ values } = parseArgs({ options: { from: text, to: text, body: text, omitted: text } }));
  } catch (error) {
    throw new InputError(`${error.message}\n${USAGE}`);
  }
  if (!values.from || !values.to || !values.body) throw new InputError(USAGE);
  return values;
}

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    throw new InputError(`The file ${file} cannot be read: ${error.message}`);
  }
}

/** The list of the pull requests with no note. A wrong form is no broken rule, so it ends the check. */
function readOmitted(file) {
  let list;
  try {
    list = JSON.parse(readText(file));
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError(`The file ${file} is no JSON: ${error.message}`);
  }
  const isEntry = (entry) =>
    Number.isInteger(entry?.number) && ["string", "undefined"].includes(typeof entry.reason);
  if (!Array.isArray(list) || !list.every(isEntry)) {
    throw new InputError(`The file ${file} is no list of { number, title, reason }.`);
  }
  return list;
}

if (import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try {
    const { from, to, body, omitted } = readArguments();
    const broken = checkNotes({
      from,
      to,
      body: readText(body),
      omitted: omitted === undefined ? [] : readOmitted(omitted),
    });
    for (const rule of broken) console.error(`FAIL  ${rule}`);
    if (broken.length === 0) console.log(`PASS  the notes meet each rule for ${from} to ${to}`);
    process.exitCode = broken.length === 0 ? 0 : 1;
  } catch (error) {
    console.error(error instanceof InputError ? error.message : error);
    process.exitCode = 2;
  }
}
