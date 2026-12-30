/** A scroll area of a page, and how far it is scrolled. */
export interface ScrollArea {
  /** Its place below `main`, as the index of a child on each level. */
  place: number[];
  top: number;
  /** What it showed, from its `data-scroll-key`, when it can show more than one thing. */
  key: string | null;
}

const keyOf = (area: Element) => area.getAttribute("data-scroll-key");

/** The areas of `main` that are scrolled. */
export function readScroll(main: Element): ScrollArea[] {
  const inner = [...main.querySelectorAll("*")].filter(({ scrollTop }) => scrollTop > 0);
  // `main` counts also at its start, because the pile can scroll it too.
  return [main, ...inner].map((area) => {
    const place: number[] = [];
    for (let at = area; at !== main && at.parentElement; at = at.parentElement) {
      place.unshift([...at.parentElement.children].indexOf(at));
    }
    return { place, top: area.scrollTop, key: keyOf(area) };
  });
}

// What a user does to scroll, with a wheel, a finger, the scroll bar or a key.
const USER_EVENTS = ["wheel", "touchmove", "pointerdown", "keydown"] as const;

/** A restore that `restoreScroll` started. */
export interface ScrollRestore {
  /** The areas that did not get their position yet. There is none after `stop`. */
  pending: () => ScrollArea[];
  stop: () => void;
}

/**
 * Scroll the areas of `main` to where they were. An area whose rows are not there yet cannot
 * scroll, so it gets its position again at each change of the page, until it scrolls. It then
 * stays there, also when it has fewer rows than before. An area that shows something else now,
 * such as another page of a list, gets no position. The user comes first: a scroll, a press or
 * a key ends the restore.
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
    pending = pending.filter(({ place, top, key }) => {
      const area = place.reduce<Element | undefined>((at, index) => at?.children[index], main);
      const now = area ? keyOf(area) : null;
      // While a list loads, another part of the page can be at its place.
      if (!area || (key !== null && now === null)) return true;
      if (now !== key) return false;
      area.scrollTop = top;
      return top > 0 && area.scrollTop === 0;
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
