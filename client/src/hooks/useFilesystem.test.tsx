import { describe, it, expect } from "vitest";
import { waitFor } from "@testing-library/react";
import { renderHookWithProviders } from "../test/renderWithProviders";
import { useBrowseDirectory } from "./useFilesystem";
import { server } from "../test/fake-server";

describe("useBrowseDirectory", () => {
  it("is disabled when enabled is false", () => {
    const { result } = renderHookWithProviders(() => useBrowseDirectory("/tmp", false, false));
    expect(result.current.fetchStatus).toBe("idle");
    expect(server.requests("GET /filesystem/browse")).toEqual([]);
  });

  it("calls browseDirectory with correct args when enabled", async () => {
    const browseResult = {
      path: "/home",
      entries: [{ name: "proj", path: "/home/proj", hasGit: true }],
    };
    server.answer("GET /filesystem/browse", browseResult);
    const { result } = renderHookWithProviders(() => useBrowseDirectory("/home", true, true));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("GET /filesystem/browse")).toEqual([
      { path: "/filesystem/browse?path=%2Fhome&showHidden=true" },
    ]);
    expect(result.current.data).toEqual(browseResult);
  });

  it("asks with no path when it has none", async () => {
    const browseResult = { path: "~", entries: [] };
    server.answer("GET /filesystem/browse", browseResult);
    const { result } = renderHookWithProviders(() => useBrowseDirectory(undefined, false, true));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("GET /filesystem/browse")).toEqual([{ path: "/filesystem/browse" }]);
  });
});
