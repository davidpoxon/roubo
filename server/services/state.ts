import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { PersistedBenchSchema } from "@roubo/shared/state-model/bench-record";
import { ProjectPermissionsSchema } from "@roubo/shared/state-model/permissions-file";
import { PersistedProjectEntrySchema } from "@roubo/shared/state-model/projects-file";
import { UserPreferencesSchema } from "@roubo/shared/state-model/settings-file";
import { StateFileSchema } from "@roubo/shared/state-model/state-file";
import { jsonParseError } from "../lib/json-parse-error.js";
import { PROJECT_ID_RE, assertSafeIdentifier, resolveWithin } from "../lib/safe-path.js";
import { firstSchemaIssue } from "../lib/schema-issue.js";
import { hashContent, markSelfWrite, pendingHandEdit } from "./self-write-tokens.js";
import type {
  Bench,
  PersistedProjects,
  PersistedProjectEntry,
  PersistedState,
  PersistedBench,
  UserPreferences,
  ProjectPermissions,
} from "@roubo/shared";

function resolveRouboDir(): string {
  if (process.env.ROUBO_PRODUCTION) {
    return path.join(os.homedir(), ".roubo");
  }
  // state.ts lives at <root>/server/services/state.ts: go up 2 levels to reach project root.
  // This only runs in dev mode (ROUBO_PRODUCTION unset), where tsx executes the .ts source directly.
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  // Uses the checkout directory name as the isolation key. Two checkouts with the
  // same directory name will share a dev state directory: acceptable tradeoff.
  return path.join(os.homedir(), ".roubo-dev", path.basename(projectRoot));
}

const ROUBO_DIR = resolveRouboDir();
const WORKSPACES_DIR = path.join(ROUBO_DIR, "workspaces");
const PROJECTS_FILE = path.join(ROUBO_DIR, "projects.json");
const STATE_FILE = path.join(ROUBO_DIR, "state.json");
const SETTINGS_FILE = path.join(ROUBO_DIR, "settings.json");
const PERMISSIONS_DIR = path.join(ROUBO_DIR, "permissions");

let dirsEnsured = false;
export function ensureDirs() {
  if (dirsEnsured) return;
  fs.mkdirSync(ROUBO_DIR, { recursive: true });
  fs.mkdirSync(WORKSPACES_DIR, { recursive: true });
  fs.mkdirSync(PERMISSIONS_DIR, { recursive: true });
  dirsEnsured = true;
}

// Set while the server is shut down. After that, the desktop app can take the state
// back to an older format, and a late write would put a record of this build into it.
let isStateClosed = false;

/** Let the server write its state, from its start to the end of its shutdown. */
export function openStateWrites(): void {
  isStateClosed = false;
}

/** Drop each later write of a file in the state directory, with a line in the log (#2355). */
export function closeStateWrites(): void {
  isStateClosed = true;
}

/**
 * Write `data` to `filePath` through a tmp sibling and a rename, marked as the
 * app's own write. The flush puts the data on the disk before the rename, so that a loss of
 * power leaves the old file or the new one, and never an empty one. `known`, for a write that keeps a hand edit the watch has
 * not run for yet, is the content without that edit: what the app means the
 * file to hold, kept as its known content so the edit stays pending.
 */
export function atomicWrite(filePath: string, data: string, mode?: number, known?: string) {
  // Defence-in-depth containment: callers are expected to have already validated
  // `filePath`, but re-resolve via path.resolve + relative check so CodeQL sees a
  // sanitizer immediately before the file ops. This is the same shape the default
  // js/path-injection suite recognises.
  const resolvedFile = path.resolve(filePath);
  const parent = path.dirname(resolvedFile);
  const rel = path.relative(parent, resolvedFile);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`atomicWrite: invalid file path: ${filePath}`);
  }
  if (isStateClosed && resolvedFile.startsWith(ROUBO_DIR + path.sep)) {
    // Not an error: what writes this late has nobody left to handle one.
    console.warn(`[state] no write after the shutdown: ${path.relative(ROUBO_DIR, resolvedFile)}`);
    return;
  }
  const tmp = resolvedFile + ".tmp";
  // Node writes a text in UTF-8 with no flush, whatever `flush` says. So this is no text.
  fs.writeFileSync(tmp, Buffer.from(data), { mode: mode ?? 0o666, flush: true });
  // Mark the write before the rename, so the InputWatcher event the rename
  // raises is taken as the server's own write and runs no reload handler.
  markSelfWrite(resolvedFile, hashContent(data), known ?? data);
  fs.renameSync(tmp, resolvedFile);
}

export function getRouboDir(): string {
  return ROUBO_DIR;
}

export function getWorkspacesDir(): string {
  return WORKSPACES_DIR;
}

export function sanitizeBranchForPath(branch: string): string {
  // Trim leading/trailing runs of '-'/'.' with explicit index walks rather than a
  // regex. An anchored `/[-.]+$/` trim is reported as js/polynomial-redos because the
  // greedy quantifier can backtrack on long separator runs; index walks are strictly
  // linear with no backtracking surface.
  const slashed = branch.replace(/\//g, "-");
  const isTrimChar = (c: string) => c === "-" || c === ".";
  let start = 0;
  let end = slashed.length;
  while (start < end && isTrimChar(slashed[start])) start++;
  while (end > start && isTrimChar(slashed[end - 1])) end--;
  return slashed.slice(start, end) || "branch";
}

/**
 * The directory every bench workspace for one project is provisioned under
 * (`<rouboDir>/workspaces/<projectName>`), i.e. the parent of every
 * `getWorkspacePath(projectName, ...)`. Exposed so a caller that needs to drop a
 * project's workspaces wholesale (the e2e fixture-project cleanup in
 * routes/test.ts, #1102) resolves the same containment-checked path the
 * provisioning side does, rather than re-joining `getWorkspacesDir()` by hand.
 */
export function getProjectWorkspacesDir(projectName: string): string {
  assertSafeIdentifier(projectName, PROJECT_ID_RE, "projectName");
  return resolveWithin(WORKSPACES_DIR, projectName);
}

export function getWorkspacePath(
  projectName: string,
  benchNumber: number,
  branch?: string,
): string {
  assertSafeIdentifier(projectName, PROJECT_ID_RE, "projectName");
  if (!Number.isInteger(benchNumber) || benchNumber < 0) {
    throw new Error(`Invalid bench number: ${benchNumber}`);
  }
  const dirName = branch
    ? `bench-${benchNumber}-${sanitizeBranchForPath(branch)}`
    : `bench-${benchNumber}`;
  return resolveWithin(WORKSPACES_DIR, projectName, dirName);
}

/** The records that a warning named, so that each read of the file does not repeat it. */
const reportedRecords = new Set<string>();

/**
 * Parse each record of a list of a state file. A record that does not match its schema is
 * left out with one warning, and does not stop the others. It is in `refused` as it is in
 * the file, so that a write can keep it for the user to correct.
 */
function parseRecords<T extends z.ZodType>(
  file: string,
  schema: T,
  records: readonly unknown[],
): { valid: z.output<T>[]; refused: unknown[] } {
  const valid: z.output<T>[] = [];
  const refused: unknown[] = [];
  for (const [index, record] of records.entries()) {
    const result = schema.safeParse(record);
    if (result.success) {
      valid.push(result.data);
      continue;
    }
    refused.push(record);
    const line = `[state] record ${index + 1} of ${file} was left out: ${firstSchemaIssue(result.error)}`;
    if (!reportedRecords.has(line)) console.warn(line);
    reportedRecords.add(line);
  }
  return { valid, refused };
}

/** The content of a state file. The error names the file, and quotes nothing of its content. */
function readJson(file: string): unknown {
  const text = fs.readFileSync(file, "utf-8");
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${path.basename(file)} is not valid: ${jsonParseError(text)}`);
  }
}

/** The records of projects.json as they are in the file. */
function readProjectEntries(): unknown[] {
  ensureDirs();
  if (!fs.existsSync(PROJECTS_FILE)) return [];
  const content = readJson(PROJECTS_FILE) as { projects?: unknown };
  if (!Array.isArray(content?.projects)) {
    throw new Error("projects.json is not valid: projects must be a list of project records");
  }
  return content.projects;
}

export function loadProjects(): { projects: z.output<typeof PersistedProjectEntrySchema>[] } {
  const entries = readProjectEntries();
  return { projects: parseRecords("projects.json", PersistedProjectEntrySchema, entries).valid };
}

export function saveProjects(data: PersistedProjects) {
  ensureDirs();
  atomicWrite(PROJECTS_FILE, JSON.stringify(data, null, 2));
}

interface StateFile {
  state: PersistedState;
  /** The bench records that do not match their schema, as they are in the file. */
  refused: unknown[];
}

/** The bench records that the first read of state.json left out, which is the one of the start. */
let leftOutAtStart: unknown[] | null = null;

/** The number of a bench record. One with no usable id has it in the name of its workspace. */
function benchNumberOf({ id, workspacePath }: Partial<PersistedBench>): string | undefined {
  if (/^\d+$/.test(String(id))) return String(id);
  return /^bench-(\d+)/.exec(path.basename(String(workspacePath)))?.[1];
}

/** Whether two records of state.json, which may not match their schema, are of one bench. */
function isSameBench(a: unknown, b: unknown): boolean {
  if (sameJson(a, b)) return true;
  const one = (a ?? {}) as Partial<PersistedBench>;
  const other = (b ?? {}) as Partial<PersistedBench>;
  if (one.workspacePath && one.workspacePath === other.workspacePath) return true;
  if (!one.projectId || one.projectId !== other.projectId) return false;
  const number = benchNumberOf(one);
  return number !== undefined && number === benchNumberOf(other);
}

/**
 * The bench records that the start left out and that state.json still has, corrected or not.
 * Such a bench is not in memory: it loads at the first start after a correction.
 */
function getLeftOutBenches(): unknown[] {
  if (leftOutAtStart === null || leftOutAtStart.length === 0) return [];
  const file = readStateFileForMerge();
  if (file === null) return leftOutAtStart;
  const records = [...file.state.benches, ...file.refused];
  return leftOutAtStart.filter((each) => records.some((record) => isSameBench(each, record)));
}

/** Whether a record, or a project with a bench number, is of a bench that the start left out. */
export function isLeftOutBench(record: unknown): boolean {
  return getLeftOutBenches().some((each) => isSameBench(each, record));
}

/** The workspace folder that each left-out record names. */
export function getLeftOutWorkspaces(): string[] {
  return getLeftOutBenches()
    .map((record) => ((record ?? {}) as { workspacePath?: unknown }).workspacePath)
    .filter((folder) => typeof folder === "string");
}

/**
 * How to name each left-out bench of a project whose record is still not valid. A record with no
 * usable `projectId` is of the project in whose workspaces folder its workspace is. That folder
 * has the name of the project, which is its id for a project with no valid config.
 */
export function getLeftOutBenchNames(projectId: string, projectName = projectId): string[] {
  const folder = path.join(WORKSPACES_DIR, projectName);
  const persisted = getPersistedBenches();
  return getLeftOutBenches()
    .filter((record) => !persisted.some((bench) => isSameBench(bench, record)))
    .map((record) => (record ?? {}) as Partial<PersistedBench>)
    .filter(
      (record) =>
        record.projectId === projectId ||
        (typeof record.workspacePath === "string" && path.dirname(record.workspacePath) === folder),
    )
    .map((record) => {
      const number = benchNumberOf(record);
      const name = number === undefined ? "a bench with no number" : `bench ${number}`;
      return record.workspacePath ? `${name} (${String(record.workspacePath)})` : name;
    });
}

/** The parsed content of state.json. Throws when more than a bench record is not valid. */
function parseStateFile(content: unknown): StateFile {
  const file = StateFileSchema.safeParse(content);
  if (!file.success) {
    throw new Error(`state.json is not valid: ${firstSchemaIssue(file.error)}`);
  }
  const { valid, refused } = parseRecords("state.json", PersistedBenchSchema, file.data.benches);
  return { state: { ...file.data, benches: valid }, refused };
}

function readStateFile(): StateFile {
  ensureDirs();
  const file = fs.existsSync(STATE_FILE)
    ? parseStateFile(readJson(STATE_FILE))
    : { state: { benches: [] }, refused: [] };
  leftOutAtStart ??= file.refused;
  return file;
}

export function loadState(): PersistedState {
  return readStateFile().state;
}

/** Whether a record of state.json that may not match its schema is of this bench. */
function isOfBench(record: unknown, { projectId, id }: { projectId: string; id: number }): boolean {
  const { projectId: project, id: number } = (record ?? {}) as Partial<PersistedBench>;
  return project === projectId && number === id;
}

/**
 * Write state.json and record it as the known content.
 *
 * Every app write of the file is read-modify-write: `data` is what was read
 * from disk with the app's change on it. When the file holds a hand edit that
 * the state dir watch has not run for yet, `data` carries that edit, and
 * recording it as known would take it in unchecked: a refused change of a live
 * bench would stay in the file, and an edit of an idle bench would never reach
 * memory. So the edit is left in the file and kept out of the known content,
 * which gets the app's change only (see `overHandEdit`). The watch then runs
 * its handler for the edit, diffing it against the known content.
 *
 * A bench record of the file that does not match its schema is not in `data`. It
 * stays in the file, unless `data` has a record of the same bench.
 */
export function saveState(data: PersistedState) {
  ensureDirs();
  writeState(data, readStateFileForMerge()?.refused ?? []);
}

function writeState(data: PersistedState, refused: readonly unknown[]): void {
  const kept = refused.filter((record) => !data.benches.some((each) => isOfBench(record, each)));
  const textOf = (content: PersistedState) =>
    JSON.stringify({ ...content, benches: [...content.benches, ...kept] }, null, 2);
  const merged = overHandEdit(data);
  if (merged === null) {
    atomicWrite(STATE_FILE, textOf(data));
    rememberState(data);
    return;
  }
  atomicWrite(STATE_FILE, textOf(merged.written), undefined, JSON.stringify(merged.known, null, 2));
  rememberState(merged.known);
}

/** A JSON text of `value` with its object keys sorted, for comparing content. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : v,
  );
}

function sameJson(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

function recordKey(record: { projectId: string; id: number }): string {
  return `${record.projectId}\u0000${record.id}`;
}

/**
 * The app's record with each field that the hand edit changed (the disk record
 * differs from the known one) taken from the disk record, so the edit stays in
 * the file for the watch to apply or refuse.
 */
function keepHandEditedFields(
  app: PersistedBench,
  disk: PersistedBench | undefined,
  known: PersistedBench | undefined,
): PersistedBench {
  if (disk === undefined || known === undefined) return app;
  const diskFields = disk as unknown as Record<string, unknown>;
  const knownFields = known as unknown as Record<string, unknown>;
  const edited = new Set(
    [...Object.keys(diskFields), ...Object.keys(knownFields)].filter(
      (field) => !sameJson(diskFields[field], knownFields[field]),
    ),
  );
  if (edited.size === 0) return app;
  const out = Object.entries(app as unknown as Record<string, unknown>).filter(
    ([field]) => !edited.has(field),
  );
  for (const field of edited) {
    if (Object.hasOwn(diskFields, field)) out.push([field, diskFields[field]]);
  }
  return Object.fromEntries(out) as unknown as PersistedBench;
}

/** The parsed state.json on disk, or null when it is absent, or is not valid. */
function readStateFileForMerge(): StateFile | null {
  try {
    return parseStateFile(JSON.parse(fs.readFileSync(STATE_FILE, "utf-8")));
  } catch {
    return null;
  }
}

/**
 * When state.json holds a hand edit that the watch has not run for yet, what
 * to write and what to record as known for an app write of `data`; null when
 * there is no such edit. Each record and top-level key that `data` holds as
 * the disk does is the app's read of it, not its change: the file keeps the
 * disk's, and the known content keeps the known one. Each that differs is the
 * app's change: the known content takes it, and the file takes it too, with
 * the fields the hand edit changed kept from the disk.
 */
function overHandEdit(
  data: PersistedState,
): { written: PersistedState; known: PersistedState } | null {
  if (knownState === null || pendingHandEdit(STATE_FILE) === undefined) return null;
  const disk = readStateFileForMerge()?.state;
  if (disk === undefined) return null;
  const knownBase = knownState;
  const top = new Set([...Object.keys(data), ...Object.keys(disk), ...Object.keys(knownBase)]);
  top.delete("benches");
  const written: Record<string, unknown> = {};
  const known: Record<string, unknown> = {};
  const dataFields = data as unknown as Record<string, unknown>;
  const diskFields = disk as unknown as Record<string, unknown>;
  const knownFields = knownBase as unknown as Record<string, unknown>;
  for (const key of top) {
    const unchanged = sameJson(dataFields[key], diskFields[key]);
    const writtenValue = unchanged ? diskFields[key] : dataFields[key];
    const knownValue = unchanged ? knownFields[key] : dataFields[key];
    if (writtenValue !== undefined) written[key] = writtenValue;
    if (knownValue !== undefined) known[key] = knownValue;
  }
  const diskRecords = new Map(disk.benches.map((r) => [recordKey(r), r]));
  const knownRecords = new Map(knownBase.benches.map((r) => [recordKey(r), r]));
  const writtenBenches: PersistedBench[] = [];
  const knownBenches: PersistedBench[] = [];
  const held = new Set<string>();
  for (const record of data.benches) {
    const key = recordKey(record);
    held.add(key);
    const onDisk = diskRecords.get(key);
    const wasKnown = knownRecords.get(key);
    if (onDisk !== undefined && sameJson(record, onDisk)) {
      writtenBenches.push(onDisk);
      // A record that the hand edit added stays out of the known content.
      if (wasKnown !== undefined) knownBenches.push(wasKnown);
    } else {
      writtenBenches.push(keepHandEditedFields(record, onDisk, wasKnown));
      knownBenches.push(record);
    }
  }
  for (const [key, record] of knownRecords) {
    // A known record that the disk no longer holds was removed by the hand
    // edit, not by the app: the known content keeps it.
    if (!held.has(key) && !diskRecords.has(key)) knownBenches.push(record);
  }
  return {
    written: { ...written, benches: writtenBenches } as unknown as PersistedState,
    known: { ...known, benches: knownBenches } as unknown as PersistedState,
  };
}

/**
 * The content of state.json as the app last knows it: what the app last wrote,
 * what it read at boot, or the last hand edit that the watch took in. A hand
 * edit is diffed against it, so a field that the edit did not touch is never
 * taken as edited, even when the bench in memory holds a default that the file
 * never carried (HR-FR-013). Null until the app has read or written the file.
 */
let knownState: PersistedState | null = null;

/** Record `data` as the content state.json holds now. */
export function rememberState(data: PersistedState): void {
  knownState = structuredClone(data);
}

/** The content state.json held when the app last read or wrote it, or null. */
export function getKnownState(): PersistedState | null {
  return knownState === null ? null : structuredClone(knownState);
}

/**
 * Write the records of projects.json without the one of `projectId`, with `added` at the
 * end. Each other record stays as it is in the file, also one that is not valid.
 */
function replaceProject(projectId: string, ...added: PersistedProjectEntry[]): void {
  const others = readProjectEntries().filter(
    (entry) => (entry as Partial<PersistedProjectEntry> | null)?.id !== projectId,
  );
  saveProjects({ projects: [...(others as PersistedProjectEntry[]), ...added] });
}

export function addProject(entry: PersistedProjectEntry) {
  replaceProject(entry.id, entry);
}

export function removeProject(projectId: string) {
  replaceProject(projectId);
}

export function addBench(bench: PersistedBench) {
  const data = loadState();
  data.benches = data.benches.filter(
    (b) => !(b.projectId === bench.projectId && b.id === bench.id),
  );
  data.benches.push(bench);
  saveState(data);
}

/**
 * Replaces an existing persisted bench in place. Deliberately a no-op when no
 * record with this (projectId, id) exists: creation is `addBench`'s job.
 *
 * This asymmetry is the fix for #1191. Background writers hold a `Bench`
 * reference across awaits (component setup, PTY-driven notifications, container
 * assignment); if a teardown clears the bench in that window, an upserting
 * update re-adds the record to state.json. Memory then says the bench is gone
 * while state.json still lists it, so the Benches view renders nothing, the
 * unregister guard still counts one, and the next launch hydrates the phantom
 * back into the UI. A no-op-when-absent update closes that window for every
 * writer at once, including the in-thread gap between `removeBench` and the
 * `benches.delete` that follows it.
 *
 * A record that does not match its schema, such as after a hand edit, is a record too.
 */
export function updateBench(bench: PersistedBench) {
  const { state: data, refused } = readStateFile();
  const index = data.benches.findIndex((b) => b.projectId === bench.projectId && b.id === bench.id);
  if (index !== -1) data.benches[index] = bench;
  else if (refused.some((record) => isOfBench(record, bench))) data.benches.push(bench);
  else return;
  writeState(data, refused);
}

/**
 * The persisted mirror of every runtime-reported component URL (#1206). Only the
 * components that actually reported one are carried, and a bench where none did
 * writes no key at all, so state.json gains nothing for projects that never use
 * the feature.
 */
function toComponentUrls(components: Bench["components"]): Record<string, string> | undefined {
  const urls: Record<string, string> = {};
  for (const [name, component] of Object.entries(components)) {
    if (component.url) urls[name] = component.url;
  }
  return Object.keys(urls).length > 0 ? urls : undefined;
}

/**
 * Extracts the persisted subset of a Bench, stripping runtime-only fields
 * (status, components, error, provisioningSteps, teardownSteps, and the derived
 * `stale`).
 *
 * NFR-004 audit: `bench.assignedIssue.raw` is the one place a plugin-supplied
 * `raw` may live in state.json. It rides through this function with
 * `assignedIssue` (passed by reference) and is removed when the bench is
 * filtered out in `removeBench`. `bench.notifications[].launchFailure` is a
 * second: an agent-launch-failed notice can carry a plugin's declared
 * `remedy` and the agent's own captured output (redacted before storage in
 * notification.ts's createNotification, unlike `raw`, which is not).
 */
export function toPersistedBench(bench: Bench): PersistedBench {
  return {
    id: bench.id,
    projectId: bench.projectId,
    branch: bench.branch,
    workspacePath: bench.workspacePath,
    ports: bench.ports,
    createdAt: bench.createdAt,
    assignedContainers: bench.assignedContainers,
    assignedIssue: bench.assignedIssue,
    notifications: bench.notifications,
    baseBranch: bench.baseBranch,
    baseCommit: bench.baseCommit,
    injectedJigId: bench.injectedJigId,
    injectedJigSource: bench.injectedJigSource,
    variant: bench.variant,
    focusedSpecPath: bench.focusedSpecPath,
    componentSetupState: Object.fromEntries(
      Object.entries(bench.components).map(([name, c]) => [name, c.setupComplete]),
    ),
    componentUrls: toComponentUrls(bench.components),
    benchSetupComplete: bench.benchSetupComplete,
    // Written only when set, so a legacy bench gains no snapshot key until it
    // takes one (HR-TC-006). `stale` is derived on each read and never written.
    ...(bench.componentSnapshot !== undefined && { componentSnapshot: bench.componentSnapshot }),
    // The Spec Bench fields are written only when set, so a record of any other
    // bench carries no delivery key at all, not even an undefined one (SB-TC-008).
    ...(bench.deliveryBindMode !== undefined && { deliveryBindMode: bench.deliveryBindMode }),
    ...(bench.deliveryDecisionMode !== undefined && {
      deliveryDecisionMode: bench.deliveryDecisionMode,
    }),
    ...(bench.deliveryAgentPluginId !== undefined && {
      deliveryAgentPluginId: bench.deliveryAgentPluginId,
    }),
    ...(bench.deliveryAgentParams !== undefined && {
      deliveryAgentParams: { ...bench.deliveryAgentParams },
    }),
    ...(bench.deliveryTokenHash !== undefined && { deliveryTokenHash: bench.deliveryTokenHash }),
    ...(bench.deliveryV3Controls !== undefined && {
      deliveryV3Controls: bench.deliveryV3Controls,
    }),
    ...(bench.deliveryLastViewedSeq !== undefined && {
      deliveryLastViewedSeq: bench.deliveryLastViewedSeq,
    }),
    ...(bench.deliveryLastViewedDeliveryId !== undefined && {
      deliveryLastViewedDeliveryId: bench.deliveryLastViewedDeliveryId,
    }),
  };
}

export function removeBench(projectId: string, benchId: number) {
  const { state: data, refused } = readStateFile();
  const isOther = (record: unknown) => !isOfBench(record, { projectId, id: benchId });
  writeState({ ...data, benches: data.benches.filter(isOther) }, refused.filter(isOther));
}

const defaultSettings = (): UserPreferences => UserPreferencesSchema.parse({});

/**
 * The settings of the last read of settings.json that parsed or of the app's
 * last write of it, whichever came later, or null when neither has happened yet
 * in this process. A hand edit that leaves the file unparseable, or with a top
 * level that is not an object, keeps serving it (HR-TC-034).
 */
let lastGoodSettings: UserPreferences | null = null;

/** The last reason that settings.json was not used, so that each read does not repeat it. */
let reportedSettings: string | null = null;

function warnOfSettings(err: Error): void {
  const reason = err instanceof z.ZodError ? firstSchemaIssue(err) : "it does not parse";
  if (reason === reportedSettings) return;
  reportedSettings = reason;
  console.warn(
    `[state] settings.json is not valid, so it is not used: ${reason}. ` +
      "The next save of the settings keeps a copy of it in settings.json.broken-<time>.",
  );
}

export function loadSettings(opts?: { throwOnCorrupt?: boolean }): UserPreferences {
  ensureDirs();
  if (!fs.existsSync(SETTINGS_FILE)) {
    return defaultSettings();
  }
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf-8"));
    // Valid JSON that is not an object ('[]', '"x"', '1', 'true', 'null') is as
    // corrupt as JSON that does not parse, and so is a setting with a value that
    // the schema refuses.
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("settings.json must hold a JSON object at the top level");
    }
    const settings = UserPreferencesSchema.parse(raw);
    lastGoodSettings = structuredClone(settings);
    return settings;
  } catch (err) {
    // Fail-open by default: a corrupt settings.json (one that does not parse,
    // or does not match its schema) yields the last settings that
    // parsed in this process, or the built-in defaults when none has yet,
    // so the app keeps working. Callers that need to distinguish corruption
    // from a legitimately-default config (e.g. the global bench-cap check,
    // which warns once per process load) opt in via throwOnCorrupt. A missing
    // file is handled by the early return above and never reaches here, so
    // absence never throws.
    if (opts?.throwOnCorrupt) {
      throw err;
    }
    if (lastGoodSettings !== null) return structuredClone(lastGoodSettings);
    // Only here: with good settings of this process, the state dir watch reports the edit.
    warnOfSettings(err as Error);
    return defaultSettings();
  }
}

/**
 * The settings last announced or written: what the state dir watch compares a
 * changed settings.json with, so its notice names each setting the change
 * moved. A read of settings.json never moves it, so a request that reads the
 * file between a hand edit and the watch's run does not hide the edit. The
 * watch sets it when it arms and on each run for settings.json, the built-in
 * defaults when the file is missing, and every write of settings.json sets it
 * to what was written. Null until either has happened in this process.
 */
let announcedSettings: UserPreferences | null = null;

/**
 * The settings last announced or written, or, before either, the last good
 * settings, or the built-in defaults when none has parsed yet.
 */
export function lastAnnouncedSettings(): UserPreferences {
  if (announcedSettings !== null) return structuredClone(announcedSettings);
  return lastGoodSettings === null ? defaultSettings() : structuredClone(lastGoodSettings);
}

/** Record `settings` as the settings last announced, the state dir watch's baseline. */
export function noteAnnouncedSettings(settings: UserPreferences): void {
  announcedSettings = structuredClone(settings);
}

/** The built-in settings, which a missing settings.json reads as. */
export function builtInSettings(): UserPreferences {
  return defaultSettings();
}

/** Forget the last settings that parsed, and the settings last announced. For tests. */
export function resetLastGoodSettings(): void {
  lastGoodSettings = null;
  announcedSettings = null;
  reportedSettings = null;
}

export function saveSettings(data: UserPreferences) {
  ensureDirs();
  // `UserPreferences` no longer models the retired built-in agent block, but a
  // whole-file rewrite would drop it, and that block is the only signal an
  // install is an upgrade (see `hasLegacyAgentSettings`). Carry it across every
  // save so an unrelated settings change cannot silently retire the first-run
  // notice before the user has seen it (AP-FR-021, AP-TC-109).
  const legacy = readLegacyAgentSettings();
  const payload = legacy === undefined ? data : { ...data, [LEGACY_AGENT_SETTINGS_KEY]: legacy };
  writeSettingsFile(payload);
}

/**
 * Keep a copy of a settings.json that is not valid before a write replaces it, under the
 * name that the plugin state files use. Its settings are not in what the write holds.
 */
function keepBrokenSettings(): void {
  if (!fs.existsSync(SETTINGS_FILE)) return;
  const text = fs.readFileSync(SETTINGS_FILE, "utf-8");
  try {
    UserPreferencesSchema.parse(JSON.parse(text));
  } catch {
    const kept = `${SETTINGS_FILE}.broken-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    // Node flushes only a buffer. The write that follows replaces the only other copy.
    fs.writeFileSync(kept, Buffer.from(text), { flush: true });
  }
}

/**
 * Write settings.json and make what was written the last good settings, so a
 * later hand edit that leaves the file unparseable serves this write rather
 * than the read before it (HR-TC-034), and the settings last announced, so the
 * state dir watch names what a later hand edit changes from this write. Every
 * writer of settings.json goes through here. The state dir watch takes the
 * write as a self-write and runs no handler for it, but it still clears an open
 * notice that rejected the file, since the write leaves the file valid.
 */
function writeSettingsFile(payload: unknown): void {
  const text = JSON.stringify(payload, null, 2);
  // Before the write, so a content that the next read would refuse is not written.
  const settings = UserPreferencesSchema.parse(JSON.parse(text));
  keepBrokenSettings();
  atomicWrite(SETTINGS_FILE, text);
  lastGoodSettings = settings;
  announcedSettings = structuredClone(lastGoodSettings);
}

/**
 * The key the retired built-in agent preferences were stored under. It is a
 * legacy FILE key, not a `UserPreferences` field: #1114 removed the field, and
 * nothing reads or writes this block any more. It is named in exactly one place
 * so the core-purity guard can allowlist that one place (AP-FR-021).
 */
const LEGACY_AGENT_SETTINGS_KEY = "claudeCode";

/**
 * The raw legacy block as it sits on disk, or `undefined` when absent. Reads
 * the file directly because `loadSettings` does not model the key at all.
 */
function readLegacyAgentSettings(): unknown {
  if (!fs.existsSync(SETTINGS_FILE)) return undefined;
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf-8"));
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    return (raw as Record<string, unknown>)[LEGACY_AGENT_SETTINGS_KEY];
  } catch {
    return undefined;
  }
}

/**
 * True when `settings.json` still carries the retired built-in agent
 * preferences block, which is the ONLY signal that this install is an upgrade
 * rather than a fresh one (AP-FR-021, AP-TC-110).
 *
 * Deliberately reads the raw file: `loadSettings` merges defaults in, so its
 * result can never distinguish "the user had this block" from "we filled it
 * in". Nothing is migrated from the block and nothing removes it: `saveSettings`
 * carries it across whole-file rewrites, so the signal survives until the user
 * edits `settings.json` by hand.
 */
export function hasLegacyAgentSettings(): boolean {
  return readLegacyAgentSettings() !== undefined;
}

/**
 * Plant or remove the retired built-in agent preferences block (AP-FR-021).
 *
 * A TEST SEAM, reachable only through `POST /test/__seed-legacy-agent-settings`
 * under `ROUBO_E2E=1`. The block is the one signal that an install is an
 * upgrade, and nothing in the product ever writes it: it is a residue of a build
 * that predates the agent plugins. So the "existing user upgrades" journey
 * (AP-TC-102) has no other way to reach its own precondition, and a spec cannot
 * write `settings.json` itself without knowing the key, which would be a second
 * place naming it.
 *
 * It lives here, beside `readLegacyAgentSettings`, precisely so it does not
 * become that second place: `LEGACY_AGENT_SETTINGS_KEY` stays named exactly once
 * (AP-NFR-006). `null` removes the block, which is what lets the journey hand
 * the environment back as a fresh install (NFR-018).
 */
export function writeLegacyAgentSettings(block: Record<string, unknown> | null): void {
  ensureDirs();
  let raw: Record<string, unknown> = {};
  if (fs.existsSync(SETTINGS_FILE)) {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf-8"));
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        raw = parsed as Record<string, unknown>;
      }
    } catch {
      // A corrupt settings file is replaced rather than merged into: the seam's
      // job is to leave the block in a known state, not to salvage the rest.
      raw = {};
    }
  }
  // Rebuilt by omission rather than with `delete`, which the lint rules forbid
  // on a computed key: the block is the only key this seam owns, so dropping it
  // from a filtered copy is exactly equivalent and keeps the rest untouched.
  const next = Object.fromEntries(
    Object.entries(raw).filter(([key]) => key !== LEGACY_AGENT_SETTINGS_KEY),
  );
  writeSettingsFile(block === null ? next : { ...next, [LEGACY_AGENT_SETTINGS_KEY]: block });
}

export function getPersistedBenches(projectId?: string): PersistedBench[] {
  const data = loadState();
  if (projectId) {
    return data.benches.filter((b) => b.projectId === projectId);
  }
  return data.benches;
}

function resolvePermissionsPath(projectId: string): string {
  // Regex-validate projectId so CodeQL recognises a sanitizer barrier on the
  // tainted segment, then re-confine via resolveWithin (path.relative shape).
  assertSafeIdentifier(projectId, PROJECT_ID_RE, "projectId");
  return resolveWithin(PERMISSIONS_DIR, `${projectId}.json`);
}

/** Thrown when the permissions file of a project is there, but Roubo cannot use it. */
export class ProjectPermissionsError extends Error {
  constructor(filePath: string, reason: string, cause: unknown) {
    super(
      `The permissions file ${filePath} cannot be used: ${reason}. Roubo starts no agent in this project until you correct the file, or delete it to start with no rules.`,
      { cause },
    );
    this.name = "ProjectPermissionsError";
  }
}

/**
 * The permissions of a project, and none when it has no file. Throws
 * ProjectPermissionsError when the file cannot be read or is not valid: with an
 * empty set in its place, an agent would start without the deny rules of the
 * user, and the next save would write over them.
 */
export function getProjectPermissions(projectId: string): ProjectPermissions {
  const filePath = resolvePermissionsPath(projectId);
  let text: string;
  try {
    text = fs.readFileSync(filePath, "utf-8");
  } catch (err) {
    // existsSync would also answer false for a file that Roubo has no access to.
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { allow: [], deny: [], ask: [] };
    throw new ProjectPermissionsError(filePath, `it cannot be read (${code ?? "unknown"})`, err);
  }
  let content: unknown;
  try {
    content = JSON.parse(text);
  } catch (err) {
    throw new ProjectPermissionsError(filePath, "it is not valid JSON", err);
  }
  const parsed = ProjectPermissionsSchema.safeParse(content);
  if (!parsed.success) {
    throw new ProjectPermissionsError(filePath, firstSchemaIssue(parsed.error), parsed.error);
  }
  return parsed.data;
}

export function setProjectPermissions(projectId: string, permissions: ProjectPermissions): void {
  const filePath = resolvePermissionsPath(projectId);
  fs.mkdirSync(PERMISSIONS_DIR, { recursive: true });
  atomicWrite(filePath, JSON.stringify(permissions, null, 2));
}
