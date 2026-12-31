import type { OneWayStep } from "./step.js";

/**
 * Adopts state with no format number, which counts as format 0. It changes no
 * file: the state only gets its number. So content that an older build wrote
 * keeps its older shape.
 */
export const step1: OneWayStep = {
  to: 1,
  title: "format number of the state",
  root: "roubo",
  touches: [],
  up: (files) => files,
  oneWay: "The builds before this format do not know that the state has a format.",
};
