import type { StateFiles, TwoWayStep } from "./step.js";

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isLeftFinding = (stored: unknown): boolean =>
  isFields(stored) && isFields(stored.control) && stored.control.kind === "finding.leave";

/** A stored control in the newest contract that a build of format 2 knows. */
function control(stored: unknown): unknown {
  if (!isFields(stored) || !isFields(stored.control)) return stored;
  if (stored.control.contract !== "3.4.0") return stored;
  return { ...stored, control: { ...stored.control, contract: "3.3.0" } };
}

const controls = (list: unknown): unknown =>
  Array.isArray(list) ? list.filter((each) => !isLeftFinding(each)).map(control) : list;

function bench(value: unknown): unknown {
  if (!isFields(value) || !isFields(value.deliveryV3Controls)) return value;
  const store = { ...value.deliveryV3Controls };
  for (const list of ["controls", "handled"]) {
    if (list in store) store[list] = controls(store[list]);
  }
  return { ...value, deliveryV3Controls: store };
}

function state(content: unknown): unknown {
  if (!isFields(content) || !Array.isArray(content.benches)) return content;
  return { ...content, benches: content.benches.map(bench) };
}

/**
 * Lets a Spec Bench store a control of observation contract 3.4.0, which adds
 * `finding.leave`. The older content fits the new shape, so the `up` changes no file.
 *
 * A build of format 2 leaves out a bench with a control that it does not know. So the
 * `down` removes each `finding.leave`, and gives each other control of 3.4.0 the contract
 * 3.3.0: its data is the same there, and the delivery kernel takes each older contract.
 * The last number of a delivery stays, so no later control takes the number of a removed one.
 */
export const step3: TwoWayStep = {
  to: 3,
  title: "controls of a delivery that leave a finding",
  root: "roubo",
  touches: ["state.json"],
  up: (files) => files,
  down: (files): StateFiles =>
    new Map(
      [...files].map(([file, content]) => [file, file === "state.json" ? state(content) : content]),
    ),
  drops: [
    "each choice to leave a finding that a delivery did not take yet",
    "the entry of each finding that you left, in the list of the controls that you sent",
  ],
};
