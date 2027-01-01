import { step1 } from "./step-1.js";
import { step2 } from "./step-2.js";
import { step3 } from "./step-3.js";
import type { Step } from "./step.js";

export type { OneWayStep, StateChange, StateFiles, Step, TwoWayStep } from "./step.js";

/**
 * Each step, in the order in which they run. The first one leads to format 1, and
 * each next one to the format after it. A new step goes at the end.
 */
export const STEPS: readonly Step[] = [step1, step2, step3];

/** The format of the state that this build writes. */
export const HEAD_FORMAT = STEPS[STEPS.length - 1].to;
