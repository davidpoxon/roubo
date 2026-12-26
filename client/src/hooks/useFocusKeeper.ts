import { useEffect, useRef, type FocusEvent, type RefObject } from "react";
import { focusRing } from "../components/ui/focus-ring";

// The focus of a view whose controls can leave the page while they have it,
// such as the v3 Delivery tab: the kernel applies a control, and the next view
// has no button for it any more. The browser then gives the focus to the top of
// the page. This rule gives it to the nearest part around the control that is
// still on the page, or to the view itself.
//
// The rule acts one frame after the change, and only while nothing has the
// focus. So a place that gives its focus on by itself keeps its target, and so
// does a dialog that gives the focus back to its opener. A dialog of the view is
// not in the element of the view. When it closes and its opener has left, the
// focus goes to the part that held the opener.
//
// React sends no blur for an element that it removes. So a blur says that the
// operator left the control, and the rule then forgets it.

// The parts of a view that a screen reader names, and each region of it.
const PARTS = "section, article, aside, [data-region]";
// How React Aria marks the page behind an open dialog.
const BEHIND_DIALOG = '[inert], [aria-hidden="true"]';

// The element and then each one around it, up to `view`. It is read while the
// element is on the page: later, it no longer knows what was around it.
function pathTo(element: Element, view: HTMLElement | null): HTMLElement[] {
  const path: HTMLElement[] = [];
  let next: Element | null = element;
  while (next instanceof HTMLElement && view?.contains(next)) {
    path.push(next);
    next = next.parentElement;
  }
  return path;
}

/**
 * Keep the focus in `root` when the control that has it leaves the page. Put the
 * two handlers on the element of `root`. While `isShown` is false, such as behind
 * another tab, the rule does nothing.
 */
export function useFocusKeeper(root: RefObject<HTMLElement | null>, isShown = true) {
  // The control that has the focus and the elements around it (see pathTo).
  const held = useRef<HTMLElement[]>([]);
  // The part that takes the focus only because of this rule.
  const lent = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const view = root.current;
    if (view === null || !isShown) return;
    let frame = 0;
    const hasLeft = () => held.current[0]?.isConnected === false;

    function giveOn() {
      if (view === null || !hasLeft()) return;
      const active = document.activeElement;
      const isLost = active === null || active === document.body;
      // Behind an open dialog, the rule waits for the dialog to close. The page
      // stays inert for a moment after that.
      if (view.closest(BEHIND_DIALOG) !== null) {
        if (isLost) frame = requestAnimationFrame(giveOn);
        return;
      }
      if (!isLost) {
        // React sends no focus event while it changes the page.
        held.current = pathTo(active, view);
        return;
      }
      const part = held.current.find((element) => element.isConnected && element.matches(PARTS));
      const target = part ?? view;
      if (!target.hasAttribute("tabindex")) {
        target.tabIndex = -1;
        target.classList.add(...focusRing.split(" "));
        lent.current = target;
      }
      // The control was in view, so the page does not move.
      target.focus({ preventScroll: true });
    }

    const observer = new MutationObserver(() => {
      if (!hasLeft()) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(giveOn);
    });
    observer.observe(view, { childList: true, subtree: true });
    // A dialog is a child of the body. Its opener can leave before it closes.
    observer.observe(document.body, { childList: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      held.current = [];
    };
  }, [root, isShown]);

  return {
    onFocus({ target, relatedTarget }: FocusEvent<HTMLElement>) {
      // React sends the focus of a dialog of the view here too.
      const view = root.current;
      if (view?.contains(target)) held.current = pathTo(target, view);
      else if (relatedTarget !== null && view?.contains(relatedTarget)) {
        held.current = pathTo(relatedTarget, view);
      }
    },
    onBlur({ target }: FocusEvent<HTMLElement>) {
      // The window lost the focus, and the element keeps it for the return.
      if (document.activeElement === target || !root.current?.contains(target)) return;
      held.current = [];
      // A click on the part must not give it the focus later.
      if (target === lent.current) target.removeAttribute("tabindex");
    },
  };
}
