// Reads the notes of a release: the Markdown text of its GitHub release, which the page
// shows as text and links only. No part of the text becomes HTML.

export interface NoteLink {
  label: string;
  url: string;
}

export interface Note {
  /** The text of the note, with each link that is not in `pulls`. */
  content: (string | NoteLink)[];
  /** The pull requests of Roubo at the end of the note, one time each. */
  pulls: NoteLink[];
}

/** The headings of the notes, in the order in which the page shows them. */
const KINDS = ["Needs action", "New", "Changed", "Fixed"] as const;
export type NoteKind = (typeof KINDS)[number];

export interface NoteBand {
  kind: NoteKind;
  notes: Note[];
}

const COMMENT = /<!--[\s\S]*?-->/g;
const HEADING = /^#{1,6}\s+(.*)$/;
const LIST_ITEM = /^\s*[-*+]\s+(.*)$/;
/** A Markdown link over HTTPS, and not an image. */
const LINK = /(?<!!)\[([^[\]]+)\]\((https:\/\/[^\s()]+)\)/g;
const PULL = String.raw`\[#\d+\]\(https://github\.com/davidpoxon/roubo/pull/\d+\)`;
/** The pull requests of Roubo at the end of a note, with or without brackets around them. */
const PULLS = new RegExp(String.raw`(?:[\s,]*(?:${PULL}|\(${PULL}(?:[\s,]+${PULL})*\)))+\s*$`);

function readNote(text: string): Note {
  const pullsText = PULLS.exec(text)?.[0] ?? "";
  // One time each, at the last place. The label is the number of the address, so that it
  // names what the link opens.
  const pulls = new Map<string, NoteLink>();
  for (const [, , url] of pullsText.matchAll(LINK)) {
    pulls.delete(url);
    pulls.set(url, { label: `#${url.slice(url.lastIndexOf("/") + 1)}`, url });
  }

  const words = text.slice(0, text.length - pullsText.length);
  const content: Note["content"] = [];
  let end = 0;
  for (const match of words.matchAll(LINK)) {
    content.push(words.slice(end, match.index), { label: match[1], url: match[2] });
    end = match.index + match[0].length;
  }
  content.push(words.slice(end));
  return { content: content.filter((part) => part !== ""), pulls: [...pulls.values()] };
}

/** A part of a body: the texts below one heading, or above the first one. */
interface Section {
  /** In lower case. Null above the first heading. */
  heading: string | null;
  texts: { text: string; isItem: boolean }[];
}

function readSections(body: string): Section[] {
  let current: Section = { heading: null, texts: [] };
  const sections = [current];
  /** Whether the next line can go on with the last text. */
  let isOpen = false;
  // A space takes the place of a comment, so that the text on its two sides forms no new one.
  for (const line of body.replace(COMMENT, " ").split(/\r?\n/)) {
    const heading = HEADING.exec(line)?.[1].trim().toLowerCase();
    const item = LIST_ITEM.exec(line)?.[1];
    const text = (item ?? line).trim();
    const last = current.texts.at(-1);
    if (heading !== undefined) {
      current = { heading, texts: [] };
      sections.push(current);
      isOpen = false;
    } else if (!text) {
      isOpen = false;
    } else if (item === undefined && isOpen && last) {
      last.text += ` ${text}`;
    } else {
      current.texts.push({ text, isItem: item !== undefined });
      isOpen = true;
    }
  }
  return sections;
}

const kindOf = ({ heading }: Section) => KINDS.find((kind) => kind.toLowerCase() === heading);

/**
 * The notes of a release body, in one band for each kind that has a note. Text outside the
 * four headings is no note.
 */
export function readReleaseNotes(body: string): NoteBand[] {
  const sections = readSections(body);
  return KINDS.flatMap((kind) => {
    const notes = sections
      .filter((section) => kindOf(section) === kind)
      .flatMap(({ texts }) => texts.map(({ text }) => readNote(text)));
    return notes.length > 0 ? [{ kind, notes }] : [];
  });
}

/** What GitHub puts after each title in the notes that it generates. */
const GENERATED_END = /\sby @\S+ in (https:\/\/github\.com\/davidpoxon\/roubo\/pull\/(\d+))$/;
/** The list of GitHub with the people who are new, which has no title of a pull request. */
const NEW_PEOPLE = "new contributors";
/** The line of GitHub with the address of all changes. */
const FULL_CHANGELOG = /^\*\*Full Changelog\*\*:/;

/** The texts of a body that nobody drafted, which has none of the four headings. */
function undraftedTexts(body: string): Section["texts"] {
  const sections = readSections(body);
  if (sections.some(kindOf)) return [];
  return sections.filter(({ heading }) => heading !== NEW_PEOPLE).flatMap(({ texts }) => texts);
}

/**
 * The titles of the pull requests in a release body that nobody drafted: each item of its
 * lists. A body with one of the four headings has drafted notes, and so no titles.
 */
export function readPullTitles(body: string): Note[] {
  return undraftedTexts(body)
    .filter(({ isItem }) => isItem)
    .map(({ text }) => readNote(text.replace(GENERATED_END, " [#$2]($1)")));
}

/** The paragraphs of a release body that nobody drafted, such as a text that a person wrote. */
export function readParagraphs(body: string): Note[] {
  return undraftedTexts(body)
    .filter(({ text, isItem }) => !isItem && !FULL_CHANGELOG.test(text))
    .map(({ text }) => readNote(text));
}
