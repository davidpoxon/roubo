import { describe, expect, it } from "vitest";
import { isLeaveTerminalKey } from "./leave-terminal-key";

const press = (over: Partial<KeyboardEvent> = {}) => ({
  key: "G",
  code: "KeyG",
  ctrlKey: true,
  shiftKey: true,
  altKey: false,
  metaKey: false,
  ...over,
});

describe("isLeaveTerminalKey", () => {
  it.each([
    ["Ctrl+Shift+G", {}],
    ["the letter in lower case, as with Caps Lock", { key: "g" }],
    ["the letter at another place of the keyboard", { code: "KeyU" }],
    ["the place of the key on a Cyrillic layout", { key: "П" }],
    ["the place of the key while an input method is on", { key: "Process" }],
  ])("takes %s", (_name, over) => {
    expect(isLeaveTerminalKey(press(over))).toBe(true);
  });

  it.each([
    ["Tab", { key: "Tab", code: "Tab", ctrlKey: false, shiftKey: false }],
    ["Shift+Tab", { key: "Tab", code: "Tab", ctrlKey: false }],
    ["Escape", { key: "Escape", code: "Escape", ctrlKey: false, shiftKey: false }],
    ["Ctrl+G, which programs use", { shiftKey: false }],
    ["a capital G", { ctrlKey: false }],
    ["AltGr, which counts as Ctrl and Alt", { altKey: true }],
    ["Cmd", { metaKey: true }],
    ["another letter at the place of the key", { key: "I" }],
  ])("leaves %s to the program", (_name, over) => {
    expect(isLeaveTerminalKey(press(over))).toBe(false);
  });
});
