import { createContext, useContext } from "react";
import { setStatusOverride } from "../../lib/api";

// The narrow client context of the TestBench surfaces (SB-FR-026): the writes a
// host of those surfaces can follow up. The TestBench panel uses the default,
// the plain routes. A Spec Bench's gate sitting provides its own, which writes
// through the same routes and then reads the delivery again, so a fix unit a
// Not met mark filed shows on the sitting at once.
export interface TestbenchApi {
  setStatusOverride: typeof setStatusOverride;
}

export const TestbenchApiContext = createContext<TestbenchApi>({ setStatusOverride });

export function useTestbenchApi(): TestbenchApi {
  return useContext(TestbenchApiContext);
}
