import { useEffect, useState } from "react";

/**
 * `value`, after it has stayed the same for `delayMs`. The first value comes
 * with no wait. Use it for a value that the user types and that starts a
 * request, so that the request waits for the typing to stop.
 */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [settled, setSettled] = useState(value);

  useEffect(() => {
    const id = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(id);
  }, [value, delayMs]);

  return settled;
}
