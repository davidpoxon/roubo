import type { QueryClient } from "@tanstack/react-query";

/**
 * The queries of a project that its integration plugin answers, each by the
 * first part of its key. The second part of each key is the project.
 */
const ISSUE_SOURCE_QUERIES = [
  "project-integration",
  "issues",
  "filter-facets",
  "sort-fields",
  "facet-options",
  "issue-types",
  "integration-source-candidates",
  "integration-status-categories",
  "github-derived-sources",
  "source-options",
  "bench-issue",
] as const;

/**
 * Refetch what each project shows from its integration plugin, after a plugin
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
  for (const name of ISSUE_SOURCE_QUERIES) {
    void queryClient.invalidateQueries({ queryKey: [name] });
  }
}
