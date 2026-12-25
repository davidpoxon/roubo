import { afterAll, afterEach } from "vitest";
import { CONSOLE_LEVELS, endConsole, takeConsoleCall } from "../../../shared/test/console.js";

// A test must write nothing to the console (docs/development.md, #1844). A
// warning that nothing reads hides the next one, and a React `act()` warning is
// a sign of a test that asserts before the state settles.
//
// So a call of `console` that the test does not expect fails the test, and the
// failure quotes the call. A test of code that writes to the console on purpose
// says so with `expectConsole` (`shared/test/console.ts`).
const MAX_LENGTH = 400;

for (const level of CONSOLE_LEVELS) {
  console[level] = (...args: unknown[]) => takeConsoleCall(level, args);
}

const listOf = (lines: string[]) =>
  lines
    .map((line) => (line.length > MAX_LENGTH ? `${line.slice(0, MAX_LENGTH)}...` : line))
    .join("\n  ");

function failOnOutput(when: string) {
  const { unexpected, missing } = endConsole();
  if (unexpected.length > 0) {
    throw new Error(
      `${when} wrote to the console. Correct the cause, or expect the line with \`expectConsole\`:\n  ${listOf(unexpected)}`,
    );
  }
  if (missing.length > 0) {
    throw new Error(
      `${when} expected a line on the console that did not come:\n  ${listOf(missing)}`,
    );
  }
}

afterEach(() => failOnOutput("This test"));
// Output of an `afterAll` hook, or of a timer that fires after the last test.
afterAll(() => failOnOutput("This test file, after its last test,"));
