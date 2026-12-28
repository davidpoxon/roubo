// Finds and reads a Spec Bench's delivery record (SB-FR-002, SB-FR-009). The
// record is `delivery-observation.json` in `.specifications/<slug>/` inside the
// bench workspace, where the delivery session that the bench launches runs and
// writes it. The slug is the one of the spec folder the bench focuses on in the
// project checkout, but the record in that checkout folder is never read or
// written: the bench's record lives only in the workspace and goes with it when
// Clear bench or Cleanup & Retry removes it. A record placed in the checkout
// reaches the bench only as a file committed at the commit the worktree starts
// from, which the worktree checks out. The Set up Spec Bench dialog's summary
// reads that committed file, never the working tree, to show what an attached
// bench will join (readCommittedDeliveryRecordText).
import fs from "node:fs";
import path from "node:path";
import type { Bench } from "@roubo/shared";
import { DELIVERY_RECORD_FILE, selectDeliveryReader } from "@roubo/shared/delivery-bench";
import { parseDeliveryV3Record, type DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { runCommand } from "../services/exec.js";
import {
  assertRealpathWithin,
  assertSafeIdentifier,
  resolveWithin,
  SPEC_SLUG_RE,
  UnsafePathError,
} from "./safe-path.js";

// The folder below the spec folder that holds one folder for each delivery.
const DELIVERIES_FOLDER = "delivery";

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
  const deliveries = resolveWithin(specFolder, DELIVERIES_FOLDER);
  assertRealpathWithin(specFolder, deliveries, "delivery folder");
  const folder = resolveWithin(deliveries, deliveryId);
  // The contract lets an id be any text, such as "." or "a/b".
  if (path.basename(folder) !== deliveryId) {
    throw new UnsafePathError(`Invalid delivery id: ${deliveryId}`);
  }
  assertRealpathWithin(deliveries, folder, "delivery folder");
  return folder;
}

/** The absolute path of the record in a spec folder. */
export function deliveryRecordPath(specFolder: string): string {
  return resolveWithin(specFolder, DELIVERY_RECORD_FILE);
}

/**
 * The contract of a bench's record file, read by its major version before
 * anything else reads the record (DCB-WU-008): `none` when the workspace holds
 * no record or one of the retired major (see selectDeliveryReader), `v3` with
 * the record when it passes the type of contract 3, `unknown` for a major that Roubo does not read, and
 * `invalid` when the record cannot be read, its path is unsafe, it names no
 * version, or it names contract 3 and fails its check. In that last case
 * `version` holds the contract it names. Nothing is cached
 * and nothing of the bench changes.
 */
export type BenchDeliveryRecordContract =
  | { reader: "none" }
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

const GIT_READ_TIMEOUT_MS = 10_000;

/**
 * The text of the delivery record of the spec `slug` as it is committed at
 * `commit` in the repository at `repoPath`, or undefined when none is committed
 * there or it is over DELIVERY_RECORD_MAX_BYTES. It is the record that a
 * worktree cut from that commit checks out, so the Set up Spec Bench dialog
 * shows the delivery that an attached bench will join (see
 * resolveWorktreeStartCommit). A record that is only in the working tree of the
 * checkout, or a local edit of a committed one, is not what it gives. Throws
 * UnsafePathError when the slug fails the allowlist.
 */
export async function readCommittedDeliveryRecordText(
  repoPath: string,
  commit: string,
  slug: string,
): Promise<string | undefined> {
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
  if (size.code !== 0 || Number(size.stdout.trim()) > DELIVERY_RECORD_MAX_BYTES) return undefined;
  const blob = await runCommand(
    "git",
    ["cat-file", "blob", object],
    repoPath,
    undefined,
    GIT_READ_TIMEOUT_MS,
  );
  return blob.code === 0 ? blob.stdout : undefined;
}
