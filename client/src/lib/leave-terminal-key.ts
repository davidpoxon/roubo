/**
 * The key that moves the focus out of a terminal, as the user reads it.
 *
 * A terminal keeps Tab, Shift+Tab and Escape for its program, so it needs a key of its own
 * for this. xterm sends nothing to the program for Control and Shift with a letter, so no
 * shell, editor or agent loses a key. It is Control on macOS too.
 */
export const LEAVE_TERMINAL_KEY = "Ctrl+Shift+G";

/** Whether a key event is the one of `LEAVE_TERMINAL_KEY`. */
export function isLeaveTerminalKey(
  event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "shiftKey" | "altKey" | "metaKey">,
): boolean {
  if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey) return false;
  // The letter decides, wherever the layout has it. A layout with no Latin letters, and an
  // input method, give another text, and then the place of the key decides.
  return /^[a-z]$/i.test(event.key) ? event.key.toLowerCase() === "g" : event.code === "KeyG";
}
