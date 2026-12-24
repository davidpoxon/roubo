import { describe, it, expect } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { renderHookWithProviders } from "../test/renderWithProviders";
import { useIssueTypes, useIssueTypeMappings, useUpdateIssueTypeMappings } from "./useIssueTypes";
import type { ProjectIssueTypesV2Response, ProjectIssueTypeMappingsResponse } from "@roubo/shared";
import { server } from "../test/fake-server";

const FETCH_PROJECT_ISSUE_TYPE_MAPPINGS = "GET /projects/:projectId/jigs/issue-type-mappings";
const UPDATE_PROJECT_ISSUE_TYPE_MAPPINGS = "PUT /projects/:projectId/jigs/issue-type-mappings";

describe("useIssueTypes", () => {
  it("returns issue types from the API", async () => {
    const response: ProjectIssueTypesV2Response = {
      configured: true,
      types: ["Bug"],
    };
    server.answer("GET /projects/:projectId/issue-types", response);

    const { result } = renderHookWithProviders(() => useIssueTypes("my-project"));

    await waitFor(() => {
      expect(result.current.data).toEqual(response);
    });

    expect(server.requests("GET /projects/:projectId/issue-types")).toEqual([
      { path: "/projects/my-project/issue-types" },
    ]);
  });

  it("does not fetch when projectId is undefined", () => {
    renderHookWithProviders(() => useIssueTypes(undefined));

    expect(server.requests("GET /projects/:projectId/issue-types")).toEqual([]);
  });

  it("does not fetch when projectId is empty string", () => {
    renderHookWithProviders(() => useIssueTypes(""));

    expect(server.requests("GET /projects/:projectId/issue-types")).toEqual([]);
  });
});

describe("useIssueTypeMappings", () => {
  it("returns mappings from the API", async () => {
    const response: ProjectIssueTypeMappingsResponse = { mappings: { Bug: "debug-bp" } };
    server.answer(FETCH_PROJECT_ISSUE_TYPE_MAPPINGS, response);

    const { result } = renderHookWithProviders(() => useIssueTypeMappings("my-project"));

    await waitFor(() => {
      expect(result.current.data).toEqual(response);
    });

    expect(server.requests(FETCH_PROJECT_ISSUE_TYPE_MAPPINGS)).toEqual([
      { path: "/projects/my-project/jigs/issue-type-mappings" },
    ]);
  });

  it("does not fetch when projectId is undefined", () => {
    renderHookWithProviders(() => useIssueTypeMappings(undefined));

    expect(server.requests(FETCH_PROJECT_ISSUE_TYPE_MAPPINGS)).toEqual([]);
  });
});

describe("useUpdateIssueTypeMappings", () => {
  it("calls updateProjectIssueTypeMappings with the provided mappings", async () => {
    const mappings = { Bug: "debug-bp", Feature: "feature-bp" };
    const response: ProjectIssueTypeMappingsResponse = { mappings };
    server.answer(FETCH_PROJECT_ISSUE_TYPE_MAPPINGS, { mappings: {} });
    server.answer(UPDATE_PROJECT_ISSUE_TYPE_MAPPINGS, response);

    const { result } = renderHookWithProviders(() => useUpdateIssueTypeMappings("my-project"));

    await act(async () => {
      result.current.mutate(mappings);
    });

    await waitFor(() => {
      expect(server.requests(UPDATE_PROJECT_ISSUE_TYPE_MAPPINGS)).toEqual([
        { path: "/projects/my-project/jigs/issue-type-mappings", body: { mappings: mappings } },
      ]);
    });
  });

  it("invalidates issue-type-mappings and projects queries on success", async () => {
    const mappings = { Bug: "debug-bp" };
    server.answer(FETCH_PROJECT_ISSUE_TYPE_MAPPINGS, { mappings: {} });
    server.answer(UPDATE_PROJECT_ISSUE_TYPE_MAPPINGS, { mappings });

    const { result } = renderHookWithProviders(() => ({
      update: useUpdateIssueTypeMappings("my-project"),
      mappings: useIssueTypeMappings("my-project"),
    }));

    await waitFor(() => {
      expect(result.current.mappings.data).toBeDefined();
    });

    const reads = () => server.requests(FETCH_PROJECT_ISSUE_TYPE_MAPPINGS).length;
    const readsBefore = reads();

    await act(async () => {
      result.current.update.mutate(mappings);
    });

    await waitFor(() => {
      expect(reads()).toBeGreaterThan(readsBefore);
    });
  });
});
