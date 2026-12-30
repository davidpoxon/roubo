import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTerminalDataReader } from "./terminal-reply.js";

const FOCUS = "\x1b[I";
const PRESS = "\x1b[<0;10;5M";

describe("createTerminalDataReader", () => {
  it.each([
    ["primary device attributes", "\x1b[?1;2c"],
    ["secondary device attributes", "\x1b[>0;276;0c"],
    ["the device status", "\x1b[0n"],
    ["the cursor position", "\x1b[12;40R"],
    ["the cursor position, asked the DEC way", "\x1b[?12;40R"],
    ["the state of an ANSI mode", "\x1b[4;2$y"],
    ["the state of a private mode", "\x1b[?2026;2$y"],
    ["the background colour", "\x1b]11;rgb:1c1c/1919/1717\x1b\\"],
    ["a palette colour", "\x1b]4;12;rgb:0000/7f7f/ffff\x1b\\"],
    ["a setting", "\x1bP1$r1;24r\x1b\\"],
    ["a setting that it does not know", "\x1bP0$r\x1b\\"],
  ])("takes the answer to a query for %s as a reply", (_, data) => {
    expect(createTerminalDataReader()(data)).toBe("reply");
  });

  it.each([
    ["the focus gained", FOCUS],
    ["the focus lost", "\x1b[O"],
    ["a move with no button", "\x1b[<35;10;5M"],
    ["a move with no button and Shift", "\x1b[<39;10;5M"],
    ["a move with a button", "\x1b[<32;10;5M"],
    ["a scroll up", "\x1b[<64;10;5M"],
    ["a scroll down with Ctrl", "\x1b[<81;10;5M"],
    ["a button that goes up", "\x1b[<0;10;5m"],
  ])("takes %s as a look", (_, data) => {
    expect(createTerminalDataReader()(data)).toBe("look");
  });

  it.each([
    ["a letter", "I"],
    ["Enter", "\r"],
    ["Escape", "\x1b"],
    ["an arrow", "\x1b[A"],
    ["an arrow in application mode", "\x1bOA"],
    ["Shift+Tab", "\x1b[Z"],
    ["F3", "\x1bOR"],
    ["Alt+I", "\x1bI"],
    ["a bracketed paste", "\x1b[200~y\x1b[201~"],
    ["a paste that holds a report", "see \x1b[I"],
    ["a report with text after it", "\x1b[Iy"],
  ])("takes %s as input", (_, data) => {
    expect(createTerminalDataReader()(data)).toBe("input");
  });

  it.each([
    ["a click", PRESS],
    ["a click of the right button with Ctrl", "\x1b[<18;10;5M"],
  ])("takes %s as input, when the program asks for focus reports", (_, data) => {
    const read = createTerminalDataReader();
    read("\x1b[O");
    expect(read(data)).toBe("input");
  });

  it("does not tell what a click is, when the program asks for no focus reports", () => {
    expect(createTerminalDataReader()(PRESS)).toBe("unclear");
  });

  describe("a click after a focus report", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it("is a look when it gave the focus, and the next click is input", () => {
      const read = createTerminalDataReader();
      expect([FOCUS, PRESS, "\x1b[<0;10;5m", PRESS].map(read)).toEqual([
        "look",
        "look",
        "look",
        "input",
      ]);
    });

    it.each([
      [249, "look"],
      [250, "input"],
    ])("comes %i ms after the report and is %s", (delay, kind) => {
      const read = createTerminalDataReader();
      read(FOCUS);
      vi.advanceTimersByTime(delay);
      expect(read(PRESS)).toBe(kind);
    });
  });
});
