import { act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";

/**
 * Put the timers on a fake clock that also runs with real time, so `waitFor`
 * still polls and a test lets a production timing pass with `passTime` and no
 * wait for it. Call it before the code under test arms its timer, and call
 * `vi.useRealTimers()` after the test.
 */
export function useFakeClock(): void {
  vi.useFakeTimers({ shouldAdvanceTime: true });
}

/** Let `ms` pass on the fake clock, inside `act`, so React takes in what the timers did. */
export async function passTime(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** `useFakeClock`, and a user whose pauses run on that clock. */
export function useFakeClockUser() {
  useFakeClock();
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
}
