// Drafts the notes of a release with a model, from the file that `collect.mjs` writes:
//
//   node scripts/release-notes/draft.mjs --input <file> --out <folder>
//   node scripts/release-notes/draft.mjs --input <file> --request <file>
//
// The first form signs in to the Claude API with workload identity federation, so it needs each
// variable of SIGN_IN. The folder gets `notes.md`, the body of the release, and `omitted.json`, the
// list of the pull requests with no note for `check.mjs --omitted`. When no pull request needs a
// note, `notes.md` is empty. With GITHUB_STEP_SUMMARY, that file gets the list too.
//
// The second form writes the request and sends nothing, so it needs no sign-in.
//
// `instructions.md` is the system prompt, and it names the model. The text of the pull requests is
// in the user message only, as a JSON document.
//
// Exit code 0: the draft is there. 1: there is no draft, and a line says why. 2: an argument is
// wrong. Run `npm ci` before the script, in a checkout with the whole history.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import Anthropic from "@anthropic-ai/sdk";

import { checkNotes } from "./check.mjs";
import { git, InputError, readRange, reasonToOmit, REPOSITORY } from "./rules.mjs";

const INSTRUCTIONS = path.join(import.meta.dirname, "instructions.md");
const MODEL_ID = /claude-[a-z]+-\d+(?:-\d+)*/g;
/** PU-NFR-010. */
const MOST_INPUT_TOKENS = 150_000;
const MOST_OUTPUT_TOKENS = 64_000;
const NEEDS_ACTION = "Needs action";
const HEADINGS = ["New", "Changed", "Fixed", NEEDS_ACTION];

/** The variables that the SDK reads. It signs in with them only when no stored credential is set. */
const SIGN_IN = [
  "ANTHROPIC_FEDERATION_RULE_ID",
  "ANTHROPIC_ORGANIZATION_ID",
  "ANTHROPIC_SERVICE_ACCOUNT_ID",
  "ANTHROPIC_WORKSPACE_ID",
  "ANTHROPIC_IDENTITY_TOKEN_FILE",
];

/** A change that is gone to this share is probably one that a later pull request undid. */
const LEAST_REMOVED_SHARE = 0.5;

const record = (properties) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const list = (items) => ({ type: "array", items });

const ANSWER_SCHEMA = record({
  notes: list(
    record({
      id: { type: "integer" },
      heading: { type: "string", enum: HEADINGS },
      text: { type: "string" },
    }),
  ),
  pulls: list(
    record({
      number: { type: "integer" },
      notes: list({ type: "integer" }),
      reason: { type: "string" },
    }),
  ),
});

/* The request. */

function readInstructions() {
  const text = fs.readFileSync(INSTRUCTIONS, "utf8");
  const models = text.match(MODEL_ID) ?? [];
  if (models.length !== 1) {
    throw new Error(`instructions.md must name one model, and it names ${models.length}.`);
  }
  return { text, model: models[0] };
}

/**
 * The request for the notes of `pulls`. It reads no git and sends nothing.
 *
 * @param {{
 *   pulls: { number: number, title: string, text: string, issues?: object[] }[],
 *   needsAction?: string[],
 * }} input
 */
export function buildRequest({ pulls, needsAction = [] }) {
  const { text, model } = readInstructions();
  return {
    model,
    max_tokens: MOST_OUTPUT_TOKENS,
    system: text,
    output_config: {
      effort: "high",
      format: { type: "json_schema", schema: ANSWER_SCHEMA },
    },
    messages: [
      {
        role: "user",
        content: [
          {
            type: "document",
            title: "The pull requests of the release",
            source: {
              type: "text",
              media_type: "text/plain",
              data: JSON.stringify({ needsAction, pulls }),
            },
          },
          { type: "text", text: "Draft the notes of this release." },
        ],
      },
    ],
  };
}

/** The share of the shipped lines of a commit that are in files which the release no longer has. */
function removedShareOf(sha, files) {
  let all = 0;
  let removed = 0;
  const changes = git("diff-tree", "--no-renames", "--numstat", "-r", "-z", `${sha}^`, sha);
  for (const change of changes.split("\0").filter(Boolean)) {
    const [added, deleted, file] = change.split("\t");
    if (reasonToOmit([file]) !== null) continue;
    // A binary file has no count of lines.
    const lines = (Number(added) || 0) + (Number(deleted) || 0);
    all += lines;
    if (!files.has(file)) removed += lines;
  }
  return all === 0 ? 0 : removed / all;
}

/** The input of `buildRequest`: what `collect.mjs` found, with the two hints that git gives. */
function addHints({ from, to, pulls }) {
  const files = new Set(git("ls-tree", "-r", "--name-only", "-z", to).split("\0"));
  const commits = new Map(readRange(from, to).map(({ number, sha }) => [number, sha]));
  return {
    // The check of the notes asks for these, so the model gets the words of the check.
    needsAction: checkNotes({ from, to, body: "" }).filter((rule) => rule.startsWith(NEEDS_ACTION)),
    pulls: pulls.map((pull) => {
      const share = removedShareOf(commits.get(pull.number), files);
      if (share < LEAST_REMOVED_SHARE) return pull;
      return { ...pull, removedShare: `${Math.round(share * 100)}%` };
    }),
  };
}

/* The answer. */

async function send(request) {
  const missing = SIGN_IN.filter((name) => !process.env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(`The sign-in to the Claude API needs ${missing.join(", ")}.`);
  }
  // One client, because the identity token is good for one sign-in only.
  const client = new Anthropic();
  const { model, system, output_config, messages } = request;
  const count = await client.messages.countTokens({ model, system, output_config, messages });
  console.log(`Input tokens: ${count.input_tokens} (at most ${MOST_INPUT_TOKENS})`);
  if (count.input_tokens > MOST_INPUT_TOKENS) {
    throw new Error("The pull requests of this range are more than one draft can read.");
  }
  const message = await client.messages.stream(request).finalMessage();
  console.log(`Output tokens: ${message.usage.output_tokens}`);
  // In each other case the text can be cut short.
  if (message.stop_reason !== "end_turn") {
    throw new Error(`The model stopped with ${message.stop_reason}, so there is no draft.`);
  }
  return JSON.parse(message.content.findLast(({ type }) => type === "text").text);
}

const linkOf = (number) => `[#${number}](https://github.com/${REPOSITORY}/pull/${number})`;

/**
 * The body of the release, and the pull requests with no note. A pull request that the answer
 * leaves out is in neither, so that `check.mjs` fails the draft and names it.
 */
function readAnswer(answer, input) {
  const titles = new Map(input.pulls.map(({ number, title }) => [number, title]));
  const notes = new Map(answer.notes.map((note) => [note.id, { ...note, pulls: new Set() }]));
  if (notes.size !== answer.notes.length) throw new Error("Two notes of the answer have one id.");
  const omitted = [];
  for (const { number, notes: ids, reason } of answer.pulls) {
    for (const id of ids) {
      if (!notes.has(id)) throw new Error(`#${number} is in the note ${id}, which does not exist.`);
      notes.get(id).pulls.add(number);
    }
    if (ids.length === 0) omitted.push({ number, title: titles.get(number) ?? "", reason });
  }
  const sections = HEADINGS.flatMap((heading) => {
    const lines = [...notes.values()]
      .filter((note) => note.heading === heading)
      .map(({ text, pulls }) => {
        const links = [...pulls].sort((a, b) => a - b).map(linkOf);
        return `- ${text.replace(/\s+/g, " ").trim()} (${links.join(", ")})`;
      });
    return lines.length > 0 ? [`## ${heading}\n\n${lines.join("\n")}`] : [];
  });
  return {
    body: sections.length > 0 ? `${sections.join("\n\n")}\n` : "",
    // The choices of the model come first, because the reviewer must look at these.
    omitted: [...omitted, ...input.omitted],
  };
}

/* The command. */

/** The list for the page of the run. A title is the text of a person, so it forms no HTML. */
function summarize({ body, omitted }) {
  const lines = omitted.map(({ number, title, reason }) => {
    const text = `${title}: ${reason}`.replace(/\s+/g, " ").replace(/[<>&]/g, (sign) => {
      return { "<": "&lt;", ">": "&gt;", "&": "&amp;" }[sign];
    });
    return `- ${linkOf(number)} ${text}`;
  });
  const result = body ? "" : "\n\nNo pull request needs a note, so the release keeps its text.";
  return `## Pull requests with no note: ${omitted.length}${result}\n\n${lines.join("\n")}\n`;
}

const USAGE =
  "Usage: node scripts/release-notes/draft.mjs --input <file> (--out <folder> | --request <file>)";

function readArguments() {
  const text = { type: "string" };
  let values;
  try {
    ({ values } = parseArgs({ options: { input: text, out: text, request: text } }));
  } catch (error) {
    throw new InputError(`${error.message}\n${USAGE}`);
  }
  if (!values.input || Boolean(values.out) === Boolean(values.request)) throw new InputError(USAGE);
  let input;
  try {
    input = JSON.parse(fs.readFileSync(values.input, "utf8"));
  } catch (error) {
    throw new InputError(`The file ${values.input} cannot be read: ${error.message}`);
  }
  return { ...values, input };
}

async function main() {
  const { input, out, request: requestFile } = readArguments();
  if (requestFile) {
    const request = buildRequest(addHints(input));
    fs.writeFileSync(requestFile, `${JSON.stringify(request, null, 2)}\n`);
    console.log(`${requestFile} has the request. Nothing was sent.`);
    return;
  }
  const answer =
    input.pulls.length > 0 ? await send(buildRequest(addHints(input))) : { notes: [], pulls: [] };
  const draft = readAnswer(answer, input);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, "notes.md"), draft.body);
  fs.writeFileSync(path.join(out, "omitted.json"), `${JSON.stringify(draft.omitted, null, 2)}\n`);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) fs.appendFileSync(summary, summarize(draft));
  console.log(`Notes: ${answer.notes.length}. With no note: ${draft.omitted.length}.`);
}

if (import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof InputError ? error.message : error);
    process.exitCode = error instanceof InputError ? 2 : 1;
  }
}
