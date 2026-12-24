// The regions of a delivery screen: the elements with `data-region`, which name
// the parts of the page. Most have no role, so a test reads here which part the
// tab shows, such as the map in place of the board. No test compares the order
// or the place of the regions with a design (docs/testing.md).

/** The names of the regions on the page, in the order of the document. */
export function shownRegions(): string[] {
  return [...document.querySelectorAll<HTMLElement>("[data-region]")].map(
    (element) => element.dataset.region ?? "",
  );
}

/** The element of a region. */
export function region(name: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-region="${name}"]`);
  if (element === null) throw new Error(`no region ${name}, only ${shownRegions().join(", ")}`);
  return element;
}
