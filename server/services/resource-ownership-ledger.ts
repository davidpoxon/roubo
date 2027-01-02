import type { ResourceOwnershipEntry } from "@roubo/shared";
import { loadState, saveState } from "./state.js";

/**
 * ResourceOwnershipLedger (FR-015, #647).
 *
 * Records, per plugin and per bench, the processes and compose projects the
 * host started on the plugin's behalf. Because the host owns every handle, the
 * ledger is the only way the startup orphan sweep (#657) can reap
 * resources that escaped a plugin crash or a host restart, satisfying the
 * zero-orphaned-resources invariant (NFR-003).
 *
 * Persistence rides on the existing `loadState` / `saveState` pair, so the
 * ledger lives alongside benches in `~/.roubo/state.json`. Every mutating call
 * loads the whole state, applies its change, and saves, so the rest of
 * state.json (benches, notices, migration record) is preserved untouched. The
 * `resourceOwnership` field is optional and additive: a state.json written
 * before it existed loads unchanged with no migration.
 *
 * The ledger is stored as a flat array keyed on (pluginId, projectId, benchId)
 * rather than a nested `Record<pluginId, ...>` so a plugin-supplied `pluginId`
 * is never used as an object key, keeping the persisted shape off the CodeQL
 * prototype-pollution surface. The key carries the project because bench ids
 * restart at 1 in each project (#1499). A row written before #1499 has no
 * `projectId`; only a call with an `undefined` project matches it, which is how
 * the startup sweep and the crash cleanup clear the rows they replay.
 *
 * Out of scope here: the cleanup sweep that consumes the ledger (#657)
 * and the LifecycleEngine wiring that calls these methods (#650). This
 * module is the callable data-store the engine and the sweep build on.
 */

function sameKey(
  entry: ResourceOwnershipEntry,
  pluginId: string,
  projectId: string | undefined,
  benchId: number,
): boolean {
  return entry.pluginId === pluginId && entry.projectId === projectId && entry.benchId === benchId;
}

/**
 * Appends `value` to `list` only if it is not already present, so repeated
 * records of the same process id or compose project are idempotent.
 */
function addUnique(list: string[], value: string): void {
  if (!list.includes(value)) {
    list.push(value);
  }
}

function without(list: string[] | undefined, value: string): string[] | undefined {
  return list?.filter((item) => item !== value);
}

function isEmpty(entry: ResourceOwnershipEntry): boolean {
  const { processIds, composeProjects, stoppedComposeProjects = [] } = entry;
  return [processIds, composeProjects, stoppedComposeProjects].every((list) => list.length === 0);
}

/**
 * Finds the existing entry for (pluginId, projectId, benchId) in `entries`, or
 * creates, appends, and returns a fresh empty one. Mutates `entries` in place.
 */
function getOrCreateEntry(
  entries: ResourceOwnershipEntry[],
  pluginId: string,
  projectId: string,
  benchId: number,
): ResourceOwnershipEntry {
  let entry = entries.find((e) => sameKey(e, pluginId, projectId, benchId));
  if (!entry) {
    entry = { pluginId, projectId, benchId, processIds: [], composeProjects: [] };
    entries.push(entry);
  }
  return entry;
}

/**
 * Records a host-spawned process id under (pluginId, projectId, benchId).
 * Idempotent: a process id already recorded for the entry is not duplicated.
 */
export function recordProcess(
  pluginId: string,
  projectId: string,
  benchId: number,
  processId: string,
): void {
  const data = loadState();
  const entries = data.resourceOwnership ?? [];
  const entry = getOrCreateEntry(entries, pluginId, projectId, benchId);
  addUnique(entry.processIds, processId);
  data.resourceOwnership = entries;
  saveState(data);
}

/**
 * Records a compose project name under (pluginId, projectId, benchId).
 * Idempotent: a compose project already recorded for the entry is not
 * duplicated.
 */
export function recordComposeProject(
  pluginId: string,
  projectId: string,
  benchId: number,
  composeProject: string,
): void {
  const data = loadState();
  const entries = data.resourceOwnership ?? [];
  const entry = getOrCreateEntry(entries, pluginId, projectId, benchId);
  addUnique(entry.composeProjects, composeProject);
  entry.stoppedComposeProjects = without(entry.stoppedComposeProjects, composeProject);
  data.resourceOwnership = entries;
  saveState(data);
}

/**
 * Removes the ledger entry for (pluginId, projectId, benchId) entirely. Called
 * when a component is stopped or a bench is torn down. A no-op (still
 * persisted) when no matching entry exists, so callers need not check first.
 * Pass an `undefined` projectId to clear a row written before #1499, as the
 * callers that replay `getAllEntries()` do with each row's own key.
 */
export function clearEntry(pluginId: string, projectId: string | undefined, benchId: number): void {
  const data = loadState();
  const entries = data.resourceOwnership ?? [];
  data.resourceOwnership = entries.filter((e) => !sameKey(e, pluginId, projectId, benchId));
  saveState(data);
}

/**
 * Takes the processes and the compose projects from the ledger entry for
 * (pluginId, projectId, benchId), but for `composeProjects`: their containers can
 * run on, and the entry is the only record of them (#2052). The next startup sweep
 * stops them, or takes them down when their bench is gone. It does neither with a name
 * that a plugin chose (#2047). The stopped projects stay as they are.
 */
export function keepComposeProjects(
  pluginId: string,
  projectId: string | undefined,
  benchId: number,
  composeProjects: string[],
): void {
  const data = loadState();
  const entries = data.resourceOwnership ?? [];
  const entry = entries.find((e) => sameKey(e, pluginId, projectId, benchId));
  if (!entry) return;
  entry.processIds = [];
  entry.composeProjects = composeProjects;
  entry.stoppedComposeProjects = entry.stoppedComposeProjects?.filter(
    (name) => !composeProjects.includes(name),
  );
  persistAfterRemoval(data, entries, entry);
}

/**
 * Persists `entries` after a removal, dropping the now-empty entry (no processes
 * and no compose projects, up or stopped) so it leaves no dangling row for the
 * orphan sweep to re-reap.
 */
function persistAfterRemoval(
  data: ReturnType<typeof loadState>,
  entries: ResourceOwnershipEntry[],
  entry: ResourceOwnershipEntry,
): void {
  data.resourceOwnership = isEmpty(entry) ? entries.filter((e) => e !== entry) : entries;
  saveState(data);
}

/**
 * Removes a single process id from the (pluginId, projectId, benchId) entry,
 * leaving any sibling process ids and compose projects on that entry intact.
 * This is the per-resource counterpart to `clearEntry`: because entries key on
 * the bench and NOT per component, two components bound to the same plugin
 * share one entry, so a normal stop of one must drop only its own rows
 * (FR-015). The entry itself is dropped once it holds no processes and no
 * compose projects. A no-op (still persisted) when the entry or id is absent.
 */
export function removeProcess(
  pluginId: string,
  projectId: string,
  benchId: number,
  processId: string,
): void {
  const data = loadState();
  const entries = data.resourceOwnership ?? [];
  const entry = entries.find((e) => sameKey(e, pluginId, projectId, benchId));
  if (!entry) {
    data.resourceOwnership = entries;
    saveState(data);
    return;
  }
  entry.processIds = entry.processIds.filter((id) => id !== processId);
  persistAfterRemoval(data, entries, entry);
}

/**
 * Removes a compose project, up or stopped, from each entry that lists it: a `down`
 * of the project took the containers of every plugin. An empty entry goes.
 */
export function removeComposeProject(composeProject: string): void {
  const data = loadState();
  data.resourceOwnership = (data.resourceOwnership ?? [])
    .map((e) => ({
      ...e,
      composeProjects: e.composeProjects.filter((name) => name !== composeProject),
      stoppedComposeProjects: without(e.stoppedComposeProjects, composeProject),
    }))
    .filter((e) => !isEmpty(e));
  saveState(data);
}

/**
 * Takes a compose project, up or stopped, from the (pluginId, projectId, benchId) entry
 * alone: another bench lists it too, and its Clear takes it down (#2047). An empty entry
 * goes.
 */
export function releaseComposeProject(
  pluginId: string,
  projectId: string | undefined,
  benchId: number,
  composeProject: string,
): void {
  const data = loadState();
  const entries = data.resourceOwnership ?? [];
  const entry = entries.find((e) => sameKey(e, pluginId, projectId, benchId));
  if (!entry) return;
  entry.composeProjects = entry.composeProjects.filter((name) => name !== composeProject);
  entry.stoppedComposeProjects = without(entry.stoppedComposeProjects, composeProject);
  persistAfterRemoval(data, entries, entry);
}

/**
 * Notes that a compose project of the (pluginId, projectId, benchId) entry is
 * stopped: its containers, networks or volumes still exist, so Clear must take them
 * down, and the startup sweep must not (#2052). A no-op when the entry does not list it.
 */
export function stopComposeProject(
  pluginId: string,
  projectId: string,
  benchId: number,
  composeProject: string,
): void {
  const data = loadState();
  const entries = data.resourceOwnership ?? [];
  const entry = entries.find((e) => sameKey(e, pluginId, projectId, benchId));
  if (!entry?.composeProjects.includes(composeProject)) return;
  moveToStopped(entry, composeProject);
  saveState(data);
}

function moveToStopped(entry: ResourceOwnershipEntry, composeProject: string): void {
  entry.composeProjects = entry.composeProjects.filter((p) => p !== composeProject);
  entry.stoppedComposeProjects ??= [];
  addUnique(entry.stoppedComposeProjects, composeProject);
}

/** `stopComposeProject` for each entry that lists the project: none of its containers is up. */
export function stopComposeProjectForAll(composeProject: string): void {
  const data = loadState();
  for (const entry of data.resourceOwnership ?? []) {
    if (entry.composeProjects.includes(composeProject)) moveToStopped(entry, composeProject);
  }
  saveState(data);
}

/** Whether an entry of another plugin lists the compose project as up. */
export function isComposeProjectUpForAnother(pluginId: string, composeProject: string): boolean {
  return getAllEntries().some(
    (entry) => entry.pluginId !== pluginId && entry.composeProjects.includes(composeProject),
  );
}

/**
 * Returns the ledger entry for (pluginId, projectId, benchId), or undefined
 * when none exists. The returned object is the live in-memory copy from this
 * load; treat it as read-only and re-load before mutating.
 */
export function getEntry(
  pluginId: string,
  projectId: string | undefined,
  benchId: number,
): ResourceOwnershipEntry | undefined {
  const data = loadState();
  return (data.resourceOwnership ?? []).find((e) => sameKey(e, pluginId, projectId, benchId));
}

/**
 * Returns every ledger entry, across every project. The primary input to the
 * F1.12 startup sweep, which replays the ledger to reap escaped resources after
 * a host restart. Rows written before #1499 come back without a `projectId`.
 */
export function getAllEntries(): ResourceOwnershipEntry[] {
  const data = loadState();
  return data.resourceOwnership ?? [];
}
