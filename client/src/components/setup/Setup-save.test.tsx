/**
 * A save on the project setup page in edit mode, against a real query client
 * and the real project and setup hooks. The save routes re-parse roubo.yaml on
 * the server and stay silent for the app's own write, so the page must not
 * follow a save with the manual reload route, which logs and notifies.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Routes, Route } from "react-router";
import { renderWithProviders, makeQueryClient } from "../../test/renderWithProviders";
import Setup from "./Setup";
import { makeConfig } from "../../../../shared/test/config";
import { server } from "../../test/fake-server";
import { makeProject } from "../../test/projects";

vi.mock("../../hooks/useSetup", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../hooks/useSetup")>();
  const mutation = () => ({ mutate: vi.fn(), isPending: false });
  return {
    ...actual,
    useScanRepo: () => ({ data: undefined, isLoading: false }),
    useEnvKeys: () => ({ data: undefined }),
    useValidateConfig: mutation,
  };
});
vi.mock("../../hooks/useBenches", () => ({
  useProjectBenches: () => ({ data: [], isLoading: false }),
}));
vi.mock("../../hooks/useProjectSettings", () => ({
  useProjectSettings: () => ({ settings: null, isLoading: false }),
}));
vi.mock("./SetupGuided", () => ({
  default: ({
    onSave,
    onModeChange,
  }: {
    onSave: () => void;
    onModeChange?: (mode: string) => void;
  }) => (
    <div>
      <button onClick={onSave}>Save</button>
      <button onClick={() => onModeChange?.("yaml")}>Switch Mode</button>
    </div>
  ),
}));

const config = makeConfig({
  project: { name: "lantern", displayName: "Lantern", repo: "org/lantern" },
  components: {},
});
const yaml = "project:\n  name: lantern\n";

function renderEditSetup() {
  const queryClient = makeQueryClient();
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  renderWithProviders(
    <MemoryRouter initialEntries={["/projects/lantern/settings/setup"]}>
      <Routes>
        <Route path="/projects/:projectId/settings/setup" element={<Setup />} />
      </Routes>
    </MemoryRouter>,
    { queryClient },
  );
  const invalidatedKeys = () => invalidate.mock.calls.map(([arg]) => arg?.queryKey);
  return { invalidatedKeys };
}

beforeEach(() => {
  server.answer("GET /projects", [
    makeProject({ id: "lantern", repoPath: "/repo/lantern", config }),
  ]);
  server.answer("GET /projects/:projectId/config/raw", { yaml });
  server.answer("POST /projects/save-config", { path: "/repo/lantern", config });
  server.answer("PUT /projects/:projectId/config/raw", { path: "/repo/lantern" });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("Setup save in edit mode", () => {
  it("HR-TC-041 a guided save does not call the reload route and refreshes projects and raw-config", async () => {
    const { invalidatedKeys } = renderEditSetup();
    await waitFor(() => expect(server.requests("GET /projects")).toHaveLength(1));
    await waitFor(() =>
      expect(server.requests("GET /projects/:projectId/config/raw")).toHaveLength(1),
    );

    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(server.requests("POST /projects/save-config")).toHaveLength(1));
    await waitFor(() =>
      expect(invalidatedKeys()).toEqual(
        expect.arrayContaining([["projects"], ["raw-config", "lantern"]]),
      ),
    );
    expect(server.requests("POST /projects/:projectId/reload-config")).toEqual([]);
  });

  it("HR-TC-041 a raw YAML save does not call the reload route and refreshes projects and raw-config", async () => {
    const { invalidatedKeys } = renderEditSetup();
    await waitFor(() =>
      expect(server.requests("GET /projects/:projectId/config/raw")).toHaveLength(1),
    );

    await userEvent.click(screen.getByRole("button", { name: "Switch Mode" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(server.requests("PUT /projects/:projectId/config/raw")).toEqual([
        { path: "/projects/lantern/config/raw", body: { yaml: "project:\n  name: lantern\n" } },
      ]),
    );
    await waitFor(() =>
      expect(invalidatedKeys()).toEqual(
        expect.arrayContaining([["projects"], ["raw-config", "lantern"]]),
      ),
    );
    expect(server.requests("POST /projects/save-config")).toEqual([]);
    expect(server.requests("POST /projects/:projectId/reload-config")).toEqual([]);
  });
});
