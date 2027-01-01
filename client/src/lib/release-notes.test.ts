import { describe, expect, it } from "vitest";
import { readParagraphs, readPullTitles, readReleaseNotes } from "./release-notes";

const url = (pull: number) => `https://github.com/davidpoxon/roubo/pull/${pull}`;
const link = (pull: number) => `[#${pull}](${url(pull)})`;
const pull = (number: number) => ({ label: `#${number}`, url: url(number) });

describe("readReleaseNotes", () => {
  it("gives one band for each heading that has a note, in the order of the page", () => {
    const body = [
      "A text before the first heading.",
      "## Fixed",
      "- First.",
      "* Second.",
      "",
      "## Changed",
      "",
      "### needs action ",
      "- Third.",
      "## New",
      "- Fourth.",
    ].join("\r\n");
    expect(
      readReleaseNotes(body).map(({ kind, notes }) => [kind, notes.map((note) => note.content)]),
    ).toEqual([
      ["Needs action", [["Third."]]],
      ["New", [["Fourth."]]],
      ["Fixed", [["First."], ["Second."]]],
    ]);
  });

  it("gives no note for text outside the four headings, and none for a comment", () => {
    const body = `<!-- digest: abc\n## New\n- Hidden. -->\n- Loose.\n## Fixed\n- Kept.\n## Thanks\n- To you.`;
    expect(readReleaseNotes(body)).toEqual([
      { kind: "Fixed", notes: [{ content: ["Kept."], pulls: [] }] },
    ]);
    expect(readReleaseNotes("")).toEqual([]);
  });

  it("forms no new comment from the text on the two sides of a comment", () => {
    const [{ notes }] = readReleaseNotes("## New\n- One <!<!-- hidden -->-- two.");
    expect(notes).toEqual([{ content: ["One <! -- two."], pulls: [] }]);
  });

  it("joins a note that goes on in the next line, and starts a new one after an empty line", () => {
    const [{ notes }] = readReleaseNotes("## New\n- One note\n  on two lines.\n\nAnother one.");
    expect(notes.map(({ content }) => content)).toEqual([
      ["One note on two lines."],
      ["Another one."],
    ]);
  });

  it.each([
    ["with spaces between them", `Text. ${link(1)} ${link(2)}`, "Text.", [1, 2]],
    ["in brackets", `Text (${link(1)}, ${link(2)})`, "Text", [1, 2]],
    ["that come two times", `Text. ${link(1)} ${link(2)} ${link(1)}`, "Text.", [2, 1]],
  ])("takes the pull requests from the end of a note, %s", (_name, text, content, pulls) => {
    const [{ notes }] = readReleaseNotes(`## New\n- ${text}`);
    expect(notes).toEqual([{ content: [content], pulls: pulls.map(pull) }]);
  });

  it("leaves each other link in its place in the text", () => {
    const guide = { label: "the guide", url: "https://example.com/guide" };
    const text = `Undoes ${link(1)}, see [${guide.label}](${guide.url}). ${link(2)}`;
    const [{ notes }] = readReleaseNotes(`## New\n- ${text}`);
    expect(notes).toEqual([
      { content: ["Undoes ", pull(1), ", see ", guide, "."], pulls: [pull(2)] },
    ]);
  });

  it.each([
    ["a link in brackets", "Read more (in ", ["the guide", "https://example.com/guide"], ")"],
    ["a pull request in brackets with words", "A fix (closes ", ["#1", url(1)], ")"],
    ["a pull request with a text of its own", "Follows ", ["the new list", url(1)], ""],
    [
      "a pull request of another repository",
      "Works around ",
      ["#5", "https://github.com/electron/electron/pull/5"],
      "",
    ],
  ])("keeps %s at the end of a note in the text", (_name, before, [label, address], after) => {
    const [{ notes }] = readReleaseNotes(`## New\n- ${before}[${label}](${address})${after}`);
    const content = [before, { label, url: address }, after].filter((part) => part !== "");
    expect(notes).toEqual([{ content, pulls: [] }]);
  });

  it("names a pull request by the number of its address", () => {
    const [{ notes }] = readReleaseNotes(`## New\n- Text. [#7](${url(8)})`);
    expect(notes[0].pulls).toEqual([pull(8)]);
  });

  it.each([
    "[x](javascript:alert(1))",
    "[x](http://example.com)",
    "![x](https://example.com/x.png)",
  ])("keeps %s as text", (text) => {
    const [{ notes }] = readReleaseNotes(`## New\n- ${text}`);
    expect(notes).toEqual([{ content: [text], pulls: [] }]);
  });
});

describe("readPullTitles", () => {
  const titles = (body: string) => readPullTitles(body).map(({ content }) => content.join(""));

  it("gives each item of a list that has no heading", () => {
    expect(titles("- feat: add the jig picker\n- fix: free the ports\n")).toEqual([
      "feat: add the jig picker",
      "fix: free the ports",
    ]);
  });

  it("reads the notes that GitHub generates: each title, with its pull request as a link", () => {
    const body = [
      "## What's Changed",
      `* feat: sort by @name in the list by @poxon-agent[bot] in ${url(1)}`,
      `* deps: bump ws by @dependabot[bot] in ${url(2)}`,
      "",
      "## New Contributors",
      `* @octocat made their first contribution in ${url(1)}`,
      "",
      "**Full Changelog**: https://github.com/davidpoxon/roubo/compare/v0.5.0...v0.6.0",
    ].join("\r\n");
    expect(readPullTitles(body)).toEqual([
      { content: ["feat: sort by @name in the list"], pulls: [pull(1)] },
      { content: ["deps: bump ws"], pulls: [pull(2)] },
    ]);
  });

  it.each([
    ["an empty body", ""],
    ["a body with only a comment", "<!-- digest: abc\n- Hidden. -->\n"],
    ["a body with one of the four headings", "- Loose.\n## fixed\n## Thanks\n- To you."],
  ])("gives none for %s", (_name, body) => {
    expect(readPullTitles(body)).toEqual([]);
  });
});

describe("readParagraphs", () => {
  it.each([
    [
      "each paragraph, also below another heading",
      "One\nline.\n\n## More\nTwo.",
      ["One line.", "Two."],
    ],
    ["no list item", "- feat: add the jig picker", []],
    ["nothing of a body with one of the four headings", "Loose.\n## New\n- A note.", []],
    ["nothing of the line that GitHub adds", "**Full Changelog**: https://github.com/a", []],
  ])("gives %s", (_name, body, expected) => {
    expect(readParagraphs(body).map(({ content }) => content.join(""))).toEqual(expected);
  });
});
