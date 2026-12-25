import { describe, it, expect, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import { makeQueryClient, renderHookWithProviders } from "../test/renderWithProviders";
import { useSaveIntegrationConfig } from "./useProjectIntegration";
import { server } from "../test/fake-server";
import { makeIntegration } from "../test/integration";

describe("useSaveIntegrationConfig", () => {
  it("invalidates the cut-list and integration queries after a successful save (#454)", async () => {
    server.answer("PUT /projects/:projectId/integration/config", makeIntegration());
    const queryClient = makeQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHookWithProviders(() => useSaveIntegrationConfig("demo"), {
      queryClient,
    });

    await result.current.mutateAsync({ excludedStatusCategories: ["Done"] });

    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["issues"] });
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["project-integration", "demo"] });
  });
});
