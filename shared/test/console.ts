import { format } from "node:util";

// What a test writes to the console (#1844, #1855). A test writes nothing, or it says
// with `expectConsole` what it writes. `client/src/test/console-guard.ts` fails the
// test for each other call, and for a text that nothing wrote.

export const CONSOLE_LEVELS = ["error", "warn", "log", "info", "debug"] as const;
export type ConsoleLevel = (typeof CONSOLE_LEVELS)[number];

interface Expected {
  level: ConsoleLevel;
  text: string | RegExp;
  lines: string[];
  required: boolean;
}

let expected: Expected[] = [];
let unexpected: string[] = [];

const matches = (text: string | RegExp, line: string) =>
  typeof text === "string" ? line.includes(text) : text.test(line);

/** Take one call of the console. The guard calls it, in place of the real console. */
export function takeConsoleCall(level: ConsoleLevel, args: unknown[]): void {
  const line = format(...args);
  const taker = expected.find((entry) => entry.level === level && matches(entry.text, line));
  if (taker) taker.lines.push(line);
  else unexpected.push(`console.${level}: ${line}`);
}

/**
 * Expect the code to write a line with `text` to `console[level]`, from here to the end
 * of the test, one time or more. Call it before the code runs.
 *
 * It gives the lines that came, and the list grows while the code runs. Assert on the
 * list when the number of lines matters, or the rest of a line.
 */
export function expectConsole(level: ConsoleLevel, text: string | RegExp): string[] {
  const lines: string[] = [];
  // First in the list: what a test expects comes before what its `beforeEach` allows.
  expected.unshift({ level, text, lines, required: true });
  return lines;
}

/**
 * Let the code write a line with `text` to `console[level]`, also when none comes. For
 * the routine lines of a log, in the `beforeEach` of a file whose tests write them or
 * not. Name them as closely as you can: this hides each other line with the text.
 */
export function allowConsole(level: ConsoleLevel, text: string | RegExp): string[] {
  const lines: string[] = [];
  expected.push({ level, text, lines, required: false });
  return lines;
}

/** The calls so far that the test did not expect, for a test that a thing is not written. */
export const unexpectedConsole = (): string[] => [...unexpected];

/** End the test: give what is wrong with its output, and start the next one clean. */
export function endConsole(): { unexpected: string[]; missing: string[] } {
  const missing = expected
    .filter((entry) => entry.required && entry.lines.length === 0)
    .map((entry) => `console.${entry.level}: ${String(entry.text)}`);
  const result = { unexpected, missing };
  expected = [];
  unexpected = [];
  return result;
}
