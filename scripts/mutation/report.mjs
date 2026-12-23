// Writes the report of a mutation sample as the text of an issue (#1937). The
// mutation-sample workflow runs it after `npm run test:mutation`.

import { readFileSync } from "node:fs";

const GUIDE = "https://github.com/davidpoxon/roubo/blob/main/docs/testing.md";
// GitHub refuses the text of an issue above 65,536 characters.
const LISTED_BREAKS = 15;
const LISTED_CODE = 100;
const MISSED = new Set(["Survived", "NoCoverage"]);
const CAUGHT = new Set(["Killed", "Timeout"]);

const { files } = JSON.parse(readFileSync(".stryker/report.json", "utf8"));

const modules = Object.entries(files)
  .map(([file, { mutants, source }]) => {
    const lines = source.split("\n");
    // Most strings of a component are class names, and no test checks a class
    // (docs/testing.md).
    const counted = mutants.filter(
      ({ mutatorName }) => !(file.endsWith(".tsx") && mutatorName === "StringLiteral"),
    );
    const caught = counted.filter(({ status }) => CAUGHT.has(status)).length;
    const missed = counted
      .filter(({ status }) => MISSED.has(status))
      .map(({ location, replacement, status }) => ({
        line: location.start.line,
        was: textAt(lines, location),
        now: replacement ?? "",
        covered: status === "Survived",
      }))
      .sort((a, b) => a.line - b.line);
    const all = caught + missed.length;
    return { file, caught, missed, share: all === 0 ? 1 : caught / all };
  })
  .sort((a, b) => a.share - b.share);

/** The code that Stryker replaced. A location counts its lines and columns from 1. */
function textAt(lines, { start, end }) {
  const text = lines.slice(start.line - 1, end.line);
  text[text.length - 1] = text.at(-1).slice(0, end.column - 1);
  text[0] = text[0].slice(start.column - 1);
  return text.join(" ");
}

// The text goes on one line between backticks, so it can hold neither.
function code(text) {
  const line = text.replace(/\s+/g, " ").replaceAll("`", "'").trim();
  return `\`${line.length > LISTED_CODE ? `${line.slice(0, LISTED_CODE)}...` : line}\``;
}

const parts = [
  "Stryker broke each module of this sample in small ways, one break at a time. A break is caught when a test fails for it, and missed when every test passes.",
  "",
  "| Module | Caught | Missed | Share caught |",
  "| --- | --- | --- | --- |",
  ...modules.map(
    ({ file, caught, missed, share }) =>
      `| \`${file}\` | ${caught} | ${missed.length} | ${Math.round(share * 100)}% |`,
  ),
  "",
  `For each missed break, decide one of these ([the guide](${GUIDE}#a-sample-of-mutations-each-quarter)): write the missing test, delete code that nobody needs, or leave a break that changes nothing for a user.`,
];
for (const { file, missed } of modules.filter((each) => each.missed.length > 0)) {
  const more = missed.length - LISTED_BREAKS;
  parts.push(
    "",
    `<details><summary>${file}: ${missed.length} missed</summary>`,
    "",
    ...missed
      .slice(0, LISTED_BREAKS)
      .map(
        ({ line, was, now, covered }) =>
          `- Line ${line}${covered ? "" : ", which no test runs"}: ${code(was)} became ${code(now)}`,
      ),
    ...(more > 0 ? ["", `And ${more} more, in the report of the run.`] : []),
    "",
    "</details>",
  );
}
console.log(parts.join("\n"));
