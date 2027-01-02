import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import * as YAML from "yaml";
import { z } from "zod";
import { COVERED_FILES, type StateRoot } from "./state-model/covered-files.js";
import { STEPS, type StateFiles, type Step } from "./state-steps/registry.js";

// The updater of the desktop app says what a return loses, and it gets the steps from here.
export { HEAD_FORMAT } from "./state-steps/registry.js";
export { returnStatement } from "./state-steps/return-statement.js";

// Runs the numbered steps on the state files on disk. Call it only while no service
// reads the state: the server applies each write of a state file as a hand edit.

export const STATE_FORMAT_FILENAME = "state-format.json";
/** Holds the state files as they were before the open transition. */
export const STATE_COPY_FOLDER = "state-copy";

/** The build that wrote the state. A build with no build record has only its version. */
const StateBuildSchema = z
  .object({ version: z.string(), buildDate: z.string().optional() })
  .loose();
export type StateBuild = z.infer<typeof StateBuildSchema>;

const TransitionSchema = z
  .object({
    kind: z.enum(["up", "down"]),
    from: z.number().int().nonnegative(),
    to: z.number().int().nonnegative(),
    /** Each state file before or after the steps. A digest is null where the file does not exist. */
    copy: z.array(
      z
        .object({
          path: z.string(),
          mode: z.number().int(),
          sha256Before: z.string().nullable(),
          sha256After: z.string().nullable(),
        })
        .loose(),
    ),
  })
  .loose();
type Transition = z.infer<typeof TransitionSchema>;

/**
 * `state-format.json` of a root. A later build only adds fields. An absent file means
 * format 0.
 *
 * An open transition whose `from` is the present format did not end, because the format
 * number is written last. One whose `to` is the present format waits for a good start.
 */
export const StateFormatRecordSchema = z
  .object({
    recordFormat: z.literal(1),
    format: z.number().int().nonnegative(),
    writtenBy: StateBuildSchema,
    transition: TransitionSchema.optional(),
  })
  .loose();
export type StateFormatRecord = z.infer<typeof StateFormatRecordSchema>;

/** The folder of each root. A server that runs alone has no `userData`. */
export interface StateRoots {
  roubo: string;
  userData?: string;
}

/** Gets one line for each step that ran. `UpdateEventLog.write` of the desktop app has this form. */
export type StateLog = (event: "step", details: Record<string, string>) => void;

export interface StateFailure {
  status: "failed";
  /** The step that failed, or the last one due when the failure is not of one step. */
  step: number;
  /** What the step changes. Absent when the failure is not of one step. */
  title?: string;
  /** For the user. It names no folder above the root and no content of a file. */
  reason: string;
}

export type OpenStateResult =
  { status: "ready" } | { status: "newer"; found: number; writtenBy: StateBuild } | StateFailure;

export type RunDownsResult = { status: "ready" } | StateFailure;

/** A state file that a step can parse. This leaves out what else is in a folder, such as `.DS_Store`. */
const STATE_FILE = /\.(json|yaml)$/;

const sha256 = (data: Buffer): string => createHash("sha256").update(data).digest("hex");

const isWithin = (paths: readonly string[], file: string): boolean =>
  paths.some((each) => file === each || file.startsWith(`${each}/`));

function parse(file: string, data: Buffer): unknown {
  const text = data.toString("utf-8");
  try {
    return file.endsWith(".yaml") ? YAML.parse(text) : JSON.parse(text);
  } catch {
    // The message of the parser quotes the file, which can hold a secret.
    throw new Error(`${file} does not parse`);
  }
}

function serialize(file: string, content: unknown): Buffer {
  return Buffer.from(
    file.endsWith(".yaml") ? YAML.stringify(content) : JSON.stringify(content, null, 2),
  );
}

/**
 * The data is on the disk when this ends. Without the flush, a loss of power can keep a later
 * rename and lose the data: the format number is then new, and a state file is empty.
 */
function writeFile(target: string, data: Buffer, mode: number): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, data, { mode, flush: true });
  // The umask can take bits away at the create.
  fs.chmodSync(target, mode);
}

/** Only the user reads a file that a step adds. Its data can come from `auth.json`. */
const NEW_FILE_MODE = 0o600;

/** Marks an edit that a return of the safety copy replaced. No service reads such a file. */
const EDITED_SUFFIX = ".edited";

function freeEditedName(target: string): string {
  let name = `${target}${EDITED_SUFFIX}`;
  for (let number = 2; fs.existsSync(name); number += 1) {
    name = `${target}${EDITED_SUFFIX}-${number}`;
  }
  return name;
}

const temporaryOf = (target: string): string => `${target}.tmp`;

function replaceFile(target: string, data: Buffer, mode: number): void {
  const temporary = temporaryOf(target);
  try {
    writeFile(temporary, data, mode);
    fs.renameSync(temporary, target);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

/** The record of a transition that ended. Format 0 is state with no record. */
const withoutTransition = (record: StateFormatRecord): StateFormatRecord | undefined =>
  record.format === 0 ? undefined : { ...record, transition: undefined };

/** One root on disk, with its format record and its safety copy. */
class StateFolder {
  readonly root: StateRoot;
  readonly #folder: string;
  record: StateFormatRecord | undefined;

  constructor(root: StateRoot, folder: string) {
    this.root = root;
    this.#folder = folder;
    const data = this.read(STATE_FORMAT_FILENAME);
    if (data === null) return;
    const record = StateFormatRecordSchema.safeParse(parse(STATE_FORMAT_FILENAME, data));
    if (!record.success) throw new Error(`${STATE_FORMAT_FILENAME} is not valid`);
    this.record = record.data;
  }

  get format(): number {
    return this.record?.format ?? 0;
  }

  /** True for a transition that did not end: its steps, or the way back. */
  get isInterrupted(): boolean {
    return this.format === this.record?.transition?.from;
  }

  /** The format of the files in the copy, when the copy must or can go back. */
  formatOfReturn(head: number): number | null {
    const transition = this.record?.transition;
    if (!transition) return null;
    if (this.isInterrupted) return transition.from;
    const canReturn =
      transition.kind === "down" &&
      this.format < head &&
      transition.from <= head &&
      this.#isUnchangedSince(transition);
    return canReturn ? transition.from : null;
  }

  pathOf(file: string): string {
    return path.join(this.#folder, ...file.split("/"));
  }

  copyOf(file: string): string {
    return path.join(this.#folder, STATE_COPY_FOLDER, ...file.split("/"));
  }

  read(file: string): Buffer | null {
    try {
      return fs.readFileSync(this.pathOf(file));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  /** Each state file at or below the covered paths and these ones. */
  list(paths: readonly string[] = []): string[] {
    const found = new Set<string>();
    const visit = (file: string): void => {
      const stat = fs.statSync(this.pathOf(file), { throwIfNoEntry: false });
      if (stat?.isDirectory()) {
        for (const name of fs.readdirSync(this.pathOf(file))) visit(`${file}/${name}`);
      } else if (stat?.isFile() && STATE_FILE.test(file)) {
        found.add(file);
      }
    };
    for (const covered of COVERED_FILES) if (covered.root === this.root) visit(covered.path);
    paths.forEach(visit);
    return [...found];
  }

  save(record: StateFormatRecord | undefined): void {
    const target = this.pathOf(STATE_FORMAT_FILENAME);
    if (record) replaceFile(target, Buffer.from(JSON.stringify(record, null, 2)), 0o644);
    else fs.rmSync(target, { force: true });
    this.record = record;
  }

  removeCopy(): void {
    fs.rmSync(path.join(this.#folder, STATE_COPY_FOLDER), { recursive: true, force: true });
  }

  /** The record goes first, so an open transition always has its copy. */
  closeTransition(): void {
    if (this.record?.transition) this.save(withoutTransition(this.record));
    this.removeCopy();
  }

  /**
   * Put each file that the steps changed back as it was before the open transition. The
   * record first gets the format of the copy, so that the next start goes on with a return
   * that did not end. An edit since the steps stays: in its file when no step changed that
   * file, and else beside it.
   */
  putBack(): void {
    const { record } = this;
    if (!record?.transition) return;
    const { from, copy } = record.transition;
    if (record.format !== from) this.save({ ...record, format: from });
    for (const { path: file, mode, sha256Before, sha256After } of copy) {
      const present = this.#digest(file);
      if (sha256Before === sha256After || present === sha256Before) continue;
      const data = sha256Before === null ? null : fs.readFileSync(this.copyOf(file));
      if (data && sha256(data) !== sha256Before) {
        throw new Error(`The safety copy of ${file} is damaged`);
      }
      const target = this.pathOf(file);
      if (present !== null && present !== sha256After)
        fs.renameSync(target, freeEditedName(target));
      if (data) replaceFile(target, data, mode);
      else fs.rmSync(target, { force: true });
    }
    this.closeTransition();
  }

  #digest(file: string): string | null {
    const data = this.read(file);
    return data && sha256(data);
  }

  #isUnchangedSince({ copy }: Transition): boolean {
    const known = new Set(copy.map((entry) => entry.path));
    return (
      this.list().every((file) => known.has(file)) &&
      copy.every(({ path: file, sha256After }) => this.#digest(file) === sha256After) &&
      copy.every(
        ({ path: file, sha256Before, sha256After }) =>
          sha256Before === sha256After ||
          sha256Before === null ||
          (fs.existsSync(this.copyOf(file)) &&
            sha256(fs.readFileSync(this.copyOf(file))) === sha256Before),
      )
    );
  }
}

function foldersOf({ roubo, userData }: StateRoots): StateFolder[] {
  const folders = [new StateFolder("roubo", roubo)];
  if (userData !== undefined) folders.push(new StateFolder("userData", userData));
  return folders;
}

interface FileOnDisk {
  data: Buffer;
  mode: number;
}

/** One transition of one root: the copy, then the steps in memory, then the files, then the number. */
class RootRun {
  readonly folder: StateFolder;
  readonly steps: readonly Step[];
  readonly #touched: readonly string[];
  readonly #files = new Map<string, FileOnDisk>();
  readonly #parsed: StateFiles;
  #contents: StateFiles;
  /** The files that the steps change, with null for one that they remove. */
  readonly #changes = new Map<string, FileOnDisk | null>();
  #before: StateFormatRecord | undefined;
  #opened: StateFormatRecord | undefined;

  constructor(folder: StateFolder, steps: readonly Step[]) {
    this.folder = folder;
    this.#before = folder.record;
    this.#touched = steps.flatMap((step) => step.touches);
    for (const file of folder.list(this.#touched)) {
      const target = folder.pathOf(file);
      const mode = fs.statSync(target).mode & 0o777;
      this.#files.set(file, { data: fs.readFileSync(target), mode });
    }
    // With no state file there is no state to change, so the root only gets its number.
    this.steps = this.#files.size > 0 ? steps : [];
    this.#parsed = new Map(
      [...this.#files]
        .filter(([file]) => isWithin(this.#touched, file))
        .map(([file, { data }]) => [file, parse(file, data)]),
    );
    this.#contents = this.#parsed;
  }

  /** Replaces the copy of an earlier transition, which ended or cannot go back. */
  copyFiles(): void {
    this.folder.closeTransition();
    this.#before = this.folder.record;
    if (this.steps.length === 0) return;
    fs.mkdirSync(this.folder.copyOf(""), { recursive: true, mode: 0o700 });
    for (const [file, { data, mode }] of this.#files) {
      writeFile(this.folder.copyOf(file), data, mode);
    }
  }

  apply(step: Step, kind: Transition["kind"]): void {
    const change = kind === "up" ? step.up : step.down;
    if (!change) throw new Error(step.oneWay);
    const isTouched = ([file]: [string, unknown]) => isWithin(step.touches, file);
    const files = [...this.#contents];
    const result = [...change(new Map(files.filter(isTouched)))];
    const stray = result.find((entry) => !isTouched(entry));
    if (stray) throw new Error(`The step does not name ${stray[0]} in its touches`);
    this.#contents = new Map([...files.filter((entry) => !isTouched(entry)), ...result]);
  }

  open(kind: Transition["kind"], to: number, build: StateBuild | undefined): void {
    if (this.steps.length === 0) return;
    this.#findChanges();
    const writtenBy = this.#before?.writtenBy ?? build;
    if (!writtenBy) throw new Error("No build is known for the state");
    const from = this.#before?.format ?? 0;
    const paths = new Set([...this.#files.keys(), ...this.#changes.keys()]);
    const copy = [...paths].map((file) => {
      const before = this.#files.get(file);
      const change = this.#changes.get(file);
      const after = change === undefined ? before : change;
      return {
        path: file,
        mode: before?.mode ?? NEW_FILE_MODE,
        sha256Before: before ? sha256(before.data) : null,
        sha256After: after ? sha256(after.data) : null,
      };
    });
    const opened: StateFormatRecord = {
      ...this.#before,
      recordFormat: 1,
      format: from,
      writtenBy,
      transition: { kind, from, to, copy },
    };
    this.folder.save(opened);
    this.#opened = opened;
  }

  /** Writes each new file in full before the first one replaces a state file, so a full disk fails early. */
  writeFiles(): void {
    const targets = [...this.#changes].map(([file, change]) => ({
      target: this.folder.pathOf(file),
      change,
    }));
    try {
      for (const { target, change } of targets) {
        if (change) writeFile(temporaryOf(target), change.data, change.mode);
      }
      for (const { target, change } of targets) {
        if (change) fs.renameSync(temporaryOf(target), target);
        else fs.rmSync(target, { force: true });
      }
    } catch (error) {
      for (const { target } of targets) fs.rmSync(temporaryOf(target), { force: true });
      throw error;
    }
  }

  writeNumber(format: number, build: StateBuild | undefined): void {
    const record = this.#opened ?? this.#before;
    const writtenBy = build ?? record?.writtenBy;
    if (!writtenBy) throw new Error("No build is known for the state");
    this.folder.save({ ...record, recordFormat: 1, format, writtenBy });
  }

  rollBack(): void {
    if (this.#opened) {
      if (this.folder.record !== this.#opened) this.folder.save(this.#opened);
      this.folder.putBack();
      return;
    }
    // The close of an earlier transition failed. That one ended, so its record can stay.
    if (this.folder.record?.transition) return;
    const before = this.#before && withoutTransition(this.#before);
    if (this.folder.format !== (before?.format ?? 0)) this.folder.save(before);
    this.folder.removeCopy();
  }

  #findChanges(): void {
    for (const [file, content] of this.#contents) {
      const before = this.#files.get(file);
      // The content decides, so a step that changes nothing keeps the bytes of the file.
      if (before && isDeepStrictEqual(content, this.#parsed.get(file))) continue;
      const mode = before?.mode ?? NEW_FILE_MODE;
      this.#changes.set(file, { data: serialize(file, content), mode });
    }
    for (const file of this.#parsed.keys()) {
      if (!this.#contents.has(file)) this.#changes.set(file, null);
    }
  }
}

interface Transitions {
  kind: Transition["kind"];
  roots: StateRoots;
  folders: readonly StateFolder[];
  to: number;
  steps: readonly Step[];
  /** The build that writes the state, when it is another one than before. */
  build?: StateBuild;
  log: StateLog;
}

/** Takes each folder to the format `to`, or leaves each one as it was. */
function runTransitions(input: Transitions): { status: "ready" } | StateFailure {
  const { kind, roots, folders, to, steps, build, log } = input;
  const inOrder = (a: Step, b: Step) => (kind === "up" ? a.to - b.to : b.to - a.to);
  const ran: number[] = [];
  const runs: RootRun[] = [];
  let step = kind === "up" ? to : to + 1;
  let title: string | undefined;
  const report = (number: number, result: "done" | "undone" | "failed") =>
    log("step", { kind, step: String(number), result });
  try {
    for (const folder of folders) {
      const between = steps.filter(
        (each) =>
          each.root === folder.root &&
          each.to > Math.min(folder.format, to) &&
          each.to <= Math.max(folder.format, to),
      );
      runs.push(new RootRun(folder, between));
    }
    for (const run of runs) run.copyFiles();
    const due = runs
      .flatMap((run) => run.steps.map((each) => ({ run, each })))
      .sort((a, b) => inOrder(a.each, b.each));
    const last = step;
    for (const { run, each } of due) {
      ({ to: step, title } = each);
      ran.push(step);
      run.apply(each, kind);
    }
    step = last;
    title = undefined;
    for (const run of runs) run.open(kind, to, build);
    for (const run of runs) run.writeFiles();
    for (const run of runs) run.writeNumber(to, build);
  } catch (error) {
    const reason = reasonOf(error, roots);
    for (const run of runs) {
      try {
        run.rollBack();
      } catch {
        // The transition stays open with its copy, so the next start puts the copy back.
      }
    }
    for (const each of ran) report(each, each === step ? "failed" : "undone");
    return { status: "failed", step, ...(title !== undefined && { title }), reason };
  }
  for (const each of ran) report(each, "done");
  return { status: "ready" };
}

/** The text of an error with no path of the user, because the page of a failure shows it. */
function reasonOf(error: unknown, roots: StateRoots): string {
  let message = error instanceof Error ? error.message : String(error);
  for (const root of [roots.roubo, roots.userData]) {
    if (root !== undefined) message = message.replaceAll(path.join(root, path.sep), "");
  }
  return message;
}

const headOf = (steps: readonly Step[]): number => steps[steps.length - 1].to;

/** The state folder of an installed Roubo. A development checkout has one of its own. */
const isProduction = ({ roubo }: StateRoots): boolean =>
  path.resolve(roubo) === path.join(os.homedir(), ".roubo");

/**
 * Takes the state to the format of this build, before any service reads it.
 *
 * On `ready`, call `markGoodStart` when Roubo started. On each other status, do not
 * start on the state. `failed` leaves each state file and the format number as before.
 * When the disk also refuses the way back, the next call goes on with it. When the safety
 * copy of an aborted return went back first, that return stays undone also on `failed`.
 */
export function openState(input: {
  roots: StateRoots;
  build: StateBuild;
  log: StateLog;
  steps?: readonly Step[];
}): OpenStateResult {
  const { roots, build, log, steps = STEPS } = input;
  const head = headOf(steps);
  try {
    const folders = foldersOf(roots);
    for (const { format, record } of folders) {
      if (record && format > head) {
        return { status: "newer", found: format, writtenBy: record.writtenBy };
      }
    }
    const returns = folders.map((folder) => ({ folder, format: folder.formatOfReturn(head) }));
    const older = returns.filter(({ folder, format }) => (format ?? folder.format) < head);
    if (build.buildDate === undefined && isProduction(roots)) {
      const touched = (root: StateRoot) =>
        steps.filter((each) => each.root === root).flatMap((each) => each.touches);
      const held = older.filter(({ folder }) => folder.list(touched(folder.root)).length > 0);
      if (held.length > 0) {
        const step = Math.min(...held.map(({ folder, format }) => format ?? folder.format)) + 1;
        const reason = "This build has no build record, so it does not change the installed state";
        return { status: "failed", step, reason };
      }
    }
    for (const { folder, format } of returns) if (format !== null) folder.putBack();
    const behind = older.map(({ folder }) => folder);
    if (behind.length === 0) return { status: "ready" };
    return runTransitions({ kind: "up", roots, folders: behind, to: head, steps, build, log });
  } catch (error) {
    return { status: "failed", step: head, reason: reasonOf(error, roots) };
  }
}

/**
 * Takes the state back to an older format, for the build that installs next. Call it
 * after the server stopped. The copy stays until a good start of that build, so that
 * `openState` of this build can put it back when the install aborts.
 */
export function runDowns(input: {
  roots: StateRoots;
  targetFormat: number;
  log: StateLog;
  steps?: readonly Step[];
}): RunDownsResult {
  const { roots, targetFormat, log, steps = STEPS } = input;
  try {
    const folders = foldersOf(roots);
    for (const folder of folders) if (folder.isInterrupted) folder.putBack();
    const ahead = folders.filter(({ format }) => format > targetFormat);
    const highest = Math.max(targetFormat, ...ahead.map(({ format }) => format));
    if (highest > headOf(steps)) throw new Error(`No step leads to the state format ${highest}`);
    const blocked = steps.find(
      ({ to, oneWay }) => to > targetFormat && to <= highest && oneWay !== undefined,
    );
    if (blocked) return { status: "failed", step: blocked.to, reason: blocked.oneWay ?? "" };
    if (ahead.length === 0) return { status: "ready" };
    return runTransitions({ kind: "down", roots, folders: ahead, to: targetFormat, steps, log });
  } catch (error) {
    return { status: "failed", step: targetFormat + 1, reason: reasonOf(error, roots) };
  }
}

/** Each state file with no content, which a loss of power can leave. No write of Roubo is empty. */
export function emptyStateFiles({ roots }: { roots: StateRoots }): string[] {
  return foldersOf(roots).flatMap((folder) =>
    folder.list().filter((file) => fs.statSync(folder.pathOf(file)).size === 0),
  );
}

/** Ends the transition after the first good start on the state, and deletes the safety copy. */
export function markGoodStart({ roots }: { roots: StateRoots }): void {
  for (const folder of foldersOf(roots)) folder.closeTransition();
}
