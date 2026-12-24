import { useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";

/** What a polled read answered last: nothing yet, an error, or data. */
export type Answer<T> =
  | (Waiting<true> & { isError: false; isSuccess: false; data: undefined; error: null })
  | (Waiting<false> & { isError: true; isSuccess: false; data: T | undefined; error: Error })
  | (Waiting<false> & { isError: false; isSuccess: true; data: T; error: null });

/** The two names that a surface knows a first read by. */
interface Waiting<W extends boolean> {
  isPending: W;
  isLoading: W;
}

const waiting = { isPending: true, isLoading: true } as const;
const answered = { isPending: false, isLoading: false } as const;

/**
 * The last answer of a query, held while the query reads again.
 *
 * A query that holds no data goes back to pending on each refetch and drops its
 * error. For a read on an interval that is wrong when the error is the answer
 * (no delivery record yet, no such bench): the surface would fall back to
 * "Reading..." every few seconds, and unmount what it shows and lose its state
 * with it.
 */
export function useHeldAnswer<T>(query: UseQueryResult<T>): Answer<T> {
  // `errorUpdatedAt` stays on the query while it reads again, so it names the
  // error, and an error of another query is not taken for this one.
  const [held, setHeld] = useState<{ error: Error; at: number }>();
  if (query.isError && held?.at !== query.errorUpdatedAt) {
    setHeld({ error: query.error, at: query.errorUpdatedAt });
  }
  // Placeholder data is the answer of an earlier query, so it does not replace
  // the error either.
  const reading = query.isPending || query.isPlaceholderData;
  if (reading && held !== undefined && held.at === query.errorUpdatedAt) {
    return { ...answered, isError: true, isSuccess: false, data: undefined, error: held.error };
  }
  if (query.isSuccess) {
    return { ...answered, isError: false, isSuccess: true, data: query.data, error: null };
  }
  if (query.isError) {
    return { ...answered, isError: true, isSuccess: false, data: query.data, error: query.error };
  }
  return { ...waiting, isError: false, isSuccess: false, data: undefined, error: null };
}
