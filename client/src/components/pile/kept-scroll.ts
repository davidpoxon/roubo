/** A scroll area of a page, and how far it is scrolled. */
export interface ScrollArea {
  /** Its place below `main`, as the index of a child on each level. */
  place: number[];
  top: number;
}

/** The areas of `main` that are scrolled. */
export function readScroll(main: Element): ScrollArea[] {
  const inner = [...main.querySelectorAll("*")].filter(({ scrollTop }) => scrollTop > 0);
  // `main` counts also at its start, because the pile can scroll it too.
  return [main, ...inner].map((area) => {
    const place: number[] = [];
    for (let at = area; at !== main && at.parentElement; at = at.parentElement) {
      place.unshift([...at.parentElement.children].indexOf(at));
    }
    return { place, top: area.scrollTop };
  });
}

// What a user does to scroll. A press and a key also open another page of a list, whose rows
// have nothing to do with the kept position.
const USER_EVENTS = ["wheel", "touchmove", "pointerdown", "keydown"] as const;

/** A restore that `restoreScroll` started. */
export interface ScrollRestore {
  /** The areas that did not reach their position yet. There is none after `stop`. */
  pending: () => ScrollArea[];
  stop: () => void;
}

/**
 * Scroll the areas of `main` to where they were. An area whose rows are not there yet cannot
 * scroll so far, so it gets its position again at each change of the page, until it is there.
 * The user comes first: a scroll, a press or a key ends the restore.
 */
export function restoreScroll(main: Element, areas: ScrollArea[]): ScrollRestore {
  let pending = areas;
  const observer = new MutationObserver(restore);
  function stop() {
    pending = [];
    observer.disconnect();
    for (const type of USER_EVENTS) document.removeEventListener(type, stop, true);
  }
  function restore() {
    pending = pending.filter(({ place, top }) => {
      const area = place.reduce<Element | undefined>((at, index) => at?.children[index], main);
      if (!area) return true;
      area.scrollTop = top;
      // A browser can round the position.
      return Math.abs(area.scrollTop - top) >= 1;
    });
    if (pending.length === 0) stop();
  }
  observer.observe(main, { childList: true, subtree: true });
  for (const type of USER_EVENTS) {
    document.addEventListener(type, stop, { capture: true, passive: true });
  }
  restore();
  return { pending: () => pending, stop };
}
