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
 * Whether the user is at work in `area` in a way that ends when the area goes away: the focus
 * is in one of its text fields, or a dialog is open. A focused button does not count, because
 * a click can leave the focus on it for a long time.
 */
export function useIsInUse(area: HTMLElement | null): boolean {
  const [isInUse, setIsInUse] = useState(isDialogOpen);

  useEffect(() => {
    if (!area) return;
    const check = () => {
      const focused = document.activeElement;
      const isInField = area.contains(focused) && focused?.matches(TEXT_FIELD) === true;
      setIsInUse(isInField || isDialogOpen());
    };
    // While the focus moves from one field to the next, no element has it.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const checkSoon = () => {
      clearTimeout(timer);
      timer = setTimeout(check);
    };
    area.addEventListener("focusin", check);
    area.addEventListener("focusout", checkSoon);
    // A dialog is a new child of the body, outside the area. A field that goes away while it
    // has the focus sends no event in each browser.
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true });
    observer.observe(area, { childList: true, subtree: true });
    return () => {
      clearTimeout(timer);
      area.removeEventListener("focusin", check);
      area.removeEventListener("focusout", checkSoon);
      observer.disconnect();
    };
  }, [area]);

  return isInUse;
}
