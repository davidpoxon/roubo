import fs from "node:fs";
import path from "node:path";
import { isRecord } from "./update-store.js";

export const NOTES_FOLDER = "update-notes";

/**
 * The notes of `version` in `text`. Null for a text that does not match `NotesFileSchema`
 * of `shared/update-contracts.ts`, which the build of the desktop app cannot import, and
 * for the notes of another version.
 */
export function readNotes(text: string, version: string): RouboUpdateNotes | null {
  let notes: unknown;
  try {
    notes = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(notes) || notes.version !== version) return null;
  const { reviewed, body } = notes;
  return typeof reviewed === "boolean" && typeof body === "string"
    ? { version, reviewed, body }
    : null;
}

export interface UpdateNotesOptions {
  /** The data folder of the desktop app. */
  folder: () => string;
  /** The text of the notes file of the feed, or null when the feed host gives none. */
  fetchText: (version: string) => Promise<string | null>;
}

/**
 * The notes of each version, from the feed. Each one is fetched one time and kept in a file
 * of its own, so it also shows with no network.
 */
export class UpdateNotes {
  readonly #options: UpdateNotesOptions;
  /** The notes that this run has, or gets now. */
  readonly #known = new Map<string, Promise<RouboUpdateNotes | null>>();

  constructor(options: UpdateNotesOptions) {
    this.#options = options;
  }

  /** Null when Roubo has not kept the notes and cannot get them now. The next call tries again. */
  get(version: string): Promise<RouboUpdateNotes | null> {
    let notes = this.#known.get(version);
    if (!notes) {
      notes = this.#read(version).then((found) => {
        if (!found) this.#known.delete(version);
        return found;
      });
      this.#known.set(version, notes);
    }
    return notes;
  }

  async #read(version: string): Promise<RouboUpdateNotes | null> {
    // A page sends the version, and an encoded one cannot name a file of another folder.
    const file = path.join(
      this.#options.folder(),
      NOTES_FOLDER,
      `${encodeURIComponent(version)}.json`,
    );
    const kept = readKept(file, version);
    if (kept) return kept;
    const text = await this.#options.fetchText(version);
    const notes = text === null ? null : readNotes(text, version);
    if (text !== null && notes) keep(file, text);
    return notes;
  }
}

/** A file that a crash cut short is not valid, so Roubo gets the notes again. */
function readKept(file: string, version: string): RouboUpdateNotes | null {
  try {
    return readNotes(fs.readFileSync(file, "utf-8"), version);
  } catch {
    return null;
  }
}

/** Keep the answer as it came, because a later build can read a field that this one does not know. */
function keep(file: string, text: string): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, "utf-8");
  } catch {
    // This run still has the notes, and the next one fetches them again.
  }
}
