import { screen } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";

/**
 * Puts a long text in a field in one update. `user.type` runs one update of the
 * form for each character, which is for a test where the keys matter.
 */
export async function pasteInto(
  user: Pick<UserEvent, "click" | "paste">,
  field: Element,
  text: string,
): Promise<void> {
  await user.click(field);
  await user.paste(text);
}

/** The input inside the field `testId` of a form. */
export function inputIn(testId: string): HTMLInputElement {
  const input = screen.getByTestId(testId).querySelector("input");
  if (input === null) throw new Error(`no input in ${testId}`);
  return input;
}
