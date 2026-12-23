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
