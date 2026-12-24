import { describe, expect, it } from "vitest";
import { waitFor } from "@testing-library/react";
import { renderHookWithProviders } from "../test/renderWithProviders";
import { useDerivedGithubSources } from "./useDerivedGithubSources";
import { server } from "../test/fake-server";

const FETCH_DERIVED_GITHUB_SOURCES = "GET /projects/:projectId/integration/derived-sources";

function sourcesOf(repo: string) {
  return { repos: [repo], projects: [], alertsRequested: [] };
}

// #1878: the line under the Repository field is about the repository in the
// field, saved or not.
describe("useDerivedGithubSources", () => {
  it("asks for the sources of the repository that it is given", async () => {
    server.answer(FETCH_DERIVED_GITHUB_SOURCES, sourcesOf("acme/new"));

    const { result } = renderHookWithProviders(() => useDerivedGithubSources("p1", "acme/new"));

    await waitFor(() => expect(result.current.data).toEqual(sourcesOf("acme/new")));
    expect(server.requests(FETCH_DERIVED_GITHUB_SOURCES)).toEqual([
      { path: "/projects/p1/integration/derived-sources?repo=acme%2Fnew" },
    ]);
  });

  it("has no sources of the old repository while it asks for a new one", async () => {
    server.answer(FETCH_DERIVED_GITHUB_SOURCES, sourcesOf("acme/old"));
    const { result, rerender } = renderHookWithProviders(
      ({ repo }: { repo: string }) => useDerivedGithubSources("p1", repo),
      { initialProps: { repo: "acme/old" } },
    );
    await waitFor(() => expect(result.current.data).toEqual(sourcesOf("acme/old")));

    const next = server.hold(FETCH_DERIVED_GITHUB_SOURCES);
    rerender({ repo: "acme/new" });

    expect(result.current.data).toBeUndefined();
    expect(result.current.isLoading).toBe(true);

    next.release(sourcesOf("acme/new"));
    await waitFor(() => expect(result.current.data).toEqual(sourcesOf("acme/new")));
  });

  it("asks nothing with no project", () => {
    renderHookWithProviders(() => useDerivedGithubSources(undefined, "acme/new"));

    expect(server.requests(FETCH_DERIVED_GITHUB_SOURCES)).toEqual([]);
  });
});
