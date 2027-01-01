import { useEffect } from "react";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, renderHook, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, MemoryRouter, RouterProvider, useBlocker } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ProjectSidebar from "./ProjectSidebar";
import { RegisterProjectModalProvider } from "./RegisterProjectModalProvider";
import type { UseQueryResult } from "@tanstack/react-query";
import type { Answer } from "../hooks/useHeldAnswer";
import type { RegisteredProject, Bench } from "@roubo/shared";
import { server } from "../test/fake-server";
import { wait, waitingBench } from "../test/pile";
import { renderWithProviders } from "../test/renderWithProviders";
import { endReturn, hidePile, usePileVisibility } from "./pile/usePileVisibility";

vi.mock("../hooks/useProjects");
vi.mock("../hooks/useBenches");
vi.mock("./RegisterProjectModal", () => ({
  default: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div data-testid="register-modal">Register modal</div> : null,
}));

import { useProjects } from "../hooks/useProjects";
import { useAllBenches } from "../hooks/useBenches";
import { makeProject, makeBench } from "../test/projects";

const mockedUseProjects = vi.mocked(useProjects);
const mockedUseAllBenches = vi.mocked(useAllBenches);

function renderSidebar(initialPath = "/") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialPath]}>
        <RegisterProjectModalProvider>
          <ProjectSidebar />
        </RegisterProjectModalProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** A page with unsaved changes, whose user always chooses to stay. */
function UnsavedPage() {
  const blocker = useBlocker(true);
  useEffect(() => blocker.reset?.(), [blocker]);
  return null;
}

function stubNoData() {
  mockedUseProjects.mockReturnValue({ data: undefined } as unknown as UseQueryResult<
    RegisteredProject[]
  >);
  mockedUseAllBenches.mockReturnValue({ data: undefined } as unknown as Answer<Bench[]>);
}

beforeEach(() => {
  localStorage.clear();
});

describe("ProjectSidebar", () => {
  it("renders All Benches, Projects, Settings and Updates nav items", () => {
    stubNoData();
    renderSidebar();
    expect(screen.getByText("All Benches")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Projects" })).toBeInTheDocument();
    expect(screen.getByText("Settings")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Updates" })).toBeInTheDocument();
  });

  it("marks All Benches as the current page on the root path", () => {
    stubNoData();
    renderSidebar("/");
    expect(screen.getByText("All Benches").closest("button")).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("button", { name: "Projects" })).not.toHaveAttribute("aria-current");
  });

  it("navigates to the All Benches view when All Benches is pressed", async () => {
    stubNoData();
    renderSidebar("/settings");
    await userEvent.click(screen.getByText("All Benches"));
    expect(screen.getByText("All Benches").closest("button")).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("opens the update page from the full sidebar and from the icon rail", async () => {
    stubNoData();
    const { unmount } = renderSidebar();
    await userEvent.click(screen.getByRole("button", { name: "Updates" }));
    expect(screen.getByRole("button", { name: "Updates", current: "page" })).toBeInTheDocument();
    unmount();

    renderSidebar();
    await userEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    await userEvent.click(screen.getByRole("button", { name: "Updates" }));
    expect(screen.getByRole("button", { name: "Updates", current: "page" })).toBeInTheDocument();
  });

  describe("Projects header", () => {
    it("navigates to the projects overview when pressed", async () => {
      mockedUseProjects.mockReturnValue({ data: [makeProject()] } as unknown as UseQueryResult<
        RegisteredProject[]
      >);
      mockedUseAllBenches.mockReturnValue({ data: [] } as unknown as Answer<Bench[]>);
      renderSidebar("/");
      const header = screen.getByRole("button", { name: "Projects" });
      expect(header).not.toHaveAttribute("aria-current");
      await userEvent.click(header);
      expect(screen.getByRole("button", { name: "Projects" })).toHaveAttribute(
        "aria-current",
        "page",
      );
      expect(screen.getByText("All Benches").closest("button")).not.toHaveAttribute("aria-current");
    });

    it("is selected on the projects overview but not on a single project", () => {
      mockedUseProjects.mockReturnValue({ data: [makeProject()] } as unknown as UseQueryResult<
        RegisteredProject[]
      >);
      mockedUseAllBenches.mockReturnValue({ data: [] } as unknown as Answer<Bench[]>);
      const { unmount } = renderSidebar("/projects");
      expect(screen.getByRole("button", { name: "Projects" })).toHaveAttribute(
        "aria-current",
        "page",
      );
      unmount();
      renderSidebar("/projects/proj-1");
      expect(screen.getByRole("button", { name: "Projects" })).not.toHaveAttribute("aria-current");
    });

    it("renders even when no projects are registered", () => {
      mockedUseProjects.mockReturnValue({ data: [] } as unknown as UseQueryResult<
        RegisteredProject[]
      >);
      mockedUseAllBenches.mockReturnValue({ data: [] } as unknown as Answer<Bench[]>);
      renderSidebar();
      expect(screen.getByRole("button", { name: "Projects" })).toBeInTheDocument();
      expect(screen.queryByLabelText("Register project")).not.toBeInTheDocument();
    });
  });

  it("renders project displayName when available", () => {
    mockedUseProjects.mockReturnValue({ data: [makeProject()] } as unknown as UseQueryResult<
      RegisteredProject[]
    >);
    mockedUseAllBenches.mockReturnValue({ data: [] } as unknown as Answer<Bench[]>);
    renderSidebar();
    expect(screen.getByText("My Project")).toBeInTheDocument();
  });

  it("falls back to project id when displayName is absent", () => {
    mockedUseProjects.mockReturnValue({
      data: [makeProject({ config: undefined })],
    } as unknown as UseQueryResult<RegisteredProject[]>);
    mockedUseAllBenches.mockReturnValue({ data: [] } as unknown as Answer<Bench[]>);
    renderSidebar();
    expect(screen.getByText("proj-1")).toBeInTheDocument();
  });

  it("shows bench count badge when project has benches", () => {
    mockedUseProjects.mockReturnValue({ data: [makeProject()] } as unknown as UseQueryResult<
      RegisteredProject[]
    >);
    mockedUseAllBenches.mockReturnValue({
      data: [makeBench(), makeBench({ id: 2, branch: "feat/other" })],
    } as unknown as Answer<Bench[]>);
    renderSidebar();
    expect(screen.getByText("2")).toBeInTheDocument();
  });

  it("does not show bench count badge when project has no benches", () => {
    mockedUseProjects.mockReturnValue({ data: [makeProject()] } as unknown as UseQueryResult<
      RegisteredProject[]
    >);
    mockedUseAllBenches.mockReturnValue({ data: [] } as unknown as Answer<Bench[]>);
    renderSidebar();
    expect(screen.queryByText("0")).toBeNull();
  });

  it("renders bench branch name nested under project", () => {
    mockedUseProjects.mockReturnValue({ data: [makeProject()] } as unknown as UseQueryResult<
      RegisteredProject[]
    >);
    mockedUseAllBenches.mockReturnValue({
      data: [makeBench({ branch: "feat/my-feature" })],
    } as unknown as Answer<Bench[]>);
    renderSidebar();
    expect(screen.getByText("feat/my-feature")).toBeInTheDocument();
  });

  it("names the status of a bench on its dot", () => {
    mockedUseProjects.mockReturnValue({ data: [makeProject()] } as unknown as UseQueryResult<
      RegisteredProject[]
    >);
    mockedUseAllBenches.mockReturnValue({
      data: [makeBench({ status: "preparing" })],
    } as unknown as Answer<Bench[]>);
    renderSidebar();
    expect(screen.getByRole("img", { name: "preparing" })).toBeInTheDocument();
  });

  it("marks the project as the current page on its own path", () => {
    mockedUseProjects.mockReturnValue({ data: [makeProject()] } as unknown as UseQueryResult<
      RegisteredProject[]
    >);
    mockedUseAllBenches.mockReturnValue({ data: [] } as unknown as Answer<Bench[]>);
    renderSidebar("/projects/proj-1");
    expect(screen.getByText("My Project").closest("button")).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("does not mark the project as current on the path of one of its benches", () => {
    mockedUseProjects.mockReturnValue({ data: [makeProject()] } as unknown as UseQueryResult<
      RegisteredProject[]
    >);
    mockedUseAllBenches.mockReturnValue({
      data: [makeBench({ id: 1 })],
    } as unknown as Answer<Bench[]>);
    renderSidebar("/projects/proj-1/benches/1");
    expect(screen.getByText("My Project").closest("button")).not.toHaveAttribute("aria-current");
  });

  it("marks the bench as the current page on its own path, and no other bench", () => {
    mockedUseProjects.mockReturnValue({ data: [makeProject()] } as unknown as UseQueryResult<
      RegisteredProject[]
    >);
    mockedUseAllBenches.mockReturnValue({
      data: [
        makeBench({ id: 1, branch: "feat/my-feature" }),
        makeBench({ id: 2, branch: "feat/other" }),
      ],
    } as unknown as Answer<Bench[]>);
    renderSidebar("/projects/proj-1/benches/1");
    expect(screen.getByText("feat/my-feature").closest("button")).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByText("feat/other").closest("button")).not.toHaveAttribute("aria-current");
  });

  it("does not render benches from one project under another project", () => {
    const projectA = makeProject({
      id: "proj-a",
      config: {
        project: { displayName: "Project A", name: "proj-a", repo: "" },
      } as RegisteredProject["config"],
    });
    const projectB = makeProject({
      id: "proj-b",
      config: {
        project: { displayName: "Project B", name: "proj-b", repo: "" },
      } as RegisteredProject["config"],
    });
    mockedUseProjects.mockReturnValue({ data: [projectA, projectB] } as unknown as UseQueryResult<
      RegisteredProject[]
    >);
    mockedUseAllBenches.mockReturnValue({
      data: [
        makeBench({ id: 1, projectId: "proj-a", branch: "feat/alpha" }),
        makeBench({ id: 2, projectId: "proj-b", branch: "feat/beta" }),
      ],
    } as unknown as Answer<Bench[]>);
    renderSidebar();

    const projectASection = screen.getByText("Project A").closest("div");
    if (!projectASection) throw new Error("expected project A section");
    const projectBSection = screen.getByText("Project B").closest("div");
    if (!projectBSection) throw new Error("expected project B section");

    expect(projectASection.querySelector('button[class*="pl-7"]')?.textContent).toContain(
      "feat/alpha",
    );
    expect(projectASection).not.toHaveTextContent("feat/beta");
    expect(projectBSection.querySelector('button[class*="pl-7"]')?.textContent).toContain(
      "feat/beta",
    );
    expect(projectBSection).not.toHaveTextContent("feat/alpha");
  });

  describe("register project entry points", () => {
    it('shows "+" icon button next to Projects heading when projects exist', () => {
      mockedUseProjects.mockReturnValue({ data: [makeProject()] } as unknown as UseQueryResult<
        RegisteredProject[]
      >);
      mockedUseAllBenches.mockReturnValue({ data: [] } as unknown as Answer<Bench[]>);
      renderSidebar();
      expect(screen.getByLabelText("Register project")).toBeInTheDocument();
    });

    it('opens register modal when "+" icon button is pressed', async () => {
      mockedUseProjects.mockReturnValue({ data: [makeProject()] } as unknown as UseQueryResult<
        RegisteredProject[]
      >);
      mockedUseAllBenches.mockReturnValue({ data: [] } as unknown as Answer<Bench[]>);
      renderSidebar();
      await userEvent.click(screen.getByLabelText("Register project"));
      expect(screen.getByTestId("register-modal")).toBeInTheDocument();
    });

    it('shows "+ Register project" row button when projects exist', () => {
      mockedUseProjects.mockReturnValue({ data: [makeProject()] } as unknown as UseQueryResult<
        RegisteredProject[]
      >);
      mockedUseAllBenches.mockReturnValue({ data: [] } as unknown as Answer<Bench[]>);
      renderSidebar();
      expect(screen.getByText("Register project")).toBeInTheDocument();
    });

    it('opens register modal when "+ Register project" row is pressed', async () => {
      mockedUseProjects.mockReturnValue({ data: [makeProject()] } as unknown as UseQueryResult<
        RegisteredProject[]
      >);
      mockedUseAllBenches.mockReturnValue({ data: [] } as unknown as Answer<Bench[]>);
      renderSidebar();
      await userEvent.click(screen.getByText("Register project"));
      expect(screen.getByTestId("register-modal")).toBeInTheDocument();
    });
  });

  describe("notification indicators", () => {
    it("shows notification indicator on bench row when bench has notifications", () => {
      mockedUseProjects.mockReturnValue({ data: [makeProject()] } as unknown as UseQueryResult<
        RegisteredProject[]
      >);
      mockedUseAllBenches.mockReturnValue({
        data: [
          makeBench({
            notifications: [
              {
                id: "n1",
                type: "agent-waiting",
                priority: "action-needed",
                createdAt: "2024-01-01T00:00:00Z",
              },
            ],
          }),
        ],
      } as unknown as Answer<Bench[]>);
      renderSidebar();
      const benchButton = screen.getByText("feat/my-feature").closest("button");
      expect(benchButton?.querySelector('[aria-label="Action needed"]')).not.toBeNull();
    });

    it("does not show notification indicator on bench row when bench has no notifications", () => {
      mockedUseProjects.mockReturnValue({ data: [makeProject()] } as unknown as UseQueryResult<
        RegisteredProject[]
      >);
      mockedUseAllBenches.mockReturnValue({
        data: [makeBench({ notifications: [] })],
      } as unknown as Answer<Bench[]>);
      renderSidebar();
      const benchButton = screen.getByText("feat/my-feature").closest("button");
      expect(benchButton?.querySelector('[aria-label="Action needed"]')).toBeNull();
      expect(benchButton?.querySelector('[aria-label="Notification"]')).toBeNull();
    });

    it("does not show notification indicator on bench row for the active bench", () => {
      mockedUseProjects.mockReturnValue({ data: [makeProject()] } as unknown as UseQueryResult<
        RegisteredProject[]
      >);
      mockedUseAllBenches.mockReturnValue({
        data: [
          makeBench({
            id: 1,
            notifications: [
              {
                id: "n1",
                type: "agent-waiting",
                priority: "action-needed",
                createdAt: "2024-01-01T00:00:00Z",
              },
            ],
          }),
        ],
      } as unknown as Answer<Bench[]>);
      renderSidebar("/projects/proj-1/benches/1");
      const benchButton = screen.getByText("feat/my-feature").closest("button");
      expect(benchButton?.querySelector('[aria-label="Action needed"]')).toBeNull();
    });

    it("shows notification indicator on project row when non-active bench has notifications", () => {
      mockedUseProjects.mockReturnValue({ data: [makeProject()] } as unknown as UseQueryResult<
        RegisteredProject[]
      >);
      mockedUseAllBenches.mockReturnValue({
        data: [
          makeBench({ id: 1, notifications: [] }),
          makeBench({
            id: 2,
            branch: "feat/other",
            notifications: [
              {
                id: "n1",
                type: "bench-error",
                priority: "action-needed",
                createdAt: "2024-01-01T00:00:00Z",
              },
            ],
          }),
        ],
      } as unknown as Answer<Bench[]>);
      renderSidebar();
      const projectButton = screen.getByText("My Project").closest("button");
      expect(projectButton?.querySelector('[aria-label="Action needed"]')).not.toBeNull();
    });

    it("still shows notification on project row when only the active bench has notifications", () => {
      // The active bench is NOT excluded from the project rollup: all action-needed notifications
      // bubble up to project level regardless of which bench the user is currently viewing.
      mockedUseProjects.mockReturnValue({ data: [makeProject()] } as unknown as UseQueryResult<
        RegisteredProject[]
      >);
      mockedUseAllBenches.mockReturnValue({
        data: [
          makeBench({
            id: 1,
            notifications: [
              {
                id: "n1",
                type: "agent-waiting",
                priority: "action-needed",
                createdAt: "2024-01-01T00:00:00Z",
              },
            ],
          }),
        ],
      } as unknown as Answer<Bench[]>);
      renderSidebar("/projects/proj-1/benches/1");
      const projectButton = screen.getByText("My Project").closest("button");
      expect(projectButton?.querySelector('[aria-label="Action needed"]')).not.toBeNull();
    });
  });

  describe("a bench in its own window", () => {
    const MARK = { name: "In its own window" };
    const openBenchWindow = vi.fn();
    let change: (keys: RouboWindowKey[]) => void;

    /** The sidebar of the window of `windowKey`, while `keys` are open. */
    function renderInDesktopApp(
      keys: RouboWindowKey[] | Promise<{ keys: RouboWindowKey[] }>,
      windowKey: RouboWindowKey = "main",
    ) {
      vi.stubGlobal("roubo", {
        windowKey,
        openBenchWindow,
        listWindows: async () => (Array.isArray(keys) ? { keys } : keys),
        onWindowsChanged: (callback: (windows: { keys: RouboWindowKey[] }) => void) => {
          change = (changed) => callback({ keys: changed });
          return () => undefined;
        },
      });
      mockedUseProjects.mockReturnValue({ data: [makeProject()] } as unknown as UseQueryResult<
        RegisteredProject[]
      >);
      mockedUseAllBenches.mockReturnValue({
        data: [makeBench(), makeBench({ id: 2, branch: "feat/other" })],
      } as unknown as Answer<Bench[]>);
      renderSidebar();
    }

    const benchRow = (name: RegExp) => screen.getByRole("button", { name });

    beforeEach(() => void openBenchWindow.mockReset().mockResolvedValue({ status: "focused" }));
    afterEach(() => void vi.unstubAllGlobals());

    it("has a mark, and a click brings its window to the front", async () => {
      renderInDesktopApp(["main", "bench:proj-1:1"]);
      await screen.findByRole("img", MARK);
      await userEvent.click(benchRow(/feat\/my-feature\s*In its own window/));
      expect(openBenchWindow.mock.calls).toEqual([["proj-1", 1]]);
      expect(benchRow(/feat\/my-feature/)).not.toHaveAttribute("aria-current");

      await userEvent.click(benchRow(/feat\/other/));
      expect(openBenchWindow).toHaveBeenCalledTimes(1);
      expect(benchRow(/feat\/other/)).toHaveAttribute("aria-current", "page");
    });

    it("gets the mark when its window opens, and opens here again once that one closed", async () => {
      renderInDesktopApp(["main"]);
      act(() => change(["main", "bench:proj-1:1"]));
      expect(await screen.findByRole("img", MARK)).toBeInTheDocument();
      act(() => change(["main"]));
      expect(screen.queryByRole("img", MARK)).not.toBeInTheDocument();
      await userEvent.click(benchRow(/feat\/my-feature/));
      expect(benchRow(/feat\/my-feature/)).toHaveAttribute("aria-current", "page");
      expect(openBenchWindow).not.toHaveBeenCalled();
    });

    it("keeps a change that comes before the older list of the windows", async () => {
      let answer: (windows: { keys: RouboWindowKey[] }) => void = () => undefined;
      renderInDesktopApp(new Promise((resolve) => (answer = resolve)));
      act(() => change(["main", "bench:proj-1:1"]));
      await act(async () => answer({ keys: ["main"] }));
      expect(screen.getByRole("img", MARK)).toBeInTheDocument();
    });

    it("opens here when the app cannot open the window", async () => {
      openBenchWindow.mockRejectedValue(new Error("Not a window that Roubo can open"));
      renderInDesktopApp(["main", "bench:proj-1:1"]);
      await screen.findByRole("img", MARK);
      await userEvent.click(benchRow(/feat\/my-feature/));
      await waitFor(() =>
        expect(benchRow(/feat\/my-feature/)).toHaveAttribute("aria-current", "page"),
      );
    });

    it("opens in the window that is its own, where it has no mark", async () => {
      renderInDesktopApp(["main", "bench:proj-1:1", "bench:proj-1:2"], "bench:proj-1:1");
      expect(await screen.findAllByRole("img", MARK)).toHaveLength(1);
      await userEvent.click(benchRow(/feat\/my-feature/));
      expect(benchRow(/feat\/my-feature/)).toHaveAttribute("aria-current", "page");
      expect(openBenchWindow).not.toHaveBeenCalled();
    });
  });

  describe("the badge of the hidden pile", () => {
    const badge = (count: number) =>
      screen.getByRole("button", { name: `Needs a response: ${count}` });
    const queryBadge = () => screen.queryByRole("button", { name: /^Needs a response/ });

    /** Two projects, one of which has no config, and `waiting` benches that wait. */
    function giveWaiting(waiting: number) {
      server.hold("GET /projects/:projectId/benches/:benchId/terminals");
      const projects = [makeProject(), makeProject({ id: "broken", config: undefined })];
      mockedUseProjects.mockReturnValue({ data: projects } as unknown as UseQueryResult<
        RegisteredProject[]
      >);
      const benches = [1, 2, 3].map((id) =>
        waitingBench("proj-1", id, ...(id <= waiting ? [wait(`s${id}`, 0, "hook")] : [])),
      );
      mockedUseAllBenches.mockReturnValue({ data: benches } as unknown as Answer<Bench[]>);
    }
    function renderWith(waiting: number, path = "/") {
      giveWaiting(waiting);
      renderSidebar(path);
    }
    afterEach(() => act(endReturn));

    it("shows only while the pile is hidden, and takes the focus of the control that hid it", () => {
      renderWith(2);
      expect(queryBadge()).not.toBeInTheDocument();
      act(() => hidePile("proj-1:1"));
      expect(badge(2)).toHaveTextContent("2");
      expect(badge(2)).toHaveFocus();
    });

    it("does not show while no bench waits", () => {
      renderWith(0);
      act(() => hidePile("proj-1:1"));
      expect(queryBadge()).not.toBeInTheDocument();
    });

    it("shows in the icon rail too", async () => {
      renderWith(3);
      act(() => hidePile("proj-1:1"));
      await userEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
      expect(badge(3)).toHaveTextContent("3");
    });

    it.each([
      { from: "/settings", to: /^All Benches/ },
      { from: "/projects/proj-1/benches/1", to: /^All Benches/ },
      { from: "/projects/broken", to: /^All Benches/ },
      { from: "/projects", to: "Projects" },
      { from: "/projects/proj-1", to: /^My Project/ },
    ])("leads from $from to a page that shows the pile, and goes when it shows", async (way) => {
      const { from, to } = way;
      renderWith(1, from);
      act(() => hidePile("proj-1:1"));
      await userEvent.click(badge(1));
      expect(screen.getByRole("button", { name: to, current: "page" })).toBeInTheDocument();
      expect(renderHook(usePileVisibility).result.current.isHidden).toBe(false);
      expect(badge(1)).toBeInTheDocument();
      act(endReturn);
      expect(queryBadge()).not.toBeInTheDocument();
    });

    it("stays when the page keeps the user because of unsaved changes", async () => {
      giveWaiting(1);
      const page = (
        <RegisterProjectModalProvider>
          <ProjectSidebar />
          <UnsavedPage />
        </RegisterProjectModalProvider>
      );
      renderWithProviders(
        <RouterProvider
          router={createMemoryRouter([{ path: "*", element: page }], {
            initialEntries: ["/jigs/new"],
          })}
        />,
      );
      act(() => hidePile("proj-1:1"));
      await userEvent.click(badge(1));
      expect(badge(1)).toBeInTheDocument();
    });
  });

  describe("collapse (#525)", () => {
    function stubWithProject() {
      mockedUseProjects.mockReturnValue({ data: [makeProject()] } as unknown as UseQueryResult<
        RegisteredProject[]
      >);
      mockedUseAllBenches.mockReturnValue({ data: [] } as unknown as Answer<Bench[]>);
    }

    it("collapses to an icon rail that hides the project list and keeps the nav icons", async () => {
      stubWithProject();
      renderSidebar();
      // Expanded: the project list and a collapse control are present.
      expect(screen.getByText("My Project")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
      // Collapsed: the project list is gone; icon-only All Benches, Projects,
      // Settings and Updates remain.
      expect(screen.queryByText("My Project")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "All Benches" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Projects" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Settings" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Expand sidebar" })).toBeInTheDocument();
    });

    it("navigates to the projects overview from the collapsed Projects icon", async () => {
      stubWithProject();
      renderSidebar("/");
      await userEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
      await userEvent.click(screen.getByRole("button", { name: "Projects" }));
      expect(screen.getByRole("button", { name: "Projects" })).toHaveAttribute(
        "aria-current",
        "page",
      );
      expect(screen.getByRole("button", { name: "All Benches" })).not.toHaveAttribute(
        "aria-current",
      );
    });

    it("restores the full sidebar when expanded", async () => {
      stubWithProject();
      renderSidebar();
      await userEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
      expect(screen.queryByText("My Project")).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
      expect(screen.getByText("My Project")).toBeInTheDocument();
    });

    it("persists the collapsed state across remounts", async () => {
      stubWithProject();
      const { unmount } = renderSidebar();
      await userEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
      unmount();
      renderSidebar();
      // Remounts collapsed: the project list stays hidden until expanded again.
      expect(screen.queryByText("My Project")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Expand sidebar" })).toBeInTheDocument();
    });
  });
});
