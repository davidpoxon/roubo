import { useCallback, useEffect, useState } from "react";

/**
 * How long a hold lasts. It is above the usual double-click time of the
 * systems, 500 ms, and short for a person who reads before the next press.
 */
export const PRESS_HOLD_MS = 1000;

/**
 * A short hold after a press that puts another action under the pointer and
 * the focus. The second click of a double click, or a second Enter, then does
 * not start that other action.
 *
 * `held` is true from `hold()` on, for `PRESS_HOLD_MS`. Give the button
 * `aria-disabled` and ignore its press while it is held: a button with
 * `isDisabled` loses the focus.
 */
export function usePressHold(): { held: boolean; hold: () => void } {
  // Each call of `hold` is a new object, so a second one starts the time again.
  const [token, setToken] = useState<object | null>(null);

  useEffect(() => {
    if (token === null) return;
    const id = setTimeout(() => setToken(null), PRESS_HOLD_MS);
    return () => clearTimeout(id);
  }, [token]);

  const hold = useCallback(() => setToken({}), []);
  return { held: token !== null, hold };
}
