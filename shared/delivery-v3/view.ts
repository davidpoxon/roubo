// The view of a bench's delivery (DCB-FR-002, DCB-FR-007): the body of
// GET /api/projects/:projectId/benches/:id/delivery/view, and the models the
// v3 Delivery tab draws from it.
//
// The view names the reader of the record in the bench workspace:
//
//   {contract: "none"}       no record file: the tab offers the set-up
//   {contract: "old"}        a record of the old contract (major 1): the old
//                            tab reads it through its own routes, as today
//   {contract: "unknown", found, supported}
//                            a record of a major that Roubo does not read: the
//                            tab names it and shows no data and no control
//   {contract: "invalid", error}
//                            a record with no readable version, or a v3 record
//                            that stayed unreadable past the grace time
//   {contract: "v3", now, record, controls, history, session}
//                            a record of contract 3: each fact of the view
//                            comes from the record file, never from an event
//
// The `controls` of a v3 view come from the v3 control store of the bench
// (DCB-WU-009): the controls that the kernel has not handled yet. The
// `history` comes from the same store (DCB-WU-012): the last controls that the
// bench wrote for the delivery, handled or not, so the state of a control
// (sent, applied or refused) stays the same after a reload of the page.

import type { DeliveryV3Control, DeliveryV3Phase, DeliveryV3Record } from "./contract";

/** The major versions of the record that this Roubo reads, oldest first. */
export const DELIVERY_READ_MAJORS = [1, 3] as const;

export interface DeliveryViewError {
  error: string;
  // Each problem found, as `path: message` lines.
  errors?: string[];
}

/**
 * The main delivery session of the bench, as the server knows it. `id` is the
 * terminal session the bench recorded, or null when it recorded none. `state`
 * is `live` while that session runs, `ended` once it ended or is gone, and
 * `none` with no recorded session. `attention` is what the session asks of
 * the operator, or null when nothing is known.
 */
export interface DeliveryV3SessionView {
  id: string | null;
  state: "live" | "ended" | "none";
  attention: { kind: "asks" | "idle"; since: string } | null;
}

/**
 * The controls that the bench wrote for the delivery of the record and that
 * the kernel has not handled yet (above `controls.handled_seq`), in the order
 * of their `control_seq`.
 */
export type DeliveryV3ViewControls = DeliveryV3Control[];

/**
 * The most controls that the history of a view holds: the last ones that the
 * bench wrote for the delivery of the record.
 */
export const DELIVERY_V3_HISTORY_MAX = 50;

export interface DeliveryV3View {
  contract: "v3";
  // The server time of the read, ISO 8601: the base of each age in the view.
  now: string;
  record: DeliveryV3Record;
  controls: DeliveryV3ViewControls;
  // The last controls that the bench wrote for the delivery of the record,
  // handled or not, up to DELIVERY_V3_HISTORY_MAX, in the order of their
  // `control_seq`. It holds each control of `controls` too.
  history: DeliveryV3ViewControls;
  session: DeliveryV3SessionView;
}

export type DeliveryView =
  | { contract: "none" }
  | { contract: "old" }
  | { contract: "unknown"; found: string; supported: number[] }
  | { contract: "invalid"; error: DeliveryViewError }
  | DeliveryV3View;

export type DeliveryViewContract = DeliveryView["contract"];

// ── The header (DCB-FR-007) ──

export type DeliveryV3PhaseTone = "active" | "preparing" | "idle";

const PHASE_TONE: Record<DeliveryV3Phase, DeliveryV3PhaseTone> = {
  planning: "preparing",
  awaiting_confirmation: "preparing",
  running: "active",
  paused: "idle",
  winding_down: "preparing",
  wound_down: "idle",
  verifying: "active",
  awaiting_approval: "preparing",
  complete: "idle",
};

/** A phase in words: `awaiting_confirmation` reads `awaiting confirmation`. */
export function phaseLabel(phase: string): string {
  return phase.replaceAll("_", " ");
}

export function phaseTone(phase: DeliveryV3Phase): DeliveryV3PhaseTone {
  return PHASE_TONE[phase];
}

/**
 * The open layers of the record in words: `4 of 5 open · 2 ready`. With an
 * open cap of 0 the record sets no cap, so the text is `4 open · 2 ready`.
 */
export function openLayersText(open: DeliveryV3Record["open"]): string {
  const count = open.cap > 0 ? `${open.count} of ${open.cap} open` : `${open.count} open`;
  return `${count} · ${open.ready_units.length} ready`;
}

export interface DeliveryV3HeaderModel {
  slug: string;
  phase: DeliveryV3Phase;
  phaseLabel: string;
  tone: DeliveryV3PhaseTone;
  openCount: number;
  openCap: number;
  readyCount: number;
  openText: string;
  mode: DeliveryV3Record["mode"];
}

export function selectV3Header(record: DeliveryV3Record): DeliveryV3HeaderModel {
  return {
    slug: record.spec_slug,
    phase: record.phase,
    phaseLabel: phaseLabel(record.phase),
    tone: phaseTone(record.phase),
    openCount: record.open.count,
    openCap: record.open.cap,
    readyCount: record.open.ready_units.length,
    openText: openLayersText(record.open),
    mode: record.mode,
  };
}

/** The message of a record of a major that Roubo does not read (DCB-TC-005). */
export function unknownVersionText(supported: readonly number[]): string {
  const majors =
    supported.length <= 1
      ? supported.join("")
      : `${supported.slice(0, -1).join(", ")} and ${supported.at(-1)}`;
  return `This version of Roubo reads the major versions ${majors}. It shows no data of this delivery and sends no control to it.`;
}

/** The age of `since` at `now`, in words: `8 s ago`, `3 min ago`, `2 h ago`. */
export function ageText(since: string, now: string): string {
  const seconds = Math.round((Date.parse(now) - Date.parse(since)) / 1000);
  if (Number.isNaN(seconds)) return "at an unknown time";
  if (seconds < 60) return `${Math.max(0, seconds)} s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  return `${Math.floor(seconds / 3600)} h ago`;
}

/** The origin of each PR link the tab opens: the forge of the delivery core. */
const PR_LINK_ORIGIN = "https://github.com/";

/**
 * The URL of the link of a PR of the record, or null. The record's `url` of a
 * PR passes the contract with any scheme and any host, so a record with
 * `javascript:` in it would run script from the link, and one with another
 * host would send the operator there. The forge of the delivery core is
 * GitHub, so a link opens only a path on https://github.com/; the href is
 * that fixed origin and the path of the record's URL.
 */
export function prLinkUrl(url: string): string | null {
  if (!url.startsWith("https://github.com/")) return null;
  const path = url.slice(PR_LINK_ORIGIN.length);
  // A path with a leading slash, a backslash, a tab or a line break, which a
  // browser may read as another root, is no path of a PR.
  if (path === "" || path.startsWith("/") || /[\s\\]/.test(path)) return null;
  return "https://github.com/" + path;
}
