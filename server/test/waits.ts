import { vi } from "vitest";

// The waits of the server tests (#1911, #1935). A test does not sleep for a time
// that its author picked. It waits for a condition. When the assertion is that
// nothing happened, it waits for quiet, and the length of the quiet follows the
// timings that the test gave the code. Only the `waits.ts` of a package may wait
// on a timer outside a loop (`eslint.config.js`).

const POLL_MS = 10;

/**
 * Poll `pred` until it holds or the deadline passes, and say which. For a step
 * that a test tries again when it did not work, such as a rename whose event
 * the system can drop.
 */
export async function waitUntil(pred: () => boolean, timeoutMs: number): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (!pred()) {
    if (Date.now() > end) return false;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return true;
}

/**
 * How long a wait for a condition may take, the same in every test file (#1726). A
 * file event or a new process can take seconds on a machine that runs the whole
 * suite. A wait ends when its condition holds, so a long budget costs a test that
 * passes nothing. The timeout of an `int` test (`vitest.config.ts`) is longer, so
 * that the message of the wait shows.
 */
const WAIT_MS = 10_000;

/**
 * Make the `waitFor` of one test file. `waitFor(pred)` polls `pred` until it
 * holds, and throws after the deadline with `detail()` in the message, so a
 * timeout shows what the watch did do. Give a time only for a wait of another
 * kind, such as the start of a whole server.
 */
export function makeWaitFor(
  detail: () => string,
  defaultTimeoutMs = WAIT_MS,
): (pred: () => boolean, timeoutMs?: number) => Promise<void> {
  return async function waitFor(pred, timeoutMs = defaultTimeoutMs) {
    if (!(await waitUntil(pred, timeoutMs))) {
      throw new Error(`timed out after ${timeoutMs} ms; ${detail()}`);
    }
  };
}

/** The timings of the watch under test, as the test set them. */
export interface WatchTimings {
  /**
   * The trailing settle window of the watch, or the first restart backoff of a
   * plugin supervisor.
   */
  settleMs: number;
  /**
   * A poll of the watch that stands between the last step of the test and
   * what the watch does about it: the lifecycle poll, for a change that sent
   * no event or a directory that went away, or the poll of a gate that the
   * run waits on. Leave it out when an event alone starts the run.
   */
  pollMs?: number;
}

// The time for an event to arrive and for the run after the settle window to
// end. chokidar holds an unlink event for 100 ms, and on macOS an event for a
// new directory takes about 50 ms, so a shorter margin would miss the run that
// a delete starts. A quiet that is too short before an assertion that nothing
// happened cannot fail the test: it can only miss a run that came late.
const QUIET_MARGIN_MS = 150;

/**
 * Wait for quiet: until a watch or a supervisor with these timings has done all
 * that it is going to do about what the test did last. That is one poll, when
 * the test names one, then one settle window, then a margin. Use it before an
 * assertion that the watch did nothing, or nothing more, and before a step that
 * needs the watch to have seen the step before it.
 */
export function quiet(timings: WatchTimings): Promise<void> {
  const ms = (timings.pollMs ?? 0) + timings.settleMs + QUIET_MARGIN_MS;
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * One turn of the event loop: each promise that is ready goes on, with all that
 * follows from it. Use it when everything that the code waits for is a mock that
 * has its answer. It is too short for a process, a file or a timer.
 */
export function oneTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * The time that a fake takes to answer. It runs on the fake clock of the test
 * only, so that a slow answer costs the suite nothing and a loaded machine
 * cannot change the order.
 */
export function answerAfter(ms: number): Promise<void> {
  if (ms > 0 && !vi.isFakeTimers()) {
    throw new Error("A fake answers late on a fake clock only: call vi.useFakeTimers first.");
  }
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

/** Poll `pred` until it holds, and throw after the deadline. For a file whose timeout needs no detail. */
export const waitFor = makeWaitFor(() => "the condition did not hold");

/** Put the intervals on a fake clock, and leave each other timer on the real one. */
export function fakeIntervals(): void {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
}
