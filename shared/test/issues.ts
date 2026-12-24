import type { NormalizedIssue } from "../types.js";

/** An open issue of github.com with no relation. Its id is in its address and its title. */
export function makeIssue(overrides: Partial<NormalizedIssue> = {}): NormalizedIssue {
  const externalId = overrides.externalId ?? "1";
  return {
    integrationId: "github-com",
    externalId,
    externalUrl: `https://github.com/org/repo/issues/${externalId}`,
    title: `Issue ${externalId}`,
    body: null,
    currentState: "open",
    allowedTransitions: [],
    assignees: [],
    labels: [],
    issueType: null,
    blocks: [],
    blockedBy: [],
    updatedAt: "2024-01-01T00:00:00Z",
    raw: null,
    ...overrides,
  };
}
