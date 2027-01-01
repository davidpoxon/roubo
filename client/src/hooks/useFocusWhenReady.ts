import { useEffect, useRef, type RefObject } from "react";

/**
 * The ref of the text that takes the place of a button when a build is ready. The button
 * leaves the page with the focus on it, and the text then gets the focus.
 */
export function useFocusWhenReady(isReady: boolean): RefObject<HTMLParagraphElement | null> {
  const text = useRef<HTMLParagraphElement>(null);
  const wasReady = useRef(isReady);
  useEffect(() => {
    const hasNoFocus = document.activeElement === document.body;
    if (isReady && !wasReady.current && hasNoFocus) text.current?.focus({ preventScroll: true });
    wasReady.current = isReady;
  }, [isReady]);
  return text;
}
