// The controls of a delivery of contract 3 (DCB-WU-009): which kind each phase
// permits, which kind each version of the contract has, and what became of a
// control that the bench sent.
//
// The phase table. A control that the phase of the record does not permit is
// not available on the bench, and POST .../delivery/v3/controls answers 409
// for it, so no control goes to the kernel that it would refuse for its phase:
//
//   plan.confirm, plan.edit            awaiting_confirmation. A plan that is
//                                      proposed during a run has phases of
//                                      its own (see ./proposal)
//   decision.answer, decision.overturn,
//   review.accept                      running, paused, winding_down,
//                                      verifying, awaiting_approval
//   thread.message, steering.note,
//   mode.switch, ledger.accept,
//   fix.add, finding.promote,
//   finding.leave, steering.withdraw   each phase but wound_down and complete
//   settings.set                       awaiting_confirmation, running, paused
//   pause                              running, verifying
//   resume                             paused, wound_down
//   wind_down                          awaiting_confirmation, running, paused,
//                                      verifying
//   approval                           awaiting_approval
//
// The contract. fix.add, finding.promote and steering.withdraw came with
// contract 3.1.0. A kernel of 3.0.0 does not know them, so for a record of
// 3.0.0 the route answers 409 and the control store writes nothing. The same
// holds for finding.leave, which came with contract 3.4.0.
//
// The status of a control. The kernel handles the controls in the order of
// their numbers and writes the number of the last one it handled as
// `controls.handled_seq`. A control above it is `sent`. At or below it, a
// control is `refused` when `controls.refused` holds it, with the reason of
// the kernel, and `applied` otherwise.

import {
  V3_CONTROL_KINDS,
  V3_CONTROL_KINDS_3_0,
  V3_CONTROL_KINDS_3_4,
  controlContractOf,
  isFromMinor,
  type DeliveryV3ControlKind,
  type DeliveryV3Phase,
  type DeliveryV3Record,
} from "../contract";
import { phaseLabel } from "../view";

const ALL_PHASES: readonly DeliveryV3Phase[] = [
  "planning",
  "awaiting_confirmation",
  "running",
  "paused",
  "winding_down",
  "wound_down",
  "verifying",
  "awaiting_approval",
  "complete",
];

const LIVE_PHASES = ALL_PHASES.filter((phase) => phase !== "wound_down" && phase !== "complete");

const DECISION_PHASES: readonly DeliveryV3Phase[] = [
  "running",
  "paused",
  "winding_down",
  "verifying",
  "awaiting_approval",
];

/** The phases that permit each kind of control. */
export const V3_CONTROL_PHASES: Readonly<
  Record<DeliveryV3ControlKind, readonly DeliveryV3Phase[]>
> = {
  "plan.confirm": ["awaiting_confirmation"],
  "plan.edit": ["awaiting_confirmation"],
  "decision.answer": DECISION_PHASES,
  "decision.overturn": DECISION_PHASES,
  "review.accept": DECISION_PHASES,
  "thread.message": LIVE_PHASES,
  "steering.note": LIVE_PHASES,
  "mode.switch": LIVE_PHASES,
  "ledger.accept": LIVE_PHASES,
  "settings.set": ["awaiting_confirmation", "running", "paused"],
  pause: ["running", "verifying"],
  // A wound-down delivery resumes too: the bench starts its host session
  // (DCB-WU-012, see routes/delivery-v3-controls.ts).
  resume: ["paused", "wound_down"],
  wind_down: ["awaiting_confirmation", "running", "paused", "verifying"],
  approval: ["awaiting_approval"],
  "fix.add": LIVE_PHASES,
  "finding.promote": LIVE_PHASES,
  "finding.leave": LIVE_PHASES,
  "steering.withdraw": LIVE_PHASES,
};

/** Whether `kind` is a kind of control of the newest contract that Roubo knows. */
export function isV3ControlKind(kind: unknown): kind is DeliveryV3ControlKind {
  return typeof kind === "string" && (V3_CONTROL_KINDS as readonly string[]).includes(kind);
}

export type V3ControlAvailability = { available: true } | { available: false; reason: string };

/** A list of phases in words: `running, paused or verifying`. */
function phasesText(phases: readonly DeliveryV3Phase[]): string {
  const words = phases.map(phaseLabel);
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} or ${String(words.at(-1))}`;
}

/**
 * Whether the phase of the record permits a control of `kind`, and when it
 * does not, why: `The phase complete does not permit pause. Pause is open in
 * the phases running or verifying.`
 */
export function controlAvailability(
  phase: DeliveryV3Phase,
  kind: DeliveryV3ControlKind,
): V3ControlAvailability {
  const phases = V3_CONTROL_PHASES[kind];
  if (phases.includes(phase)) return { available: true };
  return {
    available: false,
    reason: `The phase ${phaseLabel(phase)} does not permit ${kind}. It is open in the phase${phases.length === 1 ? "" : "s"} ${phasesText(phases)}.`,
  };
}

/**
 * Whether the delivery of the record has adjustments and takes the controls of
 * them: from contract 3.1.0 on.
 */
export function takesAdjustments(record: Pick<DeliveryV3Record, "contract">): boolean {
  return controlContractOf(record.contract) !== "3.0.0";
}

/**
 * Whether the contract of the record has the control `kind`, and when it does
 * not, why.
 */
export function contractAvailability(
  record: Pick<DeliveryV3Record, "contract">,
  kind: DeliveryV3ControlKind,
): V3ControlAvailability {
  const isOf = (kinds: readonly string[]) => kinds.includes(kind);
  const since = isOf(V3_CONTROL_KINDS_3_0) ? 0 : isOf(V3_CONTROL_KINDS_3_4) ? 4 : 1;
  if (isFromMinor(record.contract, since)) return { available: true };
  return {
    available: false,
    reason: `A delivery of contract ${record.contract} does not take ${kind}. It is open from contract 3.${since}.0.`,
  };
}

/** The availability of each kind of control in the phase of the record. */
export function controlsAvailability(
  record: Pick<DeliveryV3Record, "phase">,
): Record<DeliveryV3ControlKind, V3ControlAvailability> {
  return Object.fromEntries(
    V3_CONTROL_KINDS.map((kind) => [kind, controlAvailability(record.phase, kind)]),
  ) as Record<DeliveryV3ControlKind, V3ControlAvailability>;
}

export type V3ControlStatus =
  { status: "sent" } | { status: "applied" } | { status: "refused"; reason: string };

/**
 * What became of the control `controlSeq` that the bench sent: `sent` until
 * `controls.handled_seq` reaches it, then `refused` with the reason of
 * `controls.refused`, or `applied`.
 */
export function controlStatus(
  record: Pick<DeliveryV3Record, "controls">,
  controlSeq: number,
): V3ControlStatus {
  if (controlSeq > record.controls.handled_seq) return { status: "sent" };
  const refused = record.controls.refused.find(
    (entry) => entry.source === "bench" && entry.seq === controlSeq,
  );
  return refused === undefined
    ? { status: "applied" }
    : { status: "refused", reason: refused.reason };
}
