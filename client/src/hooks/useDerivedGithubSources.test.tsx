// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { waitFor } from "@testing-library/react";
import { renderHookWithProviders } from "../test/renderWithProviders";
import { useDerivedGithubSources } from "./useDerivedGithubSources";

vi.mock("../lib/api");
import * as api from "../lib/api";

const fetchDerivedGithubSources = vi.mocked(api.fetchDerivedGithubSources);

function sourcesOf(repo: string) {
  return { repos: [repo], projects: [], alertsRequested: [] };
}

beforeEach(() => {
  vi.resetAllMocks();
});

// #1878: the line under the Repository field is about the repository in the
// field, saved or not.
describe("useDerivedGithubSources", () => {
  it("asks for the sources of the repository that it is given", async () => {
    fetchDerivedGithubSources.mockResolvedValue(sourcesOf("acme/new"));

    const { result } = renderHookWithProviders(() => useDerivedGithubSources("p1", "acme/new"));

    await waitFor(() => expect(result.current.data).toEqual(sourcesOf("acme/new")));
    expect(fetchDerivedGithubSources).toHaveBeenCalledWith("p1", "acme/new");
  });

  it("has no sources of the old repository while it asks for a new one", async () => {
    fetchDerivedGithubSources.mockResolvedValue(sourcesOf("acme/old"));
    const { result, rerender } = renderHookWithProviders(
      ({ repo }: { repo: string }) => useDerivedGithubSources("p1", repo),
      { initialProps: { repo: "acme/old" } },
    );
    await waitFor(() => expect(result.current.data).toEqual(sourcesOf("acme/old")));

    let answer: (value: ReturnType<typeof sourcesOf>) => void = () => {};
    fetchDerivedGithubSources.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    rerender({ repo: "acme/new" });

    expect(result.current.data).toBeUndefined();
    expect(result.current.isLoading).toBe(true);

    answer(sourcesOf("acme/new"));
    await waitFor(() => expect(result.current.data).toEqual(sourcesOf("acme/new")));
  });

  it("asks nothing with no project", () => {
    renderHookWithProviders(() => useDerivedGithubSources(undefined, "acme/new"));

    expect(fetchDerivedGithubSources).not.toHaveBeenCalled();
  });
});
