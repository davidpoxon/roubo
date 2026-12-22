import type { QueryClient } from "@tanstack/react-query";

/**
 * Refetch what a project shows from its integration plugin, after a prompt of
 * the project page made the plugin usable: the missing plugin prompt installed
 * it, or the enable prompt enabled it (#1869).
 *
 * The cut list ran its query while the plugin was not usable, and holds that
 * error. Without this it stays on "Integration not available" until the user
 * presses Retry or loads the page again.
 */
export function invalidateIssueSourceQueries(queryClient: QueryClient, projectId: string): void {
  // Each key is a query of the project that its integration plugin answers.
  const keys = [
    ["project-integration", projectId],
    ["issues", projectId],
    ["filter-facets", projectId],
    ["sort-fields", projectId],
    ["facet-options", projectId],
    ["issue-types", projectId],
    ["integration-source-candidates", projectId],
    ["integration-status-categories", projectId],
    ["github-derived-sources", projectId],
    ["source-options", projectId],
    ["bench-issue", projectId],
  ];
  for (const queryKey of keys) {
    void queryClient.invalidateQueries({ queryKey });
  }
}
