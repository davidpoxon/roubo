import { STEPS, type Step } from "./registry.js";

export interface ReturnStatement {
  /** True when `to` is older than `from`, so the steps of the state must run back. */
  isOlder: boolean;
  /** True when a one-way step stands between the two formats, so no return is possible. */
  blocked: boolean;
  /** What the user loses with the return, from the newest step to the oldest, as they run. */
  drops: string[];
}

/**
 * Names the losses of a return from the format `from` to the older format `to`.
 * State with no format number has format 0.
 *
 * Throws when no step leads to `from`: a newer build wrote that state, and only its
 * steps can say what a return loses.
 */
export function returnStatement(
  from: number,
  to: number,
  steps: readonly Step[] = STEPS,
): ReturnStatement {
  if (from > to && !steps.some((step) => step.to === from)) {
    throw new RangeError(`No step leads to the state format ${from}`);
  }
  const between = steps.filter((step) => step.to > to && step.to <= from).reverse();
  return {
    isOlder: from > to,
    blocked: between.some((step) => step.oneWay !== undefined),
    drops: between.flatMap((step) => step.drops ?? []),
  };
}
