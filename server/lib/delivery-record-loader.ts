// Loads a Spec Bench's delivery record (SB-FR-002, SB-FR-009). The record is
// `delivery-observation.json` in `.specifications/<slug>/` inside the bench
// workspace, where the delivery session that the bench launches runs and writes
// it. The slug is the one of the spec folder the bench focuses on in the project
// checkout, but the record in that checkout folder is never read or written:
// the bench's record lives only in the workspace and goes with it when Clear
// bench or Cleanup & Retry removes it. A record placed in the checkout reaches
// the bench only as a file committed at the commit the worktree starts from,
// which the worktree checks out. The Set up Spec Bench dialog's summary reads
// that committed file, never the working tree, to show what an attached bench
// will join (loadCommittedDeliveryRecord). The spill file of the
// bench's event log sits beside the record and goes with the workspace too. The
// spec's plan, results and lifecycle, which the fold reads for gate state and
// progress, are read from the same workspace (`loadBenchDeliveryVerifyInputs`).
//
// Nothing is cached: every read goes back to the file and checks it against the
// record schema, so a record edited on disk, or read again after a restart, is
// validated again before any view sees it. A record that fails gives one named
// error (see checkDeliveryRecord in @roubo/shared/delivery-bench). Each load
// of a bench's record prunes the bench's control queue against it (SB-FR-037),
// and moves the bench's mode in effect to the mode of the folded record
// (SB-FR-032).
import fs from "node:fs";
import path from "node:path";
import type { Bench } from "@roubo/shared";
import {
  DELIVERY_EVENT_SPILL_FILE,
  DELIVERY_OUTBOX_FILE,
  DELIVERY_RECORD_FILE,
  checkDeliveryRecord,
  selectDeliveryReader,
  type DeliveryRecordCheck,
} from "@roubo/shared/delivery-bench";
import { parseDeliveryV3Record, type DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import type { DeliveryEvent, DeliveryRecord } from "@roubo/shared/delivery-observation-contract";
import type { DeliveryFoldInputs } from "@roubo/shared/delivery-reducer";
import {
  pruneDeliveryControlQueue,
  reconcileDeliveryDecisionMode,
} from "../services/delivery-control-outbox.js";
import { deliveryEventsAfterRecord } from "../services/delivery-event-log.js";
import { runCommand } from "../services/exec.js";
import { broadcastBenchDecisionMode } from "../services/sse.js";
import { MissingPlanError, readPlanAndResults, toGateResults } from "./testbench-store.js";
import { buildPlanLifecycle } from "./plan-lifecycle.js";
import {
  assertRealpathWithin,
  assertSafeIdentifier,
  resolveWithin,
  SPEC_SLUG_RE,
  UnsafePathError,
} from "./safe-path.js";

// A record larger than this is refused unread. The record describes one
// delivery, so a file this size is not one.
export const DELIVERY_RECORD_MAX_BYTES = 8 * 1024 * 1024;

/**
 * The spec folder of a Spec Bench's delivery inside its workspace:
 * `<workspacePath>/.specifications/<slug>`, with the slug of the focused spec
 * folder. Throws UnsafePathError when the slug fails the allowlist or the
 * folder would leave the workspace.
 */
export function deliverySpecFolder(
  bench: Pick<Bench, "workspacePath" | "focusedSpecPath">,
): string {
  const slug = path.basename(bench.focusedSpecPath ?? "");
  assertSafeIdentifier(slug, SPEC_SLUG_RE, "spec slug");
  const folder = resolveWithin(bench.workspacePath, ".specifications", slug);
  assertRealpathWithin(bench.workspacePath, folder, "delivery spec folder");
  return folder;
}

function unsafePath(err: UnsafePathError): DeliveryRecordCheck {
  return {
    ok: false,
    error: {
      code: "DELIVERY_INVALID",
      error: `The delivery record path is unsafe: ${err.message}`,
      errors: [err.message],
    },
  };
}

/**
 * Loads the delivery record of a Spec Bench from its workspace. Given the bench
 * itself, every load that gives a conformant record also prunes the bench's
 * control queue against it (SB-FR-037, see pruneDeliveryControlQueue): each
 * queued control whose effect the record shows leaves the queue, and the bench
 * is saved when the queue changed. Delivery alone never clears a control. The
 * load also sets the bench's `deliveryDecisionMode` to the mode of the record
 * folded with the accepted events above it, saves the bench and broadcasts
 * `bench-decision-mode` when that mode differs (see
 * reconcileDeliveryDecisionMode).
 */
export function loadBenchDeliveryRecord(
  bench: Pick<Bench, "workspacePath" | "focusedSpecPath"> | Bench,
): DeliveryRecordCheck {
  let folder: string;
  try {
    folder = deliverySpecFolder(bench);
  } catch (err) {
    if (err instanceof UnsafePathError) return unsafePath(err);
    throw err;
  }
  const loaded = loadDeliveryRecord(folder);
  if (loaded.ok && isWholeBench(bench)) {
    pruneDeliveryControlQueue(bench, loaded.record);
    reconcileBenchDecisionMode(bench, loaded.record);
  }
  return loaded;
}

// Moves the bench's mode in effect, which the bench card names, to the mode of
// the folded record (SB-FR-032), and tells the clients when it moved.
// A spill file that cannot be read, or whose path leaves the workspace, leaves
// the mode where it is: the load itself does not fail for it, and the route that
// reads the events reports the fault.
function reconcileBenchDecisionMode(bench: Bench, record: DeliveryRecord): void {
  let events: DeliveryEvent[];
  try {
    events = deliveryEventsAfterRecord(
      bench.projectId,
      bench.id,
      record,
      benchDeliveryEventSpillPath(bench),
    );
  } catch {
    return;
  }
  const mode = reconcileDeliveryDecisionMode(bench, record, events);
  if (mode !== undefined) broadcastBenchDecisionMode(bench.projectId, bench.id, mode);
}

// Whether the loader was given the bench itself, whose control queue it
// prunes, and not only the two paths it reads the record from.
function isWholeBench(bench: Pick<Bench, "workspacePath" | "focusedSpecPath">): bench is Bench {
  return "projectId" in bench && "id" in bench;
}

/**
 * The spill file of a Spec Bench's delivery event log: beside the record in
 * the spec folder of the bench workspace, so it goes with the workspace. Throws
 * UnsafePathError when the path would leave the workspace.
 */
export function benchDeliveryEventSpillPath(
  bench: Pick<Bench, "workspacePath" | "focusedSpecPath">,
): string {
  const folder = deliverySpecFolder(bench);
  const spill = resolveWithin(folder, DELIVERY_EVENT_SPILL_FILE);
  assertRealpathWithin(folder, spill, "delivery event spill path");
  return spill;
}

/**
 * The folder of one delivery of a Spec Bench, which holds the files that the
 * kernel keeps for that delivery alone: `delivery/<delivery id>` under the spec
 * folder of the bench workspace. Throws UnsafePathError when the id is not the
 * name of one folder, or when the path would leave the workspace.
 */
export function benchDeliveryFolder(
  bench: Pick<Bench, "workspacePath" | "focusedSpecPath">,
  deliveryId: string,
): string {
  const specFolder = deliverySpecFolder(bench);
  const deliveries = resolveWithin(specFolder, path.dirname(DELIVERY_OUTBOX_FILE));
  assertRealpathWithin(specFolder, deliveries, "delivery folder");
  const folder = resolveWithin(deliveries, deliveryId);
  // The contract lets an id be any text, such as "." or "a/b".
  if (path.basename(folder) !== deliveryId) {
    throw new UnsafePathError(`Invalid delivery id: ${deliveryId}`);
  }
  assertRealpathWithin(deliveries, folder, "delivery folder");
  return folder;
}

/**
 * The delivery tooling's outbox of a Spec Bench's delivery (#1659): the
 * `delivery/outbox.jsonl` under the spec folder of the bench workspace. Throws
 * UnsafePathError when the path would leave the workspace.
 */
export function benchDeliveryOutboxPath(
  bench: Pick<Bench, "workspacePath" | "focusedSpecPath">,
): string {
  const folder = deliverySpecFolder(bench);
  const outbox = resolveWithin(folder, DELIVERY_OUTBOX_FILE);
  assertRealpathWithin(folder, outbox, "delivery outbox path");
  return outbox;
}

/**
 * The spec's plan, recorded results and lifecycle in the bench workspace, as the
 * delivery fold takes them for gate state and progress (SB-FR-011): the
 * `test-cases.json` and `test-results.json` beside the record. The results
 * carry the live plan hash when they are current and a hash that matches
 * nothing when the plan changed since they were written, with the per-case
 * currency for the live plan, so a stale result never counts a case met and a
 * case whose result is current still does (#1407; the gates route threads them
 * the same way). The lifecycle is
 * built as the gates route builds it (`buildPlanLifecycle`), with the spec's own
 * manifest and every referenced spec read from the workspace, so a retired case
 * leaves the gates and the progress totals and a superseded one reads its
 * replacement. It is absent when no plan case carries a lifecycle block. A
 * missing or invalid plan, or an unsafe slug, gives none of them: the fold then
 * reads every gate `stale` and reports no progress totals.
 */
export function loadBenchDeliveryVerifyInputs(
  bench: Pick<Bench, "workspacePath" | "focusedSpecPath">,
): Pick<DeliveryFoldInputs, "plan" | "results" | "lifecycle"> {
  const slug = path.basename(bench.focusedSpecPath ?? "");
  try {
    const loaded = readPlanAndResults(bench.workspacePath, slug);
    const { plan } = loaded;
    const workspace = bench.workspacePath;
    const lifecycle = buildPlanLifecycle(plan, slug, workspace, () => workspace);
    const results = toGateResults(loaded);
    return {
      plan,
      ...(results !== null && { results }),
      ...(lifecycle !== undefined && { lifecycle }),
    };
  } catch (err) {
    if (err instanceof MissingPlanError || err instanceof UnsafePathError) return {};
    throw err;
  }
}

/** The absolute path of the record in a spec folder. */
export function deliveryRecordPath(specFolder: string): string {
  return resolveWithin(specFolder, DELIVERY_RECORD_FILE);
}

export function loadDeliveryRecord(specFolder: string): DeliveryRecordCheck {
  let recordPath: string;
  try {
    recordPath = deliveryRecordPath(specFolder);
    assertRealpathWithin(specFolder, recordPath, "delivery record path");
  } catch (err) {
    if (err instanceof UnsafePathError) return unsafePath(err);
    throw err;
  }

  const stat = fs.statSync(recordPath, { throwIfNoEntry: false });
  if (!stat?.isFile()) {
    return {
      ok: false,
      error: {
        code: "DELIVERY_RECORD_MISSING",
        error: `No delivery record yet: ${DELIVERY_RECORD_FILE} is not in the spec folder of the bench workspace`,
      },
    };
  }
  if (stat.size > DELIVERY_RECORD_MAX_BYTES) return oversizeRecord(stat.size);

  return parseDeliveryRecord(fs.readFileSync(recordPath, "utf8"));
}

/**
 * The contract of a bench's record file, read by its major version before
 * anything else reads the record (DCB-WU-008): `none` when the workspace holds
 * no record, `old` for the old contract, `v3` with the record when it passes
 * the type of contract 3, `unknown` for a major that Roubo does not read, and
 * `invalid` when the record cannot be read, its path is unsafe, it names no
 * version, or it names contract 3 and fails its check. In that last case
 * `version` holds the contract it names, so a caller answers with the error of
 * contract 3 and not with the old reader's version mismatch. Nothing is cached
 * and nothing of the bench changes.
 */
export type BenchDeliveryRecordContract =
  | { reader: "none" }
  | { reader: "old"; version: string }
  | { reader: "v3"; version: string; record: DeliveryV3Record }
  | { reader: "unknown"; found: string }
  | { reader: "invalid"; error: string; version?: string };

export function readBenchDeliveryRecordContract(
  bench: Pick<Bench, "workspacePath" | "focusedSpecPath">,
): BenchDeliveryRecordContract {
  let recordPath: string;
  try {
    const folder = deliverySpecFolder(bench);
    recordPath = deliveryRecordPath(folder);
    assertRealpathWithin(folder, recordPath, "delivery record path");
  } catch (err) {
    if (err instanceof UnsafePathError) {
      return { reader: "invalid", error: `The delivery record path is unsafe: ${err.message}` };
    }
    throw err;
  }
  const stat = fs.statSync(recordPath, { throwIfNoEntry: false });
  if (!stat?.isFile()) return { reader: "none" };
  if (stat.size > DELIVERY_RECORD_MAX_BYTES) {
    return {
      reader: "invalid",
      error: `The delivery record is ${stat.size} bytes, over the ${DELIVERY_RECORD_MAX_BYTES} byte limit`,
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(recordPath, "utf8"));
  } catch (err) {
    return {
      reader: "invalid",
      error: `The delivery record is not valid JSON: ${(err as Error).message}`,
    };
  }
  const selection = selectDeliveryReader(raw);
  if (selection.reader !== "v3") return selection;
  const parsed = parseDeliveryV3Record(raw);
  if (!parsed.ok) {
    return {
      reader: "invalid",
      version: selection.version,
      error: `The delivery record of contract ${selection.version} is invalid: ${parsed.errors[0] ?? "it does not match the contract"}`,
    };
  }
  return { reader: "v3", version: selection.version, record: parsed.data };
}

function oversizeRecord(size: number): DeliveryRecordCheck {
  return {
    ok: false,
    error: {
      code: "DELIVERY_INVALID",
      error: `The delivery record is ${size} bytes, over the ${DELIVERY_RECORD_MAX_BYTES} byte limit`,
      errors: ["the record is too large"],
    },
  };
}

function parseDeliveryRecord(text: string): DeliveryRecordCheck {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return {
      ok: false,
      error: {
        code: "DELIVERY_INVALID",
        error: `The delivery record is not valid JSON: ${(err as Error).message}`,
        errors: ["the record is not valid JSON"],
      },
    };
  }
  return checkDeliveryRecord(raw);
}

const GIT_READ_TIMEOUT_MS = 10_000;

/**
 * Loads the delivery record of the spec `slug` as it is committed at `commit`
 * in the repository at `repoPath`, without touching the working tree: the
 * record that a worktree cut from that commit checks out. The Set up Spec Bench
 * dialog reads it this way to show the delivery that an attached bench will
 * join (see resolveWorktreeStartCommit), so a record that is only in the
 * working tree of the checkout, or a local edit of a committed one, is not
 * what it shows. Throws UnsafePathError when the slug fails the allowlist.
 */
export async function loadCommittedDeliveryRecord(
  repoPath: string,
  commit: string,
  slug: string,
): Promise<DeliveryRecordCheck> {
  const committed = await readCommittedRecord(repoPath, commit, slug);
  if (committed.kind === "missing") {
    return {
      ok: false,
      error: {
        code: "DELIVERY_RECORD_MISSING",
        error: `No delivery record: ${DELIVERY_RECORD_FILE} is not committed in the spec folder at ${commit}`,
      },
    };
  }
  if (committed.kind === "oversize") return oversizeRecord(committed.bytes);
  return parseDeliveryRecord(committed.text);
}

/**
 * The text of the delivery record of the spec `slug` committed at `commit`,
 * whatever its contract, or undefined when none is committed there or it is
 * over DELIVERY_RECORD_MAX_BYTES. A reader of another contract than the old
 * one, such as the v3 record service, reads it this way. Throws
 * UnsafePathError when the slug fails the allowlist.
 */
export async function readCommittedDeliveryRecordText(
  repoPath: string,
  commit: string,
  slug: string,
): Promise<string | undefined> {
  const committed = await readCommittedRecord(repoPath, commit, slug);
  return committed.kind === "text" ? committed.text : undefined;
}

type CommittedRecord =
  { kind: "missing" } | { kind: "oversize"; bytes: number } | { kind: "text"; text: string };

async function readCommittedRecord(
  repoPath: string,
  commit: string,
  slug: string,
): Promise<CommittedRecord> {
  assertSafeIdentifier(slug, SPEC_SLUG_RE, "spec slug");
  // `./` makes the path relative to repoPath, which can be a subdirectory of
  // the repository's top level.
  const object = `${commit}:./.specifications/${slug}/${DELIVERY_RECORD_FILE}`;
  const size = await runCommand(
    "git",
    ["cat-file", "-s", object],
    repoPath,
    undefined,
    GIT_READ_TIMEOUT_MS,
  );
  if (size.code !== 0) return { kind: "missing" };
  const bytes = Number(size.stdout.trim());
  if (bytes > DELIVERY_RECORD_MAX_BYTES) return { kind: "oversize", bytes };
  const blob = await runCommand(
    "git",
    ["cat-file", "blob", object],
    repoPath,
    undefined,
    GIT_READ_TIMEOUT_MS,
  );
  if (blob.code !== 0) return { kind: "missing" };
  return { kind: "text", text: blob.stdout };
}
