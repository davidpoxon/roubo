// Collects what a model reads to draft the notes of a release, with no model:
//
//   node scripts/release-notes/collect.mjs --from <tag> --to <tag> --out <file>
//
// The rule step first takes out each pull request that changes only tests, docs or CI. The input
// step then reads each other one from GitHub through `gh`, and drops each sentence that names a
// private repository. The file gets:
//
//   {
//     "from": "v1.2.3", "to": "v1.3.0",
//     "pulls": [{ "number", "title", "text", "issues": [{ "number", "title", "text" }] }],
//     "omitted": [{ "number", "title", "reason" }]
//   }
//
// The draft step adds each other pull request with no note to `omitted`, and gives that list to
// `check.mjs --omitted`.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import {
  dropPrivateSentences,
  filesOf,
  InputError,
  readRange,
  reasonToOmit,
  REPOSITORY,
} from "./rules.mjs";

/** About 150 tokens for each text, so that a range of 500 pull requests fits the draft step. */
const TEXT_LIMIT = 600;
const PULLS_PER_REQUEST = 25;
const FIELDS =
  "number title body closingIssuesReferences(first:10){nodes{number title body repository{nameWithOwner}}}";

const COMMENT = /<!--[\s\S]*?-->/g;
/** The parts of a pull request that say what a user gets. */
const SECTION = /^## (?:Summary|Why)[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/gm;
const TRAILER = /^(?:Signed-off-by|Co-authored-by):.*$|^-{3,}$/gim;

/** A space takes the place of a comment, so that the text on its two sides forms no new one. */
const dropComments = (text) => (text ?? "").replace(/\r\n/g, "\n").replace(COMMENT, " ");

function cut(text) {
  const flat = dropPrivateSentences(text).replace(/\s+/g, " ").trim();
  if (flat.length <= TEXT_LIMIT) return flat;
  return `${flat.slice(0, TEXT_LIMIT).replace(/\s+\S*$/, "")} ...`;
}

/** The Summary and the Why of a body, or the whole body when it has neither. */
function leadOf(body) {
  const text = dropComments(body);
  const sections = [...text.matchAll(SECTION)].map(([, section]) => section);
  return cut(sections.length > 0 ? sections.join("\n\n") : text);
}

const titleOf = (title) => dropPrivateSentences(title) || "(the title names a private repository)";

/** @returns {Map<number, any>} */
function fetchPulls(numbers) {
  const [owner, name] = REPOSITORY.split("/");
  const pulls = new Map();
  for (let start = 0; start < numbers.length; start += PULLS_PER_REQUEST) {
    const parts = numbers
      .slice(start, start + PULLS_PER_REQUEST)
      .map((number) => `p${number}:pullRequest(number:${number}){${FIELDS}}`);
    const query = `query{repository(owner:"${owner}",name:"${name}"){${parts.join(" ")}}}`;
    const answer = execFileSync("gh", ["api", "graphql", "-f", `query=${query}`], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "inherit"],
    });
    for (const pull of Object.values(JSON.parse(answer).data.repository)) {
      pulls.set(pull.number, pull);
    }
  }
  return pulls;
}

/** What the draft step reads for the range between the tags `from` and `to`. */
export function collect(from, to) {
  const omitted = [];
  const candidates = [];
  for (const commit of readRange(from, to)) {
    const { sha, number, subject } = commit;
    // `check.mjs` fails the range for such a commit, and names it.
    if (number === null) continue;
    const reason = reasonToOmit(filesOf(sha));
    if (reason === null) candidates.push(commit);
    else omitted.push({ number, title: titleOf(subject.replace(/\s*\(#\d+\)$/, "")), reason });
  }
  const fetched = fetchPulls(candidates.map(({ number }) => number));
  const pulls = candidates.map(({ number, message }) => {
    const { title, body, closingIssuesReferences } = fetched.get(number);
    return {
      number,
      title: titleOf(title),
      text: leadOf(body) || cut(message.replace(TRAILER, "")),
      issues: closingIssuesReferences.nodes
        .filter((issue) => issue?.repository.nameWithOwner === REPOSITORY)
        .map((issue) => ({
          number: issue.number,
          title: titleOf(issue.title),
          text: cut(dropComments(issue.body)),
        })),
    };
  });
  return { from, to, pulls, omitted };
}

const USAGE = "Usage: node scripts/release-notes/collect.mjs --from <tag> --to <tag> --out <file>";

function readArguments() {
  const text = { type: "string" };
  let values;
  try {
    ({ values } = parseArgs({ options: { from: text, to: text, out: text } }));
  } catch (error) {
    throw new InputError(`${error.message}\n${USAGE}`);
  }
  if (!values.from || !values.to || !values.out) throw new InputError(USAGE);
  return values;
}

if (import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try {
    const { from, to, out } = readArguments();
    const input = collect(from, to);
    fs.writeFileSync(out, `${JSON.stringify(input, null, 2)}\n`);
    console.log(`Taken out by the rule step: ${input.omitted.length}`);
    for (const { number, title, reason } of input.omitted) {
      console.log(`  #${number} ${title}: ${reason}`);
    }
    console.log(`Left for the model: ${input.pulls.length}`);
  } catch (error) {
    console.error(error instanceof InputError ? error.message : error);
    process.exitCode = 2;
  }
}
