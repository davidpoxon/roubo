import { useQuery } from "@tanstack/react-query";
import * as api from "../lib/api";

/**
 * Read-only preview of the sources Roubo will derive from a repository (the
 * root + every resolvable submodule of the project). Drives the small "Roubo
 * will pull from" line rendered under the Repository field in the github-com
 * Configure modal.
 *
 * `repo` is the repository in that field, which the user may not have saved
 * yet (#1878). Each repository has its own entry in the cache, so the line of
 * one repository never shows for another.
 *
 * The server hits GitHub on each call but the response shape is small, so the
 * hook stays in cache for 30s; React Query will revalidate in the background
 * when the user re-opens the modal or after a successful field save (which
 * invalidates the `["github-derived-sources", projectId]` key).
 */
export function useDerivedGithubSources(projectId: string | undefined, repo?: string) {
  return useQuery({
    queryKey: ["github-derived-sources", projectId, repo ?? null],
    queryFn: () => api.fetchDerivedGithubSources(projectId as string, repo),
    enabled: !!projectId,
    staleTime: 30_000,
  });
}
