// What a Spec Bench and its delivery session share (SB-FR-002, SB-FR-003,
// SB-FR-009): the launch descriptor the bench hands the session, the routes the
// descriptor names, the frame the notification stream carries for an accepted
// batch of delivery events, the named errors of the event ingest (SB-FR-007),
// and the version selector of the record (DCB-FR-001). The record, the events
// and the controls are those of ./delivery-v3/contract.ts.
//
// Agent-agnostic by construction (SB-NFR-001). The descriptor is data: two URLs,
// a token, an optional resume argument and an optional decision mode. It names
// no agent, no model and no command line; the agent launch executor decides how
// the data reaches the session it starts.

import { DELIVERY_V3_MAJOR, contractMajorOf, type DeliveryV3Record } from "./delivery-v3/contract";
import type { SpecBenchDecisionMode } from "./types";

// ── Routes ──
//
// The operator's delivery routes of a bench hang off one base path:
//
//   GET  <base>/view     the view of the record (see delivery-v3/view.ts)
//   POST <base>/launch   launch a launch-mode bench's session again while it has no record
//   POST <base>/resume   launch the session again with the record's resume argument
//
// The delivery session's own routes sit beside the other hook endpoints, under
// /api/hooks, and name the bench in their query (`projectId`, `benchId`); the
// session presents its delivery token as a bearer token on each:
//
//   POST <events>        one event envelope or a batch of them (SB-FR-007)
//   GET <controls>       the controls the session reads, above `after`
//                        (SB-FR-014), held up to `wait` ms for the next
//                        control when none is there yet (SB-FR-041)
export const DELIVERY_EVENT_HOOK_PATH = "/api/hooks/delivery-event";
export const DELIVERY_CONTROLS_HOOK_PATH = "/api/hooks/delivery-controls";
// The longest `wait` a control read takes, in ms. It stays under Node's default
// request timeouts, so a held read never meets one.
export const DELIVERY_CONTROL_WAIT_MAX_MS = 25_000;

export interface DeliveryRoutePaths {
  base: string;
  events: string;
  controls: string;
  launch: string;
  resume: string;
}

export function deliveryRoutePaths(projectId: string, benchId: number): DeliveryRoutePaths {
  const base = `/api/projects/${encodeURIComponent(projectId)}/benches/${benchId}/delivery`;
  const bench = new URLSearchParams({ projectId, benchId: String(benchId) }).toString();
  return {
    base,
    events: `${DELIVERY_EVENT_HOOK_PATH}?${bench}`,
    controls: `${DELIVERY_CONTROLS_HOOK_PATH}?${bench}`,
    launch: `${base}/launch`,
    resume: `${base}/resume`,
  };
}

// ── Stream frame ──
//
// The frame GET /api/notifications/stream carries for a bench's delivery. It
// carries no data of the delivery: the client reads its queries of the bench
// again.
//
// `change: "events"` is sent each time the server accepts a batch of events,
// with the accepted seq after the batch.
//
// `change: "record"` is sent when the record file of the bench changed, or its
// read changed from good to bad or back (DCB-FR-003), with the `seq` of the
// record, or 0 with no record that can be read.
export type DeliveryStreamChange = "events" | "record";

export interface DeliveryStreamFrame {
  type: "delivery";
  projectId: string;
  benchId: number;
  change: DeliveryStreamChange;
  seq: number;
}

// ── Spec summary (SB-FR-001) ──
//
// The body of GET /api/projects/:projectId/specbench/specs/:slug/summary: what
// the Set up Spec Bench dialog shows of a spec before the bench is created.
// `units` counts the spec's work units that deliver code (every kind but
// `verify`), and `gates` counts its verify gates, both from the spec's
// `work-units.json` in the project checkout. A spec with no `work-units.json`
// answers 0 and 0.
//
// `delivery` is present only when a conformant delivery record of the spec is
// committed at the commit that a bench created now would start its worktree
// from (the default branch or the checkout's HEAD, as the project's worktree
// source settings say): a delivery started elsewhere, the record an attached
// bench's worktree checks out and joins (SB-FR-003). A record that is only in
// the working tree of the checkout, or a local edit of a committed one, is not
// what the bench sees, so it is not what the summary names. It names the
// record's progress (its units done, of all its units) and its lifecycle state,
// read for the dialog only.
export interface SpecBenchSpecDelivery {
  deliveryId: string;
  lifecycleState: string;
  unitsDone: number;
  units: number;
}

/**
 * The summary's `delivery` of a record: its phase stands for the
 * lifecycle state, and a unit is done once its status is `done` or `merged`.
 */
export function summarizeV3SpecDelivery(record: DeliveryV3Record): SpecBenchSpecDelivery {
  return {
    deliveryId: record.delivery_id,
    lifecycleState: record.phase,
    unitsDone: record.units.filter((unit) => unit.status === "done" || unit.status === "merged")
      .length,
    units: record.units.length,
  };
}

export interface SpecBenchSpecSummary {
  slug: string;
  units: number;
  gates: number;
  delivery?: SpecBenchSpecDelivery;
}

// ── Event ingest ──

// The most events that one batch may carry. The event route reads its body with
// a parser of its own, whose limit is set so a full batch fits; the server's
// global 210 KB body limit would refuse one.
export const DELIVERY_EVENT_LOG_MAX = 1_000;

// ── Launch descriptor ──
//
// The data the main delivery session starts with. `resume` is present only when
// the session continues a delivery the bench already holds a record for: it is
// the record's `delivery_id`. `decisionMode` is present only on a fresh launch
// of a launch-mode bench: the decision mode chosen at set-up (SB-FR-031). A
// resume carries none, because the record holds the mode.
export interface DeliveryLaunchDescriptor {
  eventUrl: string;
  controlsUrl: string;
  token: string;
  resume?: string;
  decisionMode?: SpecBenchDecisionMode;
}

export interface DeliveryLaunchInput {
  // The server origin the session reaches the bench at, e.g. http://localhost:3335.
  origin: string;
  projectId: string;
  benchId: number;
  // The plain token, minted for this launch. Only its hash is stored.
  token: string;
  resume?: string;
  decisionMode?: SpecBenchDecisionMode;
}

// Builds the descriptor. Each optional field is copied only when the input
// carries it, so a field the set-up dialog adds later joins the same way and a
// descriptor without it carries no key for it at all.
export function buildDeliveryLaunchDescriptor(
  input: DeliveryLaunchInput,
): DeliveryLaunchDescriptor {
  const origin = input.origin.replace(/\/+$/, "");
  const paths = deliveryRoutePaths(input.projectId, input.benchId);
  return {
    eventUrl: `${origin}${paths.events}`,
    controlsUrl: `${origin}${paths.controls}`,
    token: input.token,
    ...(input.resume !== undefined && { resume: input.resume }),
    ...(input.decisionMode !== undefined && { decisionMode: input.decisionMode }),
  };
}

// ── Record file ──

// The record's file name inside the spec folder `.specifications/<slug>/` of the
// bench workspace.
export const DELIVERY_RECORD_FILE = "delivery-observation.json";

// ── Version selector (DCB-FR-001) ──
//
// One function reads the major version of a record and selects its reader. A
// record of contract 3 names its version in `contract`. A record of major 1
// names it in `schemaVersion` and in the version path of its `$schema`.
//
//   v3       major 3
//   none     major 1. The kernel that wrote it is gone, so no session can
//            continue its delivery: the bench is one with no delivery, and a new
//            delivery writes its own record in the same file
//   unknown  any other major (`found` is the version the record names)
//   invalid  no readable version, or not a JSON object
const RETIRED_RECORD_MAJOR = 1;

export type DeliveryReaderSelection =
  | { reader: "v3"; version: string }
  | { reader: "none" }
  | { reader: "unknown"; found: string }
  | { reader: "invalid"; error: string };

/** The reader of a parsed delivery record, by its major version. */
export function selectDeliveryReader(raw: unknown): DeliveryReaderSelection {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { reader: "invalid", error: "The delivery record must be a JSON object" };
  }
  const document = raw as Record<string, unknown>;
  const schemaId = typeof document.$schema === "string" ? document.$schema : undefined;
  const idVersion = schemaId && /\/v(\d+\.\d+\.\d+)\.json$/.exec(schemaId)?.[1];
  const named = [document.contract, document.schemaVersion, idVersion].find(
    (value): value is string => typeof value === "string" && contractMajorOf(value) !== undefined,
  );
  if (named === undefined) {
    return { reader: "invalid", error: "The delivery record names no contract version" };
  }
  const major = contractMajorOf(named);
  if (major === DELIVERY_V3_MAJOR) return { reader: "v3", version: named };
  if (major === RETIRED_RECORD_MAJOR) return { reader: "none" };
  return { reader: "unknown", found: named };
}
