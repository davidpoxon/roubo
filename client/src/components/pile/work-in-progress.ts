import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

// The other types of an input are buttons, boxes and sliders, which hold no text.
const TEXT_FIELD = `textarea, [contenteditable="true"], input:not(${[
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]
  .map((type) => `[type="${type}"]`)
  .join(", ")})`;

const isDialogOpen = () => document.querySelector('[role="dialog"], [role="alertdialog"]') !== null;

/**
 * How long the page has after a change of the focus or the end of a request. While the focus
 * moves from one field to the next, no element has it, and the result of a request can be a
 * dialog, which comes a moment later.
 */
export const SETTLE_MS = 50;

/** A state that is true as soon as `read` says so, and false only when that is not so for a moment. */
function useSettled(read: () => boolean) {
  const [value, setValue] = useState(read);
  /** The value that the last call of `setValue` gave, which a render can still not have. */
  const last = useRef(value);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const update = useCallback(() => {
    const change = (next: boolean) => {
      last.current = next;
      setValue(next);
    };
    clearTimeout(timer.current);
    if (read()) change(true);
    // With nothing to change, a timer would only render the page again.
    else if (last.current) timer.current = setTimeout(() => change(false), SETTLE_MS);
  }, [read]);
  return [value, update] as const;
}

/**
 * Whether a dialog is open, or a request that changes something runs. The dialog, or the part
 * of the page that shows the result of the request, must then stay.
 */
export function useIsBusy(): boolean {
  const mutations = useQueryClient().getMutationCache();
  const read = useCallback(
    () => isDialogOpen() || mutations.getAll().some(({ state }) => state.status === "pending"),
    [mutations],
  );
  const [isBusy, update] = useSettled(read);
  useEffect(() => {
    const unsubscribe = mutations.subscribe(update);
    // A dialog is a new child of the body.
    const observer = new MutationObserver(update);
    observer.observe(document.body, { childList: true });
    // One can come or go before this effect runs.
    update();
    return () => {
      unsubscribe();
      observer.disconnect();
    };
  }, [mutations, update]);
  return isBusy;
}

/**
 * Whether the focus is in a text field of `area`. A focused button does not count, because a
 * click can leave the focus on it for a long time.
 */
export function useIsInTextField(area: HTMLElement | null): boolean {
  const read = useCallback(() => {
    const focused = document.activeElement;
    return area?.contains(focused) === true && focused?.matches(TEXT_FIELD) === true;
  }, [area]);
  const [isInField, update] = useSettled(read);
  useEffect(() => {
    if (!area) return;
    area.addEventListener("focusin", update);
    area.addEventListener("focusout", update);
    // A field that goes away while it has the focus sends no event in each browser.
    const observer = new MutationObserver(update);
    observer.observe(area, { childList: true, subtree: true });
    update();
    return () => {
      area.removeEventListener("focusin", update);
      area.removeEventListener("focusout", update);
      observer.disconnect();
    };
  }, [area, update]);
  return isInField;
}
