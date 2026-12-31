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

/**
 * The notes of a release body, in one band for each kind that has a note. Text outside the
 * four headings is no note.
 */
export function readReleaseNotes(body: string): NoteBand[] {
  const texts = new Map<NoteKind, string[]>(KINDS.map((kind) => [kind, []]));
  let current: string[] | undefined;
  /** Whether the next line can go on with the last note. */
  let isOpen = false;
  // A space takes the place of a comment, so that the text on its two sides forms no new one.
  for (const line of body.replace(COMMENT, " ").split(/\r?\n/)) {
    const heading = HEADING.exec(line)?.[1].trim().toLowerCase();
    const item = LIST_ITEM.exec(line)?.[1];
    const text = (item ?? line).trim();
    if (heading !== undefined) {
      const kind = KINDS.find((name) => name.toLowerCase() === heading);
      current = kind && texts.get(kind);
      isOpen = false;
    } else if (!text || !current) {
      isOpen = false;
    } else if (item === undefined && isOpen) {
      current.push(`${current.pop()} ${text}`);
    } else {
      current.push(text);
      isOpen = true;
    }
  }
  return KINDS.flatMap((kind) => {
    const notes = (texts.get(kind) ?? []).map(readNote);
    return notes.length > 0 ? [{ kind, notes }] : [];
  });
}
