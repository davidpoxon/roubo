import fs from "node:fs";
import path from "node:path";

export const UPDATE_RECORD_FILENAME = "updates.json";
export const BUILD_FILENAME = "roubo-build.json";

/**
 * The fields of `UpdateRecord` of `shared/update-contracts.ts` that the updater uses. The
 * build of the desktop app cannot import that module. The other fields stay as they are.
 */
export interface UpdateRecord {
  recordFormat: 1;
  channel: RouboUpdatesState["channel"];
  /** The time of the last check that got the feed. Null before the first one. */
  lastCheck: string | null;
  [field: string]: unknown;
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A date and a time in ISO 8601 and in UTC, as each file of the updater has them. */
export function isDateTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(value)) return false;
  const time = new Date(value);
  // `Date` reads 30 February as a day in March.
  return !Number.isNaN(time.getTime()) && time.toISOString().startsWith(value.slice(0, 19));
}

/**
 * What went wrong with a file, for a log line: the code only, because the message of the
 * error holds the path of the file, and so the name of the user.
 */
const codeOf = (error: unknown): string =>
  (error as NodeJS.ErrnoException | null)?.code ?? (error as Error | null)?.name ?? "unknown";

/**
 * The build that runs, from the file `roubo-build.json` in `folder`, which a release is to
 * put there before it packages the app. A build with no such file, or with one that cannot
 * be read, has only its version, so the updater offers it nothing.
 */
export function readRunningBuild(folder: string, version: string): RouboUpdatesKnownBuild {
  try {
    const file = path.join(folder, BUILD_FILENAME);
    const build: unknown = JSON.parse(fs.readFileSync(file, "utf-8"));
    if (
      isRecord(build) &&
      build.recordFormat === 1 &&
      typeof build.version === "string" &&
      build.version !== "" &&
      (build.kind === "draft" || build.kind === "stable") &&
      isDateTime(build.buildDate)
    ) {
      return { version: build.version, kind: build.kind, buildDate: build.buildDate };
    }
    console.error(`[roubo] ${BUILD_FILENAME} is not valid, so Roubo offers no update`);
  } catch (err) {
    if (codeOf(err) !== "ENOENT") {
      console.error(
        `[roubo] ${BUILD_FILENAME} not read, so Roubo offers no update (${codeOf(err)})`,
      );
    }
  }
  return { version };
}

/**
 * What the updater keeps between two starts, in one file of the `userData` folder. The file
 * is read one time, on the first use. A build before or after this one can have written it,
 * so a field that this build does not know stays in the file.
 */
export class UpdateStore {
  /** The `userData` folder. */
  readonly folder: () => string;
  #record: UpdateRecord | null = null;

  /** `folder` is a function, because the app can still move `userData` as it starts. */
  constructor(folder: () => string) {
    this.folder = folder;
  }

  get(): UpdateRecord {
    this.#record ??= this.#read();
    return this.#record;
  }

  /** Keep the change. When the file cannot be written, this run still has the change. */
  update(change: Partial<UpdateRecord>): void {
    this.#record = { ...this.get(), ...change };
    try {
      const file = this.#file();
      const temporary = `${file}.tmp`;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      // A loss of power must not leave an empty file. Node flushes no text in UTF-8, so this is a buffer.
      const data = Buffer.from(JSON.stringify(this.#record, null, 2));
      fs.writeFileSync(temporary, data, { flush: true });
      fs.renameSync(temporary, file);
    } catch (err) {
      console.error(`[roubo] update record not written (${codeOf(err)})`);
    }
  }

  #file(): string {
    return path.join(this.folder(), UPDATE_RECORD_FILENAME);
  }

  #read(): UpdateRecord {
    let kept: unknown = {};
    try {
      kept = JSON.parse(fs.readFileSync(this.#file(), "utf-8"));
    } catch (err) {
      if (codeOf(err) !== "ENOENT") {
        console.warn(`[roubo] update record not read, starting with a new one (${codeOf(err)})`);
      }
    }
    const fields = isRecord(kept) ? kept : {};
    return {
      ...fields,
      recordFormat: 1,
      channel: fields.channel === "edge" ? "edge" : "stable",
      lastCheck: isDateTime(fields.lastCheck) ? fields.lastCheck : null,
    };
  }
}
