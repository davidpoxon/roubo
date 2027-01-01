// The controls of the operator over a whole delivery of contract 3
// (DCB-WU-012): what the bench offers in each phase, and the state of each
// control that the bench sent.
//
// The offer. The `steer` screen holds the steering note and the controls of
// the delivery, and the strip of the tab the resume and the final approval.
// The bench offers a control only in a phase that permits its kind
// (see V3_CONTROL_PHASES in ./controls), so it sends no control that the
// kernel would refuse for its phase:
//
//   steer        a steering note (`steering.note`), on the `steer` screen
//   mode         the switch to the other mode (`mode.switch`)
//   pause        `pause`, in the phases running and verifying
//   resume       `resume`, in the phases paused and wound_down
//   wind_down    `wind_down`
//   approval     the final approval (`approval`), in the phase
//                awaiting_approval only. It is the action of the item of the
//                strip, so the panel does not offer it.
//
// A complete delivery offers no control.
//
// The state of a control. The bench knows each control that it sent from
// three places: the controls that this page sent (`own`), the controls of the
// view that wait for the kernel, and the history of the view (the last
// controls that the bench wrote, handled or not). The history comes from the
// server, so a reload of the page keeps each state (DCB-TC-093). Each control
// is `sent`, `applied` or `refused` with the reason of the kernel (see
// controlStatus in ./controls).

import type { DeliveryV3Control, DeliveryV3ControlKind, DeliveryV3Record } from "../contract";
import { controlAvailability, controlStatus, type V3ControlStatus } from "./controls";
import type { V3ControlRequest } from "./plan";
import { settingsSetText } from "./settings";

// ── The offer ──

/** The controls of the panel "Delivery control", in the order the panel shows them. */
export const LIFECYCLE_KINDS = ["mode.switch", "pause", "resume", "wind_down"] as const;
export type LifecycleKind = (typeof LIFECYCLE_KINDS)[number];

export interface LifecycleAction {
  kind: LifecycleKind;
  // The words of the button.
  label: string;
  request: V3ControlRequest;
}

function otherMode(mode: DeliveryV3Record["mode"]): DeliveryV3Record["mode"] {
  return mode === "auto" ? "attended" : "auto";
}

function actionOf(kind: LifecycleKind, record: Pick<DeliveryV3Record, "mode">): LifecycleAction {
  switch (kind) {
    case "mode.switch": {
      const mode = otherMode(record.mode);
      return {
        kind,
        label: `Switch to ${mode}`,
        request: { kind, target: null, data: { mode } },
      };
    }
    case "pause":
      return { kind, label: "Pause", request: { kind, target: null, data: {} } };
    case "resume":
      return { kind, label: "Resume", request: RESUME_REQUEST };
    case "wind_down":
      return { kind, label: "Wind down", request: { kind, target: null, data: {} } };
  }
}

/** The controls of the panel that the phase of the record permits, in the panel's order. */
export function selectLifecycleActions(
  record: Pick<DeliveryV3Record, "phase" | "mode">,
): LifecycleAction[] {
  return LIFECYCLE_KINDS.filter((kind) => controlAvailability(record.phase, kind).available).map(
    (kind) => actionOf(kind, record),
  );
}

/**
 * Whether the `steer` screen has something for the phase of the record: a
 * steering note, a change of the settings, or a control of the delivery. The
 * header of the tab links to the screen only then.
 */
export function steerScreenOffers(record: Pick<DeliveryV3Record, "phase" | "mode">): boolean {
  return (
    canSteer(record) ||
    controlAvailability(record.phase, "settings.set").available ||
    selectLifecycleActions(record).length > 0
  );
}

/** Whether the phase of the record permits a steering note. */
export function canSteer(record: Pick<DeliveryV3Record, "phase">): boolean {
  return controlAvailability(record.phase, "steering.note").available;
}

/** Whether the bench offers the final approval: only in the phase awaiting_approval. */
export function canApprove(record: Pick<DeliveryV3Record, "phase">): boolean {
  return controlAvailability(record.phase, "approval").available;
}

/** The resume of a paused or a wound-down delivery. */
export const RESUME_REQUEST: V3ControlRequest = { kind: "resume", target: null, data: {} };

/** The final approval: an `approval` with a target of null. */
export const APPROVAL_REQUEST: V3ControlRequest = { kind: "approval", target: null, data: {} };

// ── The state of a control ──

/** A control that this page sent, with its number. */
export interface OwnControl {
  seq: number;
  request: V3ControlRequest;
}

/** A control that the bench sent, with its state. */
export interface V3ControlEntry {
  seq: number;
  kind: string;
  target: string | null;
  data: Record<string, unknown>;
  // What the control asks, in words: `pause`, `mode.switch to auto`.
  summary: string;
  // The control as a title of the list of the controls: `Pause`,
  // `Steering note to WU-007`.
  title: string;
  // When the bench wrote the control, or null for one that only this page
  // knows.
  at: string | null;
  status: V3ControlStatus["status"];
  // The reason of the kernel for a refused control, else null.
  reason: string | null;
}

/** The sources of the controls that the bench sent, as a view and a page hold them. */
export interface V3ControlSources {
  controls: readonly DeliveryV3Control[];
  history: readonly DeliveryV3Control[];
  own?: readonly OwnControl[];
}

function unitsText(units: unknown): string {
  if (!Array.isArray(units) || units.length === 0) return "each unit";
  return units.map(String).join(", ");
}

/** What a control asks, in words. */
export function controlSummary(
  kind: string,
  target: string | null,
  data: Record<string, unknown>,
): string {
  switch (kind) {
    case "mode.switch":
      return `${kind} to ${String(data.mode)}`;
    case "steering.note":
      return `${kind} to ${unitsText(data.units)}`;
    case "settings.set":
      return `${kind} to ${settingsSetText(data)}`;
    case "decision.answer":
    case "decision.overturn":
    case "review.accept":
      return target === null ? kind : `${kind} of ${target}`;
    case "thread.message":
      return target === null ? kind : `${kind} about ${target}`;
    case "fix.add":
      return `${kind} to ${String(data.gate)}`;
    case "finding.promote":
    case "finding.leave":
      return `${kind} of ${String(data.adjustment)}`;
    case "steering.withdraw":
      return `${kind} of ${String(data.directive)}`;
    default:
      return kind;
  }
}

/** The first characters of a hash, as the bench names it in a line: `7be1c04`. */
export function shortId(value: unknown): string {
  return String(value ?? "")
    .replace(/^sha256:/, "")
    .slice(0, 7);
}

function answerText(data: Record<string, unknown>): string {
  if (typeof data.option === "string") return data.option;
  return typeof data.text === "string" ? data.text : "";
}

/** A control as a title of the list of the controls. */
export function controlTitle(
  kind: string,
  target: string | null,
  data: Record<string, unknown>,
): string {
  const about = target === null ? "" : ` ${target}`;
  switch (kind) {
    case "plan.confirm":
      return `Plan confirmation ${shortId(data.plan_hash)}`.trimEnd();
    case "plan.edit":
      return `Plan edit of ${String(data.unit ?? data.role ?? "the plan")}`;
    case "decision.answer":
      return `Answer for${about}: ${answerText(data)}`;
    case "decision.overturn":
      return `Overturn of${about}: ${answerText(data)}`;
    case "review.accept":
      return `Review of${about} accepted`;
    case "thread.message":
      return target === null ? "Message to the host session" : `Message about ${target}`;
    case "steering.note":
      return `Steering note to ${unitsText(data.units)}`;
    case "mode.switch":
      return `Mode switch to ${String(data.mode)}`;
    case "ledger.accept":
      return `Ledger accepted ${shortId(data.digest)}`.trimEnd();
    case "settings.set":
      return `Settings: ${settingsSetText(data)}`;
    case "pause":
      return "Pause";
    case "resume":
      return "Resume";
    case "wind_down":
      return "Wind-down";
    case "approval":
      return "Final approval";
    case "fix.add":
      return `Fix for ${String(data.gate)}: ${String(data.title)}`;
    case "finding.promote":
      return `Finding ${String(data.adjustment)} promoted`;
    case "finding.leave":
      return `Finding ${String(data.adjustment)} left`;
    case "steering.withdraw":
      return `Directive ${String(data.directive)} withdrawn`;
    default:
      return kind;
  }
}

/**
 * Each control that the bench sent for the delivery of the record, the oldest
 * first, with its state. A control that two sources hold shows once.
 */
export function selectControlEntries(
  record: Pick<DeliveryV3Record, "controls">,
  sources: V3ControlSources,
): V3ControlEntry[] {
  const bySeq = new Map<
    number,
    { kind: string; target: string | null; data: Record<string, unknown>; at: string | null }
  >();
  for (const control of [...sources.history, ...sources.controls]) {
    bySeq.set(control.control_seq, {
      kind: control.kind,
      target: control.target,
      data: control.data as Record<string, unknown>,
      at: control.at,
    });
  }
  for (const control of sources.own ?? []) {
    if (!bySeq.has(control.seq)) bySeq.set(control.seq, { ...control.request, at: null });
  }
  return [...bySeq.entries()]
    .sort(([a], [b]) => a - b)
    .map(([seq, control]) => {
      const status = controlStatus(record, seq);
      return {
        seq,
        kind: control.kind,
        target: control.target,
        data: control.data,
        summary: controlSummary(control.kind, control.target, control.data),
        title: controlTitle(control.kind, control.target, control.data),
        at: control.at,
        status: status.status,
        reason: status.status === "refused" ? status.reason : null,
      };
    });
}

/**
 * The last control of `kind` that the bench sent, or null with none.
 *
 * `since` is when the thing that the control answers started to wait, such as a
 * proposed plan. The same plan can come back after its confirmation, with the
 * same hash. So a control that the bench wrote before `since`, and that the
 * kernel handled, is taken to be for the earlier one and does not count. One
 * that still waits for the kernel does, and so does one with no time, which
 * only this page knows.
 */
export function lastControlOf(
  entries: readonly V3ControlEntry[],
  kind: DeliveryV3ControlKind,
  since: string | null = null,
): V3ControlEntry | null {
  const last = entries.filter((entry) => entry.kind === kind).at(-1) ?? null;
  if (last === null || last.status === "sent" || last.at === null || since === null) return last;
  return Date.parse(last.at) < Date.parse(since) ? null : last;
}

/** The words of the state of a control. */
export function controlStateText(entry: Pick<V3ControlEntry, "summary" | "status" | "reason">) {
  switch (entry.status) {
    case "sent":
      return `${entry.summary} sent. The kernel applies it at its next read.`;
    case "applied":
      return `${entry.summary} applied.`;
    case "refused":
      return `The kernel refused ${entry.summary}: ${entry.reason ?? "no reason given"}`;
  }
}
