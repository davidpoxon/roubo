// The issues of a project, for a test that replaces the module `hooks/useIssues`
// with a mock.
import { vi } from "vitest";
import type { NormalizedIssue } from "@roubo/shared";
import { useIssues } from "../hooks/useIssues";

type IssuesResult = ReturnType<typeof useIssues>;

/** A page of issues and the cursor of the page after it. */
export interface IssuesPage {
  items: NormalizedIssue[];
  nextCursor: string | null;
}

/** What `useIssues` gives after it read a project with no issue. */
export function issuesResult(overrides: Partial<IssuesResult> = {}): IssuesResult {
  return {
    issues: [],
    isLoading: false,
    nextCursor: null,
    error: null,
    stalled: false,
    walkTruncated: null,
    stale: false,
    snapshotCapturedAt: null,
    excludedCount: 0,
    isRefetching: false,
    dataUpdatedAt: 0,
    cacheStatus: null,
    refresh: vi.fn(),
    ...overrides,
  };
}

/** `useIssues` gives the page of its cursor, and `page1` when it has none. */
export function mockIssuePages(pages: Record<string, IssuesPage>): void {
  vi.mocked(useIssues).mockImplementation((_projectId, _filters, _pageSize, cursor) => {
    const { items: issues, nextCursor } = pages[cursor ?? "page1"];
    return issuesResult({ issues, nextCursor });
  });
}
