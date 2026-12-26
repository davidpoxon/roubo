import { act } from "@testing-library/react";

/**
 * Wait one frame, for what the page does in the frame after a change, such as
 * the focus that useFocusKeeper gives on.
 */
export function nextFrame(): Promise<void> {
  return act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
}
