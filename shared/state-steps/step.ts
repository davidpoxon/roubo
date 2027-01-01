import type { StateRoot } from "../state-model/covered-files.js";

/**
 * The parsed content of state files, by the path of each file below the root of
 * the step, such as `state.json` or `integrations/_global/github-com.yaml`.
 */
export type StateFiles = ReadonlyMap<string, unknown>;

/**
 * Gives the files as they are after the change. A file that is not in the result
 * is removed. The function is pure: it reads and writes nothing, and it does not
 * change its input.
 */
export type StateChange = (files: StateFiles) => StateFiles;

interface StepUp {
  /** The format that the step leads to, from the one before it. */
  to: number;
  /** What the step changes, as the user reads it after `Step 2 failed:`. */
  title: string;
  root: StateRoot;
  /** The paths below the root that the step reads or changes. A folder stands for each file in it. */
  touches: readonly string[];
  up: StateChange;
}

/** A step that a return to the older format takes back. */
export interface TwoWayStep extends StepUp {
  down: StateChange;
  /**
   * What the user loses with the `down`, one text for each loss. The user reads
   * these texts, so they name no file and no field. Each one goes on after `loses`, such as
   * `the saved layout of each bench window`, so it has no capital and no full stop.
   * The text of step 2 has both, and the page takes them away: that step cannot change.
   */
  drops: readonly string[];
  oneWay?: undefined;
}

/** A step that no return can pass. */
export interface OneWayStep extends StepUp {
  /** Why the step has no `down`. */
  oneWay: string;
  down?: undefined;
  drops?: undefined;
}

/** One change to the shape of the state. A step that shipped does not change any more. */
export type Step = TwoWayStep | OneWayStep;
