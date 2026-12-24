import { act } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

/**
 * Give each test a ResizeObserver that it can fire, because jsdom has no layout.
 * Set the new size of the element first, then call the function that this returns:
 * each observer that watches an element reports a resize.
 */
export function useResizes(): () => void {
  const watching = new Set<() => void>();

  beforeEach(() => {
    watching.clear();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly onResize: () => void) {}
        observe() {
          watching.add(this.onResize);
        }
        unobserve() {}
        disconnect() {
          watching.delete(this.onResize);
        }
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  return () => act(() => watching.forEach((onResize) => onResize()));
}
