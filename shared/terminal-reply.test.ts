import { describe, expect, it } from "vitest";
import { isFocusReport, isTerminalReply } from "./terminal-reply.js";

describe("isTerminalReply", () => {
  it.each([
    ["focus gained", "\x1b[I"],
    ["focus lost", "\x1b[O"],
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
  ])("knows the report of %s", (_, data) => {
    expect(isTerminalReply(data)).toBe(true);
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
    ["a click", "\x1b[<0;10;5M"],
    ["a bracketed paste", "\x1b[200~y\x1b[201~"],
    ["a paste that holds a report", "see \x1b[I"],
    ["a report with text after it", "\x1b[Iy"],
  ])("takes %s as input", (_, data) => {
    expect(isTerminalReply(data)).toBe(false);
  });
});

describe("isFocusReport", () => {
  it("knows a focus report from each other reply and from input", () => {
    const chunks = ["\x1b[I", "\x1b[O", "\x1b[0n", "\x1b[1;1R", "I", "\x1bOA", "\x1b[Iy"];
    expect(chunks.filter(isFocusReport)).toEqual(["\x1b[I", "\x1b[O"]);
  });
});
