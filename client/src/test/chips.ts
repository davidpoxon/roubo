import { screen } from "@testing-library/react";

/** The issue chip that shows the text. */
export function chipOf(text: string): HTMLElement {
  const chip = screen.getByText(text).closest<HTMLElement>("[data-chip-category]");
  if (chip === null) throw new Error(`"${text}" is not in a chip`);
  return chip;
}

/** The kind of each issue chip on the page, in the order of the document. */
export function chipKinds(): string[] {
  return [...document.querySelectorAll<HTMLElement>("[data-chip-category]")].map(
    (chip) => chip.dataset.chipCategory ?? "",
  );
}
