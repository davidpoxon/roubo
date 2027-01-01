import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";

/**
 *   loading  the updater has not answered yet
 *   missing  Roubo has not kept the notes, and could not get them
 *   known    the notes, which can have no text
 */
export type ReleaseNotesRead =
  { status: "loading" | "missing" } | { status: "known"; notes: RouboUpdateNotes };

const readOf = (notes: RouboUpdateNotes | "loading" | null | undefined): ReleaseNotesRead => {
  if (notes === "loading") return { status: "loading" };
  return notes ? { status: "known", notes } : { status: "missing" };
};

/**
 * The notes of a release from the updater, or from the fixture in place of it. The page asks
 * one time for each release, and again only for notes that it did not get: at the next select,
 * and after the next check that got the feed, which changes `checkedAt`.
 */
export function useReleaseNotes(
  version: string | undefined,
  checkedAt: string | undefined,
  fixture: UpdateScreenFixture | null,
): ReleaseNotesRead {
  const bridge = window.roubo?.updates;
  const isEnabled = bridge !== undefined && version !== undefined && !fixture;
  /** The check before the last request, so that a check during a request still asks again. */
  const askedAfter = useRef(checkedAt);
  const { data, isFetching, refetch } = useQuery({
    queryKey: ["release-notes", version],
    queryFn: () => {
      askedAfter.current = checkedAt;
      return bridge?.getNotes(version ?? "") ?? null;
    },
    enabled: isEnabled,
    // The updater keeps the notes, so it also gives them with no network.
    networkMode: "always",
    retry: false,
    staleTime: ({ state }) => (state.data ? Infinity : 0),
  });
  const isMissing = isEnabled && !data && !isFetching;
  useEffect(() => {
    if (isMissing && askedAfter.current !== checkedAt) void refetch();
  }, [checkedAt, isMissing, refetch]);
  if (fixture) return readOf(version === undefined ? null : fixture.notes?.[version]);
  return readOf(data ?? (isFetching ? "loading" : null));
}
