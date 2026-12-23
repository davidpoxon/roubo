import { format } from "node:util";
import { afterAll, afterEach } from "vitest";

// A test must write nothing to the console (docs/development.md, #1844). A
// warning that nothing reads hides the next one, and a React `act()` warning is
// a sign of a test that asserts before the state settles.
//
// So a call of `console` that the test did not replace fails the test, and the
// failure quotes the call. A test of code that writes to the console on purpose
// replaces the method (`vi.spyOn(console, "error").mockImplementation(...)`)
// and asserts the call.
const LEVELS = ["error", "warn", "log", "info", "debug"] as const;
const MAX_LENGTH = 400;
const unexpected: string[] = [];
// The calls of an attempt whose test body passed, by test. A retry does not
// clear them: React prints some warnings once in a process, and a warning that
// depends on timing can stay away on the second attempt, so a retry that is
// quiet says nothing about the first attempt.
const earlier = new Map<string, string[]>();

for (const level of LEVELS) {
  console[level] = (...args: unknown[]) => {
    const text = format(...args);
    unexpected.push(
      `console.${level}: ${text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH)}...` : text}`,
    );
  };
}

const ADVICE = "Correct the cause, or replace the console method in the test and assert the call";

function failOnOutput(when: string) {
  const calls = unexpected.splice(0);
  if (calls.length === 0) return;
  throw new Error(`${when} wrote to the console. ${ADVICE}:\n  ${calls.join("\n  ")}`);
}

afterEach(({ task }) => {
  const calls = unexpected.splice(0);
  const before = earlier.get(task.id) ?? [];
  if (calls.length > 0) {
    // The output of an attempt that failed for another reason is a part of
    // that failure, and a retry may clear it.
    if (task.result?.state !== "fail") earlier.set(task.id, [...before, ...calls]);
    throw new Error(`This test wrote to the console. ${ADVICE}:\n  ${calls.join("\n  ")}`);
  }
  if (before.length > 0) {
    throw new Error(
      `An earlier attempt of this test wrote to the console, and a retry does not clear that. ${ADVICE}:\n  ${before.join("\n  ")}`,
    );
  }
});
// Output of an `afterAll` hook, or of a timer that fires after the last test.
afterAll(() => failOnOutput("This test file, after its last test,"));
