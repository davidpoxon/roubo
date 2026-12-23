// The regions of a delivery screen: the elements with `data-region`, which name
// the parts of the page that the design of the screen names. Most have no role,
// and their order is the layout, so a test reads them here.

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
