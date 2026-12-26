// The record service of a Spec Bench's delivery (DCB-FR-002, DCB-FR-003,
// DCB-FR-010, DCB-NFR-006): it reads the record file in the bench workspace,
// selects its reader by the major version, checks a record of contract 3, and
// gives the view that GET .../delivery/view answers (see
// @roubo/shared/delivery-v3/view).
//
// Each fact of a v3 view comes from the record file. The service reads no
// event for it.
//
// The last good view. The kernel writes the record file in place, so a read
// can find it half written. A record that cannot be read (it is not JSON,
// names no version, fails the v3 type, or its stat or read fails for another
// cause than a missing file) then keeps the last good view of the
// bench, a v3 view or the old one, and the next poll reads the file again.
// Once the record has stayed unreadable for READ_ERROR_GRACE_MS, the view is
// the read error. A record of another contract (the old one, or a major Roubo
// does not read) changes the reader at once: the view shows nothing of the
// earlier delivery. A record path that is unsafe, such as a symlink out of the
// spec folder, gives the read error at once, with no grace.
//
// The watch. A record can change with no event (a beat of the host moves
// `host.run_seen_at` only), so the service polls the record file of each
// watched bench every POLL_INTERVAL_MS: one stat of its time, its size and its
// inode. Only a changed stat, or a bench whose record is unreadable, reads the
// file. A changed outcome sends the delivery frame with `change: "record"`,
// and the client reads `view` again. A bench is watched while a client has
// read its view within WATCH_IDLE_MS and the notification stream has a
// connected client; the client reads the view on an interval shorter than
// that, so an open page of a Spec Bench keeps its bench watched.
//
// A GET of the view reuses the last read while the stat of the file is the
// same, so a read costs one stat until the file changes. A GET that finds a
// change before the poll does sends the frame itself, so each other client of
// the bench hears of the change as soon.
import fs from "node:fs";
import type { Bench } from "@roubo/shared";
import { selectDeliveryReader, summarizeV3SpecDelivery } from "@roubo/shared/delivery-bench";
import type { SpecBenchSpecDelivery } from "@roubo/shared/delivery-bench";
import { parseDeliveryV3Record, type DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import {
  DELIVERY_READ_MAJORS,
  type DeliveryV3SessionView,
  type DeliveryView,
  type DeliveryViewError,
} from "@roubo/shared/delivery-v3/view";
import {
  DELIVERY_RECORD_MAX_BYTES,
  deliveryRecordPath,
  deliverySpecFolder,
  readCommittedDeliveryRecordText,
} from "../../lib/delivery-record-loader.js";
import { forgeOriginOf } from "@roubo/shared/project-repo";
import { UnsafePathError, assertRealpathWithin } from "../../lib/safe-path.js";
import * as projectRegistry from "../project-registry.js";
import { broadcastDeliveryFrame, getClientCount } from "../sse.js";
import { getSession, getSessionAttention } from "../terminal.js";
import { pendingV3Controls, v3ControlHistory } from "./control-store.js";

export const POLL_INTERVAL_MS = 1_000;
export const READ_ERROR_GRACE_MS = 10_000;
export const WATCH_IDLE_MS = 15_000;

// The outcome of one read of the record file, before the grace of a last good
// record applies.
type RecordRead =
  | { kind: "none" }
  | { kind: "old" }
  | { kind: "unknown"; found: string }
  // `unsafe`: the path is unsafe, and no last good view stays.
  | { kind: "unreadable"; error: DeliveryViewError; unsafe?: true }
  | { kind: "v3"; record: DeliveryV3Record };

interface BenchRecordState {
  projectId: string;
  benchId: number;
  specFolder: string | undefined;
  recordPath: string | undefined;
  // The stat of the file at the last read, or "none" when it was missing.
  signature: string | undefined;
  read: RecordRead | undefined;
  // The last v3 record that could be read, whether the last record that
  // could be read was of the old contract, and when the reads began to fail.
  lastGood: DeliveryV3Record | undefined;
  lastOld: boolean;
  failingSince: number | undefined;
  // The view kind the clients were last told of: a change sends a frame.
  told: string | undefined;
  // When a client last read the view of the bench.
  readAt: number;
}

const states = new Map<string, BenchRecordState>();
let timer: NodeJS.Timeout | undefined;

// What the service did, for the figures of DCB-NFR-006: the polls of the
// watch, the stats of a record file and its reads.
const counters = { polls: 0, stats: 0, reads: 0 };

export function recordServiceCounters(): Readonly<typeof counters> {
  return { ...counters };
}

function keyOf(projectId: string, benchId: number): string {
  return `${projectId}\u0000${benchId}`;
}

function stateOf(bench: Pick<Bench, "projectId" | "id">): BenchRecordState {
  const key = keyOf(bench.projectId, bench.id);
  let state = states.get(key);
  if (state === undefined) {
    state = {
      projectId: bench.projectId,
      benchId: bench.id,
      specFolder: undefined,
      recordPath: undefined,
      signature: undefined,
      read: undefined,
      lastGood: undefined,
      lastOld: false,
      failingSince: undefined,
      told: undefined,
      readAt: 0,
    };
    states.set(key, state);
  }
  return state;
}

function unsafe(err: UnsafePathError): RecordRead {
  return {
    kind: "unreadable",
    error: { error: `The delivery record path is unsafe: ${err.message}`, errors: [err.message] },
    unsafe: true,
  };
}

function signatureOf(recordPath: string): string {
  counters.stats += 1;
  const stat = fs.statSync(recordPath, { throwIfNoEntry: false, bigint: true });
  if (!stat?.isFile()) return "none";
  return `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

/** Reads a record from its text, by the reader its major version selects. */
export function readDeliveryRecordText(text: string): RecordRead {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return {
      kind: "unreadable",
      error: {
        error: `The delivery record is not valid JSON: ${(err as Error).message}`,
        errors: ["the record is not valid JSON"],
      },
    };
  }
  const selection = selectDeliveryReader(raw);
  switch (selection.reader) {
    case "old":
      return { kind: "old" };
    case "unknown":
      return { kind: "unknown", found: selection.found };
    case "invalid":
      return { kind: "unreadable", error: { error: selection.error, errors: [selection.error] } };
    case "v3": {
      const parsed = parseDeliveryV3Record(raw);
      if (parsed.ok) return { kind: "v3", record: parsed.data };
      return {
        kind: "unreadable",
        error: {
          error: `The delivery record of contract ${selection.version} is invalid: ${parsed.errors[0] ?? "it does not match the contract"}`,
          errors: parsed.errors,
        },
      };
    }
  }
}

function readFile(specFolder: string, recordPath: string, signature: string): RecordRead {
  if (signature === "none") return { kind: "none" };
  counters.reads += 1;
  let text: string;
  try {
    // The stat follows a symlink, so the check comes before each read.
    assertRealpathWithin(specFolder, recordPath, "delivery record path");
    const stat = fs.statSync(recordPath);
    if (stat.size > DELIVERY_RECORD_MAX_BYTES) {
      return {
        kind: "unreadable",
        error: {
          error: `The delivery record is ${stat.size} bytes, over the ${DELIVERY_RECORD_MAX_BYTES} byte limit`,
          errors: ["the record is too large"],
        },
      };
    }
    text = fs.readFileSync(recordPath, "utf8");
  } catch (err) {
    if (err instanceof UnsafePathError) return unsafe(err);
    // The file went between the stat and the read.
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { kind: "none" };
    throw err;
  }
  return readDeliveryRecordText(text);
}

// Reads the bench's record file again when its stat changed, or while its
// record is unreadable, and moves the last good record and the grace.
//
// A stat or a read that fails for another cause than a missing file, such as
// EACCES on the spec folder or ELOOP on a link loop, makes the record
// unreadable: the last good view stays for the grace, and the next poll tries
// again. It never throws, so one bench cannot stop the poll of the others.
function refresh(state: BenchRecordState, now: number): void {
  if (state.specFolder === undefined || state.recordPath === undefined) return;
  let signature: string;
  let read: RecordRead;
  try {
    signature = signatureOf(state.recordPath);
    const failing = state.read?.kind === "unreadable";
    if (signature === state.signature && state.read !== undefined && !failing) return;
    read = readFile(state.specFolder, state.recordPath, signature);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    state.signature = undefined;
    settle(
      state,
      {
        kind: "unreadable",
        error: { error: `The delivery record cannot be read: ${message}`, errors: [message] },
      },
      now,
    );
    return;
  }
  state.signature = signature;
  settle(state, read, now);
}

// Takes a read into the state: the last good record and the grace.
function settle(state: BenchRecordState, read: RecordRead, now: number): void {
  state.read = read;
  if (read.kind === "v3") {
    state.lastGood = read.record;
    state.lastOld = false;
    state.failingSince = undefined;
  } else if (read.kind === "old") {
    state.lastGood = undefined;
    state.lastOld = true;
    state.failingSince = undefined;
  } else if (read.kind === "unreadable" && read.unsafe !== true) {
    state.failingSince ??= now;
  } else {
    // No record, a major Roubo does not read, or an unsafe path: nothing of
    // the earlier delivery stays.
    state.lastGood = undefined;
    state.lastOld = false;
    state.failingSince = undefined;
  }
}

function sessionOf(bench: Pick<Bench, "deliverySessionId">): DeliveryV3SessionView {
  const id = bench.deliverySessionId ?? null;
  if (id === null) return { id: null, state: "none", attention: null };
  const session = getSession(id);
  if (session?.status !== "live") return { id, state: "ended", attention: null };
  // What the session asks of the operator, from the type of its last waiting
  // notification (DCB-FR-054).
  return { id, state: "live", attention: getSessionAttention(id) };
}

// The view of the bench from its state at `now`, without reading anything.
function viewOf(
  state: BenchRecordState,
  bench: Pick<Bench, "projectId" | "deliverySessionId" | "deliveryV3Controls">,
  now: number,
): DeliveryView {
  const read = state.read ?? { kind: "none" };
  switch (read.kind) {
    case "none":
      return { contract: "none" };
    case "old":
      return { contract: "old" };
    case "unknown":
      return { contract: "unknown", found: read.found, supported: [...DELIVERY_READ_MAJORS] };
    case "v3":
      return v3View(read.record, bench, now);
    case "unreadable": {
      const failingFor = now - (state.failingSince ?? now);
      if (read.unsafe !== true && failingFor < READ_ERROR_GRACE_MS) {
        if (state.lastGood !== undefined) return v3View(state.lastGood, bench, now);
        if (state.lastOld) return { contract: "old" };
      }
      return { contract: "invalid", error: read.error };
    }
  }
}

function v3View(
  record: DeliveryV3Record,
  bench: Pick<Bench, "projectId" | "deliverySessionId" | "deliveryV3Controls">,
  now: number,
): DeliveryView {
  return {
    contract: "v3",
    now: new Date(now).toISOString(),
    record,
    // The controls of the v3 control store that the kernel has not handled
    // yet (see control-store.ts).
    controls: pendingV3Controls(bench, record),
    // The last controls that the bench wrote, handled or not (DCB-WU-012).
    history: v3ControlHistory(bench, record),
    session: sessionOf(bench),
    // The forge origin comes from `project.repo` of the project, not from
    // the record (DCB-WU-029).
    forgeOrigin: forgeOriginOf(projectRegistry.getProject(bench.projectId)?.config?.project.repo),
  };
}

// What a client is told of: the kind of the view, and for a v3 view the
// stat of the record it came from.
function toldOf(state: BenchRecordState, view: DeliveryView): string {
  return view.contract === "v3" && state.read?.kind === "v3"
    ? `v3:${state.signature ?? ""}`
    : view.contract;
}

// Sends the record frame when the view changed since the clients were last
// told of it. The first read of a bench sends none: no client held a view.
function tell(state: BenchRecordState, view: DeliveryView): void {
  const told = toldOf(state, view);
  if (told === state.told) return;
  const first = state.told === undefined;
  state.told = told;
  if (first) return;
  const seq = view.contract === "v3" ? view.record.seq : 0;
  broadcastDeliveryFrame(state.projectId, state.benchId, seq, "record");
}

/**
 * The view of a Spec Bench's delivery. The read also watches the bench for
 * WATCH_IDLE_MS, so a change of its record reaches the clients as a frame.
 */
export function readBenchDeliveryView(
  bench: Pick<
    Bench,
    | "projectId"
    | "id"
    | "workspacePath"
    | "focusedSpecPath"
    | "deliverySessionId"
    | "deliveryV3Controls"
  >,
  now: number = Date.now(),
): DeliveryView {
  const state = stateOf(bench);
  state.readAt = now;
  try {
    state.specFolder = deliverySpecFolder(bench);
    state.recordPath = deliveryRecordPath(state.specFolder);
  } catch (err) {
    if (!(err instanceof UnsafePathError)) throw err;
    state.specFolder = undefined;
    state.recordPath = undefined;
    state.signature = undefined;
    settle(state, unsafe(err), now);
  }
  refresh(state, now);
  const view = viewOf(state, bench, now);
  tell(state, view);
  ensureWatch();
  return view;
}

/**
 * The delivery id of the bench's v3 record, or undefined with no readable v3
 * record. Unlike readBenchDeliveryView it watches nothing, tells no client
 * and keeps no state: each call reads the record file once, so the answer is
 * never older than the file, whether or not a client views the bench.
 */
export function peekBenchV3DeliveryId(
  bench: Pick<Bench, "workspacePath" | "focusedSpecPath">,
): string | undefined {
  try {
    const specFolder = deliverySpecFolder(bench);
    const recordPath = deliveryRecordPath(specFolder);
    const read = readFile(specFolder, recordPath, signatureOf(recordPath));
    return read.kind === "v3" ? read.record.delivery_id : undefined;
  } catch {
    return undefined;
  }
}

// The last good v3 record of each bench that the kernel's control read peeked,
// with its record path and when its reads began to fail. It is apart from the
// state of a view, so a peek keeps no bench watched.
const peeks = new Map<
  string,
  { recordPath: string; record: DeliveryV3Record; failingSince: number | undefined }
>();

/**
 * The v3 record of the bench, or undefined for a record of another contract,
 * no record or an unsafe path. Like peekBenchV3DeliveryId it watches nothing
 * and tells no client, so a read of the kernel never keeps a bench watched
 * that no client views. The kernel writes the file in place: a record that
 * cannot be read gives the last record that a peek of the same path read, for
 * READ_ERROR_GRACE_MS from the first failed read, as the view does.
 */
export function peekBenchV3Record(
  bench: Pick<Bench, "projectId" | "id" | "workspacePath" | "focusedSpecPath">,
  now: number = Date.now(),
): DeliveryV3Record | undefined {
  const key = keyOf(bench.projectId, bench.id);
  let specFolder: string;
  let recordPath: string;
  try {
    specFolder = deliverySpecFolder(bench);
    recordPath = deliveryRecordPath(specFolder);
  } catch {
    peeks.delete(key);
    return undefined;
  }
  let read: RecordRead;
  try {
    read = readFile(specFolder, recordPath, signatureOf(recordPath));
  } catch (err) {
    read =
      err instanceof UnsafePathError
        ? unsafe(err)
        : { kind: "unreadable", error: { error: String(err), errors: [String(err)] } };
  }
  if (read.kind === "v3") {
    peeks.set(key, { recordPath, record: read.record, failingSince: undefined });
    return read.record;
  }
  const last = peeks.get(key);
  if (read.kind === "unreadable" && read.unsafe !== true && last?.recordPath === recordPath) {
    last.failingSince ??= now;
    if (now - last.failingSince < READ_ERROR_GRACE_MS) return last.record;
  }
  peeks.delete(key);
  return undefined;
}

// One poll of each watched bench.
export function pollWatchedBenches(now: number = Date.now()): void {
  counters.polls += 1;
  for (const [key, state] of states) {
    if (now - state.readAt > WATCH_IDLE_MS) {
      states.delete(key);
      continue;
    }
    if (state.recordPath === undefined) continue;
    // Each bench on its own: a fault of one bench never stops the others.
    try {
      refresh(state, now);
      tell(state, viewOf(state, { projectId: state.projectId, deliverySessionId: undefined }, now));
    } catch (err) {
      // A constant format string: the project id comes from a request.
      console.error(
        "[delivery-v3] record poll of bench %s of project %s failed:",
        String(state.benchId),
        state.projectId,
        err,
      );
    }
  }
  if (states.size === 0) stopWatch();
}

function ensureWatch(): void {
  if (timer !== undefined) return;
  timer = setInterval(() => {
    // With no connected client, no frame would reach anyone.
    if (getClientCount() === 0) return;
    try {
      pollWatchedBenches();
    } catch (err) {
      console.error("[delivery-v3] record poll failed:", err);
    }
  }, POLL_INTERVAL_MS);
  timer.unref();
}

function stopWatch(): void {
  if (timer === undefined) return;
  clearInterval(timer);
  timer = undefined;
}

/** Stops watching the bench, as when it goes. */
export function forgetBenchDeliveryRecord(projectId: string, benchId: number): void {
  states.delete(keyOf(projectId, benchId));
  peeks.delete(keyOf(projectId, benchId));
  if (states.size === 0) stopWatch();
}

/** Stops the watch of every bench, as at server shutdown. */
export function stopDeliveryRecordWatch(): void {
  states.clear();
  stopWatch();
}

export function _resetRecordServiceForTest(): void {
  stopDeliveryRecordWatch();
  peeks.clear();
  counters.polls = 0;
  counters.stats = 0;
  counters.reads = 0;
}

/** The phases of a delivery of contract 3 that is no longer live. */
const ENDED_V3_PHASES: ReadonlySet<DeliveryV3Record["phase"]> = new Set(["wound_down", "complete"]);

/**
 * Whether `sessionId` hosts a live delivery of contract 3 on the bench
 * (DCB-FR-055): it is the delivery session of the bench, and the record file
 * in the bench workspace is of contract 3 with a phase that is not
 * `wound_down` or `complete`. The terminal service asks it for a waiting
 * notification and a quiet terminal, both rare, so it reads the file each
 * time and keeps nothing. A record that cannot be read gives false, so the
 * session keeps the alerts of today.
 */
export function isLiveV3DeliveryHost(
  bench: Pick<Bench, "workspacePath" | "focusedSpecPath" | "deliverySessionId">,
  sessionId: string,
): boolean {
  if (bench.deliverySessionId !== sessionId) return false;
  try {
    const specFolder = deliverySpecFolder(bench);
    const recordPath = deliveryRecordPath(specFolder);
    const read = readFile(specFolder, recordPath, signatureOf(recordPath));
    return read.kind === "v3" && !ENDED_V3_PHASES.has(read.record.phase);
  } catch {
    return false;
  }
}

/**
 * The set-up summary's `delivery` of a record of contract 3 committed at
 * `commit`, or undefined when the committed record is none, of another
 * contract, or unreadable.
 */
export async function committedV3SpecDelivery(
  repoPath: string,
  commit: string,
  slug: string,
): Promise<SpecBenchSpecDelivery | undefined> {
  const text = await readCommittedDeliveryRecordText(repoPath, commit, slug);
  if (text === undefined) return undefined;
  const read = readDeliveryRecordText(text);
  return read.kind === "v3" ? summarizeV3SpecDelivery(read.record) : undefined;
}
