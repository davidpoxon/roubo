import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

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
const SETTLE_MS = 50;

/** Whether a dialog is open, in the page or over it. */
export function useIsDialogOpen(): boolean {
  const [isOpen, setIsOpen] = useState(isDialogOpen);
  useEffect(() => {
    const check = () => setIsOpen(isDialogOpen());
    // A dialog is a new child of the body. One can come or go before this effect runs.
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true });
    check();
    return () => observer.disconnect();
  }, []);
  return isOpen;
}

/**
 * Whether the user is at work in `area` in a way that ends when the area goes away: the focus
 * is in one of its text fields, or a request that changes something runs, whose result the area
 * shows. A focused button does not count, because a click can leave the focus on it for a long
 * time.
 */
export function useIsInUse(area: HTMLElement | null): boolean {
  const mutations = useQueryClient().getMutationCache();
  const [isInUse, setIsInUse] = useState(false);

  useEffect(() => {
    if (!area) return;
    const isBusy = () => mutations.getAll().some(({ state }) => state.status === "pending");
    const check = () => {
      const focused = document.activeElement;
      const isInField = area.contains(focused) && focused?.matches(TEXT_FIELD) === true;
      setIsInUse(isInField || isBusy());
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const checkSoon = () => {
      clearTimeout(timer);
      timer = setTimeout(check, SETTLE_MS);
    };
    area.addEventListener("focusin", check);
    area.addEventListener("focusout", checkSoon);
    const unsubscribe = mutations.subscribe(() => (isBusy() ? check() : checkSoon()));
    // A field that goes away while it has the focus sends no event in each browser.
    const observer = new MutationObserver(checkSoon);
    observer.observe(area, { childList: true, subtree: true });
    check();
    return () => {
      clearTimeout(timer);
      area.removeEventListener("focusin", check);
      area.removeEventListener("focusout", checkSoon);
      unsubscribe();
      observer.disconnect();
    };
  }, [area, mutations]);

  return isInUse;
}
