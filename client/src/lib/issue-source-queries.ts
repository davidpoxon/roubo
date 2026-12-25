import type { QueryClient, QueryKey } from "@tanstack/react-query";

/** The integration of a project: its plugin, the status of the plugin, and its config. */
const PROJECT_INTEGRATION_KEY: QueryKey = ["project-integration"];

/**
 * What each project shows from its integration plugin: the integration of the
 * project, and the queries that the plugin answers. Each key is the first part
 * of the key of a query, so it matches that query of every project.
 */
export const ISSUE_SOURCE_QUERY_KEYS: QueryKey[] = [
  PROJECT_INTEGRATION_KEY,
  ["issues"],
  ["filter-facets"],
  ["sort-fields"],
  ["facet-options"],
  ["issue-types"],
  ["integration-source-candidates"],
  ["integration-status-categories"],
  ["github-derived-sources"],
  ["source-options"],
  ["bench-issue"],
];

/**
 * Mark the queries of these keys as stale, so that each one on screen loads
 * again now and each other one at its next render.
 *
 * The integration of a project is the exception. The page of a project decides
 * its prompts from the copy in the cache, so a project that is not on screen
 * gets its new copy now too. At its next render, the old status of the plugin
 * would show first (#1873, #1881).
 */
export function refreshQueries(queryClient: QueryClient, queryKeys: QueryKey[]): void {
  for (const queryKey of queryKeys) {
    void queryClient.invalidateQueries({ queryKey });
  }
  if (queryKeys.includes(PROJECT_INTEGRATION_KEY)) {
    void queryClient.refetchQueries({ queryKey: PROJECT_INTEGRATION_KEY, type: "inactive" });
  }
}

/**
 * Refresh what each project shows from its integration plugin, after a plugin
 * action: an enable, a disable, a restart, an install or an uninstall. A
 * plugin is the same for each project, so each project is refreshed.
 *
 * The integration of a project carries the status of its plugin and stays
 * fresh for 30 seconds, so without this the project page keeps the old status
 * for that time (#1873). The cut list ran its query while the plugin was not
 * usable, and holds that error. Without this it stays on "Integration not
 * available" until the user presses Retry or loads the page again (#1869).
 */
export function invalidateIssueSourceQueries(queryClient: QueryClient): void {
  refreshQueries(queryClient, ISSUE_SOURCE_QUERY_KEYS);
}
