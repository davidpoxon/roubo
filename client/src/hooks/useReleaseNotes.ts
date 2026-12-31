import { useQuery } from "@tanstack/react-query";
import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";

/**
 * The notes of a release from the updater, or from the fixture in place of it. Null until
 * they are there, and when Roubo has none. The page asks one time for each release, and
 * again only for notes that it did not get.
 */
export function useReleaseNotes(
  version: string | undefined,
  fixture: UpdateScreenFixture | null,
): RouboUpdateNotes | null {
  const bridge = window.roubo?.updates;
  const { data } = useQuery({
    queryKey: ["release-notes", version],
    queryFn: () => bridge?.getNotes(version ?? "") ?? null,
    enabled: bridge !== undefined && version !== undefined && !fixture,
    // The updater keeps the notes, so it also gives them with no network.
    networkMode: "always",
    retry: false,
    staleTime: ({ state }) => (state.data ? Infinity : 0),
  });
  if (fixture) return (version !== undefined && fixture.notes?.[version]) || null;
  return data ?? null;
}
