import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, act, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Routes, Route, Navigate, createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";
import type { Answer } from "../hooks/useHeldAnswer";
import type { Bench, ProjectIntegrationState, RegisteredProject } from "@roubo/shared";
import { server } from "../test/fake-server";

const mockNavigate = vi.fn();

beforeEach(() => {
  server.hold("GET /projects/:projectId/settings");
  server.hold("GET /projects/:projectId/issue-types");
  server.hold("GET /projects/:projectId/permissions");
  server.hold("GET /projects/:projectId/permissions/capabilities");
  server.hold("GET /projects/:projectId/agents");
  server.hold("GET /projects/:projectId/config/raw");
  server.hold("POST /projects/scan");
  server.hold("GET /settings/env-keys");
});
vi.mock("react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router")>();
  return {
    ...actual,
    useNavigate: () => mockNavigate,
    useBlocker: () => ({
      state: "unblocked",
      proceed: vi.fn(),
      reset: vi.fn(),
    }),
  };
});

vi.mock("./project-settings/useSettingsOverviewDraft", () => ({
  useSettingsOverviewDraft: vi.fn(() => ({
    draftWorktreeSource: { branchFromDefault: true, pullLatest: true },
    setDraftWorktreeSource: vi.fn(),
    draftJig: null,
    setDraftJig: vi.fn(),
    originalWorktreeSource: { branchFromDefault: true, pullLatest: true },
    originalJig: null,
    hasAnyDirty: false,
    isWorktreeSourceDirty: false,
    isJigDirty: false,
    isSaving: false,
    saveErrors: [],
    save: vi.fn().mockResolvedValue({ ok: true, failed: [] }),
    discard: vi.fn(),
    justSavedRef: { current: false },
  })),
}));

const dndCallbacks = vi.hoisted(() => ({
  onDragStart: undefined as ((event: unknown) => void) | undefined,
  onDragEnd: undefined as ((event: unknown) => void) | undefined,
  onDragCancel: undefined as (() => void) | undefined,
}));
vi.mock("@dnd-kit/core", () => ({
  DndContext: ({
    children,
    onDragStart,
    onDragEnd,
    onDragCancel,
  }: {
    children: React.ReactNode;
    onDragStart: (e: unknown) => void;
    onDragEnd: (e: unknown) => void;
    onDragCancel: () => void;
  }) => {
    dndCallbacks.onDragStart = onDragStart;
    dndCallbacks.onDragEnd = onDragEnd;
    dndCallbacks.onDragCancel = onDragCancel;
    return <>{children}</>;
  },
  DragOverlay: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("../hooks/useProjects");
vi.mock("../hooks/useBenches");
vi.mock("../hooks/useGlobalCap", () => ({
  useGlobalCap: vi.fn(() => ({
    current: 0,
    max: null,
    isCapped: false,
    isAtCap: false,
    isOverCap: false,
  })),
}));
vi.mock("../hooks/useToast");
vi.mock("../hooks/useJigs", () => ({
  useJigs: vi.fn(() => ({ data: [], isLoading: false })),
  useGlobalJigs: vi.fn(() => ({ data: [] })),
  useDeleteGlobalJig: vi.fn(() => ({
    mutate: vi.fn(),
    isPending: false,
  })),
  useDeleteProjectJig: vi.fn(() => ({
    mutateAsync: vi.fn(),
    isPending: false,
  })),
  useDuplicateProjectJig: vi.fn(() => ({
    mutateAsync: vi.fn(),
    isPending: false,
  })),
  useDuplicateGlobalJig: vi.fn(() => ({
    mutate: vi.fn(),
    isPending: false,
  })),
}));
vi.mock("../hooks/useProjectDefaultJig", () => ({
  useProjectDefaultJig: vi.fn(() => ({
    data: undefined,
    isLoading: false,
  })),
  useUpdateProjectDefaultJig: vi.fn(() => ({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
  })),
}));
vi.mock("./pile/NeedsResponsePile", () => ({
  default: ({
    isOff,
    isHeld,
    children,
  }: {
    isOff?: boolean;
    isHeld?: boolean;
    children: React.ReactNode;
  }) => (isOff ? children : <aside aria-label={isHeld ? "Held pile" : "Pile"}>{children}</aside>),
}));
vi.mock("./BenchCard", () => ({
  default: ({ bench }: { bench: Bench }) => <div data-testid="bench-card">{bench.id}</div>,
}));
vi.mock("./EmptyBenchCard", () => ({
  default: ({
    position,
    onCreateBlank,
    onPickIssue,
    testBenchEnabled,
    onCreateTestBench,
  }: {
    position: number;
    onCreateBlank: () => void;
    onPickIssue: (position: number) => void;
    testBenchEnabled?: boolean;
    onCreateTestBench?: (position: number) => void;
  }) => (
    <div data-testid="empty-bench-card" data-testbench-enabled={String(!!testBenchEnabled)}>
      {position}
      <button data-testid={`pick-issue-${position}`} onClick={() => onPickIssue(position)}>
        Pick Issue
      </button>
      <button data-testid={`create-blank-${position}`} onClick={onCreateBlank}>
        Create Blank
      </button>
      {testBenchEnabled && onCreateTestBench && (
        <button
          data-testid={`create-testbench-${position}`}
          onClick={() => onCreateTestBench(position)}
        >
          Create TestBench
        </button>
      )}
    </div>
  ),
}));
vi.mock("./testbench/SpecPickerModal", () => ({
  default: ({
    isOpen,
    onClose,
    onCreate,
  }: {
    isOpen: boolean;
    onClose: () => void;
    onCreate: (path: string) => void;
  }) =>
    isOpen ? (
      <div data-testid="spec-picker">
        <button
          data-testid="spec-picker-create"
          onClick={() => onCreate("/repos/proj-1/.specifications/testbench/test-cases.json")}
        >
          Create
        </button>
        <button data-testid="spec-picker-close" onClick={onClose}>
          Close
        </button>
      </div>
    ) : null,
}));
vi.mock("../hooks/useSettings", () => ({
  useSettings: vi.fn(() => ({ settings: undefined, isLoading: false, updateSettings: vi.fn() })),
}));
vi.mock("./PendingBenchCard", () => ({
  default: () => <div data-testid="pending-bench-card" />,
}));
vi.mock("./CreateBenchModal", () => ({
  default: ({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) =>
    isOpen ? (
      <div data-testid="create-modal-open">
        <button data-testid="create-modal-close" onClick={onClose}>
          Close
        </button>
      </div>
    ) : null,
}));
vi.mock("./IssueQueuePanel", () => ({
  default: ({
    pendingIssueExternalIds,
    initialFilters,
    onFiltersChange,
    initialGrouping,
    onGroupingChange,
    onCollapse,
    projectId,
  }: {
    pendingIssueExternalIds: Set<string>;
    initialFilters?: {
      type: string;
      labels: Set<string>;
      search: string;
    };
    onFiltersChange?: (
      projectId: string,
      filters: {
        type: string;
        labels: Set<string>;
        search: string;
      },
    ) => void;
    initialGrouping?: { groupBy: string };
    onGroupingChange?: (projectId: string, grouping: { groupBy: string }) => void;
    onCollapse?: () => void;
    projectId: string;
  }) => (
    <div
      data-testid="issue-queue-panel"
      data-pending={JSON.stringify([...pendingIssueExternalIds])}
      data-initial-type={initialFilters?.type ?? ""}
      data-initial-group-by={initialGrouping?.groupBy ?? "none"}
    >
      {onCollapse && (
        <button data-testid="collapse-queue" onClick={onCollapse}>
          Collapse
        </button>
      )}
      <button
        data-testid="set-filter"
        onClick={() =>
          onFiltersChange?.(projectId, {
            type: "Bug",
            labels: new Set(),
            search: "",
          })
        }
      >
        Set Filter
      </button>
      <button
        data-testid="set-grouping"
        onClick={() => onGroupingChange?.(projectId, { groupBy: "type" })}
      >
        Set Grouping
      </button>
    </div>
  ),
}));
vi.mock("./IssuePickerModal", () => ({
  default: ({
    isOpen,
    onSelect,
    onClose,
  }: {
    isOpen: boolean;
    onSelect: (externalId: string, t: string) => void;
    onClose: () => void;
  }) =>
    isOpen ? (
      <div data-testid="issue-picker">
        <button
          data-testid="issue-picker-select"
          onClick={() => onSelect("org/repo#42", "Issue 42")}
        >
          Select 42
        </button>
        <button
          data-testid="issue-picker-select-jira"
          onClick={() => onSelect("PLNRPTGOOG-3782", "Jira issue")}
        >
          Select Jira
        </button>
        <button data-testid="issue-picker-close" onClick={onClose}>
          Close
        </button>
      </div>
    ) : null,
}));
vi.mock("./BranchConflictDialog", () => ({
  default: ({
    isOpen,
    onClose,
    onResume,
    onCreateNew,
  }: {
    isOpen: boolean;
    onClose: () => void;
    onResume: () => void;
    onCreateNew: () => void;
  }) =>
    isOpen ? (
      <div data-testid="conflict-dialog">
        <button data-testid="conflict-close" onClick={onClose}>
          Close
        </button>
        <button data-testid="conflict-resume" onClick={onResume}>
          Resume
        </button>
        <button data-testid="conflict-new" onClick={onCreateNew}>
          Create New
        </button>
      </div>
    ) : null,
}));

vi.mock("./settings/DangerZoneTile", () => ({
  default: () => <div data-testid="danger-zone-tile" />,
}));
vi.mock("./RegisterProjectModalProvider", () => ({
  RegisterProjectModalProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("../hooks/useRegisterProjectModal", () => ({
  useRegisterProjectModal: () => ({ open: vi.fn() }),
}));
vi.mock("./ProjectTile", () => ({
  default: ({
    project,
  }: {
    project: { id: string; config?: { project?: { displayName?: string } } };
  }) => <div data-testid="project-tile">{project.config?.project?.displayName ?? project.id}</div>,
}));
vi.mock("./RegisterProjectTile", () => ({
  default: () => <div data-testid="register-project-tile">Register project</div>,
}));
vi.mock("../hooks/useProjectIntegration", () => ({
  useProjectIntegration: vi.fn(() => ({ data: undefined })),
}));
vi.mock("./MissingPluginDialog", () => ({
  default: ({
    projectId,
    pluginId,
    onSkip,
  }: {
    projectId: string;
    pluginId: string;
    onSkip: () => void;
  }) => (
    <div data-testid="missing-plugin-dialog" data-project-id={projectId} data-plugin-id={pluginId}>
      <button data-testid="missing-plugin-dialog-skip" onClick={onSkip}>
        Skip for now
      </button>
    </div>
  ),
}));
vi.mock("./EnablePluginPromptModal", () => ({
  default: ({
    projectId,
    pluginId,
    pluginName,
    onCancel,
  }: {
    projectId: string;
    pluginId: string;
    pluginName: string;
    onCancel: () => void;
  }) => (
    <div
      data-testid="enable-plugin-modal"
      data-project-id={projectId}
      data-plugin-id={pluginId}
      data-plugin-name={pluginName}
    >
      <button data-testid="enable-plugin-modal-cancel" onClick={onCancel}>
        Cancel
      </button>
    </div>
  ),
}));

import { useProjects } from "../hooks/useProjects";
import { useProjectBenches, useCreateBench } from "../hooks/useBenches";
import { useToast } from "../hooks/useToast";
import { useProjectIntegration } from "../hooks/useProjectIntegration";
import { useSettings } from "../hooks/useSettings";
import BenchDashboard from "./BenchDashboard";
import BenchesTab from "./BenchesTab";
import ProjectSettingsTab from "./ProjectSettingsTab";
import { makeProject, makeBench } from "../test/projects";

const mockedUseProjects = vi.mocked(useProjects);
const mockedUseProjectBenches = vi.mocked(useProjectBenches);
const mockedUseCreateBench = vi.mocked(useCreateBench);
const mockedUseToast = vi.mocked(useToast);
const mockedUseProjectIntegration = vi.mocked(useProjectIntegration);
const mockedUseSettings = vi.mocked(useSettings);

type MutateOptions = {
  onSuccess?: (result: unknown) => void;
  onError?: (err: unknown) => void;
};

function stubDefaults({
  projects,
  benches,
  projectsLoading = false,
  benchesLoading = false,
  integration,
}: {
  projects?: RegisteredProject[];
  benches?: Bench[];
  projectsLoading?: boolean;
  benchesLoading?: boolean;
  integration?: ProjectIntegrationState;
} = {}) {
  let capturedOptions: MutateOptions = {};
  const createMutate = vi.fn((_args: unknown, options?: MutateOptions) => {
    if (options) capturedOptions = options;
  });
  let capturedToastOptions: {
    action?: { onPress: () => void };
    onExpire?: () => void;
  } = {};
  const addToast = vi.fn((_message: string, options?: typeof capturedToastOptions) => {
    if (options) capturedToastOptions = options;
  });
  mockedUseProjects.mockReturnValue({
    data: projects,
    isLoading: projectsLoading,
  } as unknown as UseQueryResult<RegisteredProject[]>);
  mockedUseProjectBenches.mockReturnValue({
    data: benches,
    isLoading: benchesLoading,
  } as unknown as Answer<Bench[]>);
  mockedUseCreateBench.mockReturnValue({
    mutate: createMutate,
    isPending: false,
  } as unknown as ReturnType<typeof useCreateBench>);
  mockedUseToast.mockReturnValue({ addToast } as unknown as ReturnType<typeof useToast>);
  mockedUseProjectIntegration.mockReturnValue({
    data: integration,
    isLoading: false,
    isError: false,
    error: null,
  } as unknown as ReturnType<typeof useProjectIntegration>);
  return {
    createMutate,
    addToast,
    getCapturedOptions: () => capturedOptions,
    getCapturedToastOptions: () => capturedToastOptions,
  };
}

function renderDashboard(path = "/projects") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/projects/:projectId" element={<BenchDashboard />}>
            <Route index element={<BenchesTab />} />
            <Route path="settings/*" element={<ProjectSettingsTab />} />
            <Route path="*" element={<Navigate to=".." relative="path" replace />} />
          </Route>
          <Route path="/projects" element={<BenchDashboard />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function renderWithNavigation(initialPath: string) {
  const router = createMemoryRouter(
    [
      {
        path: "/projects/:projectId",
        element: <BenchDashboard />,
        children: [
          { index: true, element: <BenchesTab /> },
          { path: "settings/*", element: <ProjectSettingsTab /> },
          { path: "*", element: <Navigate to=".." relative="path" replace /> },
        ],
      },
      { path: "/projects", element: <BenchDashboard /> },
    ],
    { initialEntries: [initialPath] },
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router };
}

describe("BenchDashboard", () => {
  describe("Projects overview (no projectId)", () => {
    it("shows loading indicator while data is loading", () => {
      stubDefaults({ projectsLoading: true });
      renderDashboard();
      expect(screen.getByText("Loading...")).toBeInTheDocument();
    });

    it("shows RegisterProjectTile as empty state when no projects exist", () => {
      stubDefaults({ projects: [], benches: [] });
      renderDashboard();
      expect(screen.getByTestId("register-project-tile")).toBeInTheDocument();
    });

    it("renders a ProjectTile for each registered project", () => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard();
      expect(screen.getByTestId("project-tile")).toBeInTheDocument();
      expect(screen.getByText("My Project")).toBeInTheDocument();
    });

    it("renders RegisterProjectTile alongside project tiles", () => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard();
      expect(screen.getByTestId("project-tile")).toBeInTheDocument();
      expect(screen.getByTestId("register-project-tile")).toBeInTheDocument();
    });

    it("renders the Projects title when no projectId", () => {
      stubDefaults({ projects: [], benches: [] });
      renderDashboard();
      expect(screen.getByRole("heading", { name: "Projects" })).toBeInTheDocument();
    });

    it("renders Register project primary button in header", () => {
      stubDefaults({ projects: [], benches: [] });
      renderDashboard();
      expect(screen.getByRole("button", { name: "Register project" })).toBeInTheDocument();
    });
  });

  describe("Single project view", () => {
    it("renders Benches tab content when project data is loaded", () => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard("/projects/proj-1");
      expect(screen.getByText("Set up bench")).toBeInTheDocument();
    });

    it("renders BenchCard for occupied positions and EmptyBenchCard for empty ones", () => {
      stubDefaults({
        projects: [makeProject()], // max=3
        benches: [makeBench({ id: 1 })],
      });
      renderDashboard("/projects/proj-1");
      expect(screen.getAllByTestId("bench-card")).toHaveLength(1);
      expect(screen.getAllByTestId("empty-bench-card")).toHaveLength(2);
    });

    it("surfaces an out-of-range bench (id > maxBenches) as a clearable card (#834)", () => {
      // max=3, but a bench with id 5 is persisted (e.g. benches.max was lowered
      // after bench 5 was created). It must still render so it can be cleared,
      // otherwise the project can never be unregistered.
      stubDefaults({
        projects: [makeProject()], // max=3
        benches: [makeBench({ id: 1 }), makeBench({ id: 5 })],
      });
      renderDashboard("/projects/proj-1");
      const cards = screen.getAllByTestId("bench-card");
      // In-range bench 1 and the out-of-range bench 5 both render.
      expect(cards.map((c) => c.textContent)).toEqual(expect.arrayContaining(["1", "5"]));
      expect(cards).toHaveLength(2);
      // The two remaining in-range slots (2 and 3) still render as empty.
      expect(screen.getAllByTestId("empty-bench-card")).toHaveLength(2);
    });

    it("renders Set up bench button", () => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard("/projects/proj-1");
      expect(screen.getByText("Set up bench")).toBeInTheDocument();
    });

    it("shows loading indicator while data is loading", () => {
      stubDefaults({ projects: [makeProject()], benchesLoading: true });
      renderDashboard("/projects/proj-1");
      expect(screen.getByText("Loading...")).toBeInTheDocument();
    });

    it("opens issue picker when onPickIssue is triggered from EmptyBenchCard", async () => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard("/projects/proj-1");
      await userEvent.click(screen.getByTestId("pick-issue-1"));
      expect(screen.getByTestId("issue-picker")).toBeInTheDocument();
    });

    it("calls createBench when issue is selected from IssuePickerModal (after toast expires)", async () => {
      const { createMutate, getCapturedToastOptions } = stubDefaults({
        projects: [makeProject()],
        benches: [],
      });
      renderDashboard("/projects/proj-1");
      await userEvent.click(screen.getByTestId("pick-issue-1"));
      await userEvent.click(screen.getByTestId("issue-picker-select"));
      act(() => {
        getCapturedToastOptions().onExpire?.();
      });
      expect(createMutate).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: "proj-1", externalId: "org/repo#42" }),
        expect.any(Object),
      );
      expect(createMutate.mock.calls[0][0]).not.toHaveProperty("issueNumber");
    });

    it("adds issue to pending when selected from IssuePickerModal", async () => {
      const projectWithGitHub = makeProject({
        config: {
          ...makeProject().config,
          project: {
            displayName: "My Project",
            name: "my-project",
            repo: "https://github.com/org/repo",
          },
        } as RegisteredProject["config"],
      });
      stubDefaults({ projects: [projectWithGitHub], benches: [] });
      renderDashboard("/projects/proj-1");
      await userEvent.click(screen.getByTestId("pick-issue-1"));
      await userEvent.click(screen.getByTestId("issue-picker-select"));
      const panel = screen.getByTestId("issue-queue-panel");
      expect(JSON.parse(panel.dataset.pending ?? "[]")).toContain("org/repo#42");
    });

    it("creates a bench by externalId when a Jira issue is picked", async () => {
      const { createMutate, getCapturedToastOptions } = stubDefaults({
        projects: [makeProject()],
        benches: [],
      });
      renderDashboard("/projects/proj-1");
      await userEvent.click(screen.getByTestId("pick-issue-1"));
      await userEvent.click(screen.getByTestId("issue-picker-select-jira"));
      expect(screen.getByTestId("pending-bench-card")).toBeInTheDocument();
      act(() => {
        getCapturedToastOptions().onExpire?.();
      });
      // Jira keys have no numeric form, so they assign by externalId.
      expect(createMutate).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: "proj-1", externalId: "PLNRPTGOOG-3782" }),
        expect.any(Object),
      );
      expect(createMutate.mock.calls[0][0]).not.toHaveProperty("issueNumber");
    });

    it("shows branch conflict dialog when createBench returns conflict", async () => {
      const { getCapturedOptions, getCapturedToastOptions } = stubDefaults({
        projects: [makeProject()],
        benches: [],
      });
      renderDashboard("/projects/proj-1");
      await userEvent.click(screen.getByTestId("pick-issue-1"));
      await userEvent.click(screen.getByTestId("issue-picker-select"));
      act(() => {
        getCapturedToastOptions().onExpire?.();
      });
      await act(async () => {
        getCapturedOptions().onSuccess?.({
          status: "conflict",
          branchConflict: {
            branchExists: true,
            workspaceExists: false,
            branchName: "feat/conflict",
          },
        });
      });
      expect(await screen.findByTestId("conflict-dialog")).toBeInTheDocument();
    });

    it("calls createBench with resume resolution when conflict dialog Resume is clicked", async () => {
      const { createMutate, getCapturedOptions, getCapturedToastOptions } = stubDefaults({
        projects: [makeProject()],
        benches: [],
      });
      renderDashboard("/projects/proj-1");
      await userEvent.click(screen.getByTestId("pick-issue-1"));
      await userEvent.click(screen.getByTestId("issue-picker-select"));
      act(() => {
        getCapturedToastOptions().onExpire?.();
      });
      await act(async () => {
        getCapturedOptions().onSuccess?.({
          status: "conflict",
          branchConflict: {
            branchExists: true,
            workspaceExists: false,
            branchName: "feat/conflict",
          },
        });
      });
      await userEvent.click(await screen.findByTestId("conflict-resume"));
      expect(createMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          externalId: "org/repo#42",
          branchConflictResolution: "resume",
        }),
        expect.any(Object),
      );
    });

    it("calls createBench with new resolution when conflict dialog Create New is clicked", async () => {
      const { createMutate, getCapturedOptions, getCapturedToastOptions } = stubDefaults({
        projects: [makeProject()],
        benches: [],
      });
      renderDashboard("/projects/proj-1");
      await userEvent.click(screen.getByTestId("pick-issue-1"));
      await userEvent.click(screen.getByTestId("issue-picker-select"));
      act(() => {
        getCapturedToastOptions().onExpire?.();
      });
      await act(async () => {
        getCapturedOptions().onSuccess?.({
          status: "conflict",
          branchConflict: {
            branchExists: true,
            workspaceExists: false,
            branchName: "feat/conflict",
          },
        });
      });
      await userEvent.click(await screen.findByTestId("conflict-new"));
      expect(createMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          externalId: "org/repo#42",
          branchConflictResolution: "new",
        }),
        expect.any(Object),
      );
    });

    it("opens CreateBenchModal when Set up bench button is clicked", async () => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard("/projects/proj-1");
      await userEvent.click(screen.getByText("Set up bench"));
      expect(screen.getByTestId("create-modal-open")).toBeInTheDocument();
    });

    it("opens CreateBenchModal when Create Blank is triggered from EmptyBenchCard", async () => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard("/projects/proj-1");
      await userEvent.click(screen.getByTestId("create-blank-1"));
      expect(screen.getByTestId("create-modal-open")).toBeInTheDocument();
    });

    it("closes CreateBenchModal when onClose is called", async () => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard("/projects/proj-1");
      await userEvent.click(screen.getByText("Set up bench"));
      expect(screen.getByTestId("create-modal-open")).toBeInTheDocument();
      await userEvent.click(screen.getByTestId("create-modal-close"));
      expect(screen.queryByTestId("create-modal-open")).not.toBeInTheDocument();
    });

    it("closes IssuePickerModal when onClose is called", async () => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard("/projects/proj-1");
      await userEvent.click(screen.getByTestId("pick-issue-1"));
      expect(screen.getByTestId("issue-picker")).toBeInTheDocument();
      await userEvent.click(screen.getByTestId("issue-picker-close"));
      expect(screen.queryByTestId("issue-picker")).not.toBeInTheDocument();
    });

    it("closes conflict dialog when onClose is called", async () => {
      const { getCapturedOptions, getCapturedToastOptions } = stubDefaults({
        projects: [makeProject()],
        benches: [],
      });
      renderDashboard("/projects/proj-1");
      await userEvent.click(screen.getByTestId("pick-issue-1"));
      await userEvent.click(screen.getByTestId("issue-picker-select"));
      act(() => {
        getCapturedToastOptions().onExpire?.();
      });
      await act(async () => {
        getCapturedOptions().onSuccess?.({
          status: "conflict",
          branchConflict: {
            branchExists: true,
            workspaceExists: false,
            branchName: "feat/conflict",
          },
        });
      });
      await userEvent.click(await screen.findByTestId("conflict-close"));
      expect(screen.queryByTestId("conflict-dialog")).not.toBeInTheDocument();
    });

    it("clears pending and surfaces error toast when createBench fails", async () => {
      const { addToast, getCapturedOptions, getCapturedToastOptions } = stubDefaults({
        projects: [makeProject()],
        benches: [],
      });
      renderDashboard("/projects/proj-1");
      await userEvent.click(screen.getByTestId("pick-issue-1"));
      await userEvent.click(screen.getByTestId("issue-picker-select"));
      act(() => {
        getCapturedToastOptions().onExpire?.();
      });
      addToast.mockClear();
      await act(async () => {
        getCapturedOptions().onError?.(new Error("Issue is blocked by unresolved dependencies"));
      });
      expect(screen.queryByTestId("pending-bench-card")).not.toBeInTheDocument();
      expect(addToast).toHaveBeenCalledWith(
        "Issue is blocked by unresolved dependencies",
        expect.objectContaining({ duration: 8000 }),
      );
    });

    it("surfaces a launchWarning toast when the bench was created but no agent session opened (#1114, AP-NFR-003)", async () => {
      const { addToast, getCapturedOptions, getCapturedToastOptions } = stubDefaults({
        projects: [makeProject()],
        benches: [],
      });
      renderDashboard("/projects/proj-1");
      await userEvent.click(screen.getByTestId("pick-issue-1"));
      await userEvent.click(screen.getByTestId("issue-picker-select"));
      act(() => {
        getCapturedToastOptions().onExpire?.();
      });
      addToast.mockClear();
      // A success response, so this never reaches onError: without the toast the
      // user would just get a bench with no agent and no reason why.
      await act(async () => {
        getCapturedOptions().onSuccess?.({
          status: "success",
          bench: makeBench({ id: 1 }),
          terminalSessionId: undefined,
          launchWarning: "No AI coding agent is available to launch. Install one from Settings.",
        });
      });
      expect(addToast).toHaveBeenCalledWith(
        "No AI coding agent is available to launch. Install one from Settings.",
        expect.objectContaining({ duration: 10000 }),
      );
    });

    it("raises no toast when a successful create-and-assign opened a session normally", async () => {
      const { addToast, getCapturedOptions, getCapturedToastOptions } = stubDefaults({
        projects: [makeProject()],
        benches: [],
      });
      renderDashboard("/projects/proj-1");
      await userEvent.click(screen.getByTestId("pick-issue-1"));
      await userEvent.click(screen.getByTestId("issue-picker-select"));
      act(() => {
        getCapturedToastOptions().onExpire?.();
      });
      addToast.mockClear();
      await act(async () => {
        getCapturedOptions().onSuccess?.({
          status: "success",
          bench: makeBench({ id: 1 }),
          terminalSessionId: "session-1",
        });
      });
      expect(addToast).not.toHaveBeenCalled();
    });

    it("uses fallback toast message when onError receives a non-Error value", async () => {
      const { addToast, getCapturedOptions, getCapturedToastOptions } = stubDefaults({
        projects: [makeProject()],
        benches: [],
      });
      renderDashboard("/projects/proj-1");
      await userEvent.click(screen.getByTestId("pick-issue-1"));
      await userEvent.click(screen.getByTestId("issue-picker-select"));
      act(() => {
        getCapturedToastOptions().onExpire?.();
      });
      addToast.mockClear();
      await act(async () => {
        getCapturedOptions().onError?.("not an error");
      });
      expect(addToast).toHaveBeenCalledWith(
        "Failed to create bench",
        expect.objectContaining({ duration: 8000 }),
      );
    });

    it("shows pending bench card when issue is selected from IssuePickerModal", async () => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard("/projects/proj-1");
      await userEvent.click(screen.getByTestId("pick-issue-1"));
      await userEvent.click(screen.getByTestId("issue-picker-select"));
      expect(screen.getByTestId("pending-bench-card")).toBeInTheDocument();
    });

    it("cancels issue pick when toast cancel action is pressed", async () => {
      const { getCapturedToastOptions } = stubDefaults({
        projects: [makeProject()],
        benches: [],
      });
      renderDashboard("/projects/proj-1");
      await userEvent.click(screen.getByTestId("pick-issue-1"));
      await userEvent.click(screen.getByTestId("issue-picker-select"));
      expect(screen.getByTestId("pending-bench-card")).toBeInTheDocument();
      act(() => {
        getCapturedToastOptions().action?.onPress();
      });
      expect(screen.queryByTestId("pending-bench-card")).not.toBeInTheDocument();
    });

    it("fires handleDragEnd and adds pending card when drag drops onto empty position", async () => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard("/projects/proj-1");
      const dragEndEvent = {
        active: {
          data: {
            current: {
              issue: { externalId: "7", title: "Drag test", integrationId: "github-com" },
            },
          },
        },
        over: { data: { current: { position: 2 } } },
      };
      act(() => {
        dndCallbacks.onDragEnd?.(dragEndEvent);
      });
      expect(screen.getByTestId("pending-bench-card")).toBeInTheDocument();
    });

    it("cancels drag when toast cancel action is pressed", async () => {
      const { getCapturedToastOptions } = stubDefaults({
        projects: [makeProject()],
        benches: [],
      });
      renderDashboard("/projects/proj-1");
      act(() => {
        dndCallbacks.onDragEnd?.({
          active: {
            data: {
              current: {
                issue: { externalId: "8", title: "Cancel test", integrationId: "github-com" },
              },
            },
          },
          over: { data: { current: { position: 1 } } },
        });
      });
      expect(screen.getByTestId("pending-bench-card")).toBeInTheDocument();
      act(() => {
        getCapturedToastOptions().action?.onPress();
      });
      expect(screen.queryByTestId("pending-bench-card")).not.toBeInTheDocument();
    });

    it("calls createBench when toast expires without cancel", async () => {
      const { createMutate, getCapturedToastOptions } = stubDefaults({
        projects: [makeProject()],
        benches: [],
      });
      renderDashboard("/projects/proj-1");
      act(() => {
        dndCallbacks.onDragEnd?.({
          active: {
            data: {
              current: {
                issue: { externalId: "9", title: "Expire test", integrationId: "github-com" },
              },
            },
          },
          over: { data: { current: { position: 1 } } },
        });
      });
      act(() => {
        getCapturedToastOptions().onExpire?.();
      });
      // Every integration assigns by externalId now.
      expect(createMutate).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: "proj-1", externalId: "9" }),
        expect.any(Object),
      );
      expect(createMutate.mock.calls[0][0]).not.toHaveProperty("issueNumber");
    });

    it("creates a bench by externalId when a security alert is dropped", async () => {
      const { createMutate, getCapturedToastOptions } = stubDefaults({
        projects: [makeProject()],
        benches: [],
      });
      renderDashboard("/projects/proj-1");
      act(() => {
        dndCallbacks.onDragEnd?.({
          active: {
            data: {
              current: {
                issue: {
                  externalId: "org/repo#code-scanning-117",
                  title: "SQL injection",
                  integrationId: "github-com",
                },
              },
            },
          },
          over: { data: { current: { position: 1 } } },
        });
      });
      expect(screen.getByTestId("pending-bench-card")).toBeInTheDocument();
      act(() => {
        getCapturedToastOptions().onExpire?.();
      });
      // Alerts assign by externalId, not issueNumber.
      expect(createMutate).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: "proj-1", externalId: "org/repo#code-scanning-117" }),
        expect.any(Object),
      );
      expect(createMutate.mock.calls[0][0]).not.toHaveProperty("issueNumber");
    });

    it("creates a bench by externalId when a Jira issue is dropped", () => {
      const { createMutate, getCapturedToastOptions } = stubDefaults({
        projects: [makeProject()],
        benches: [],
      });
      renderDashboard("/projects/proj-1");
      act(() => {
        dndCallbacks.onDragEnd?.({
          active: {
            data: {
              current: {
                issue: {
                  externalId: "PLNRPTGOOG-3782",
                  title: "Jira",
                  integrationId: "jira-self-hosted",
                },
              },
            },
          },
          over: { data: { current: { position: 1 } } },
        });
      });
      expect(screen.getByTestId("pending-bench-card")).toBeInTheDocument();
      act(() => {
        getCapturedToastOptions().onExpire?.();
      });
      // Jira keys have no numeric form, so they assign by externalId.
      expect(createMutate).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: "proj-1", externalId: "PLNRPTGOOG-3782" }),
        expect.any(Object),
      );
      expect(createMutate.mock.calls[0][0]).not.toHaveProperty("issueNumber");
    });

    it("fires handleDragEnd early return when over is null", () => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard("/projects/proj-1");
      expect(() => dndCallbacks.onDragEnd?.({ active: {}, over: null })).not.toThrow();
    });

    it("shows the dragged issue in the overlay from drag start", () => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard("/projects/proj-1");
      expect(screen.queryByText("Dragged issue")).not.toBeInTheDocument();
      act(() => {
        dndCallbacks.onDragStart?.({
          active: {
            data: {
              current: { issue: { externalId: "EXT-5", title: "Dragged issue" } },
            },
          },
        });
      });
      expect(screen.getByText("Dragged issue")).toBeInTheDocument();
      expect(screen.getByText("EXT-5")).toBeInTheDocument();
    });

    it("toggles issue queue collapsed state when panel collapse button is clicked", async () => {
      stubDefaults({
        projects: [
          makeProject({
            config: {
              ...makeProject().config,
              project: {
                displayName: "My Project",
                name: "my-project",
                repo: "https://github.com/org/repo",
              },
            } as RegisteredProject["config"],
          }),
        ],
        benches: [],
      });
      renderDashboard("/projects/proj-1");
      // Cut list starts visible: collapse button is in the IssueQueuePanel
      await userEvent.click(screen.getByTestId("collapse-queue"));
      // After collapse, expand button appears in the tab nav
      expect(screen.getByLabelText("Show cut list")).toBeInTheDocument();
      expect(screen.queryByTestId("issue-queue-panel")).not.toBeInTheDocument();
    });
  });

  describe("Projects overview button interactions", () => {
    it("Register project header button is present in all states", () => {
      stubDefaults({ projects: [], benches: [] });
      renderDashboard();
      expect(screen.getByRole("button", { name: "Register project" })).toBeInTheDocument();
    });

    it("shows RegisterProjectTile in grid alongside project tiles", () => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard();
      expect(screen.getByTestId("project-tile")).toBeInTheDocument();
      expect(screen.getByTestId("register-project-tile")).toBeInTheDocument();
    });
  });

  describe("Filter state persistence", () => {
    function makeProjectWithGitHub(id: string): RegisteredProject {
      return makeProject({
        id,
        config: {
          ...makeProject().config,
          project: {
            displayName: `Project ${id}`,
            name: id,
            repo: "",
            github: { project: 1 },
          },
        } as RegisteredProject["config"],
      });
    }

    it("preserves filter state when switching to a different project and back", async () => {
      stubDefaults({
        projects: [makeProjectWithGitHub("proj-1"), makeProjectWithGitHub("proj-2")],
        benches: [],
      });
      const { router } = renderWithNavigation("/projects/proj-1");

      // Set a filter on proj-1
      await userEvent.click(screen.getByTestId("set-filter"));

      // Switch to proj-2
      await act(async () => {
        await router.navigate("/projects/proj-2");
      });

      // Switch back to proj-1
      await act(async () => {
        await router.navigate("/projects/proj-1");
      });

      // Filters for proj-1 should be restored
      expect(screen.getByTestId("issue-queue-panel").dataset.initialType).toBe("Bug");
    });

    it("gives each project independent filter state", async () => {
      stubDefaults({
        projects: [makeProjectWithGitHub("proj-1"), makeProjectWithGitHub("proj-2")],
        benches: [],
      });
      const { router } = renderWithNavigation("/projects/proj-1");

      // Set a filter on proj-1
      await userEvent.click(screen.getByTestId("set-filter"));

      // Switch to proj-2: should start with empty filters
      await act(async () => {
        await router.navigate("/projects/proj-2");
      });

      expect(screen.getByTestId("issue-queue-panel").dataset.initialType).toBe("");
    });

    it("preserves grouping state when switching to a different project and back", async () => {
      stubDefaults({
        projects: [makeProjectWithGitHub("proj-1"), makeProjectWithGitHub("proj-2")],
        benches: [],
      });
      const { router } = renderWithNavigation("/projects/proj-1");

      // Set a grouping on proj-1
      await userEvent.click(screen.getByTestId("set-grouping"));

      // Switch to proj-2
      await act(async () => {
        await router.navigate("/projects/proj-2");
      });

      // Switch back to proj-1
      await act(async () => {
        await router.navigate("/projects/proj-1");
      });

      // Grouping for proj-1 should be restored
      expect(screen.getByTestId("issue-queue-panel").dataset.initialGroupBy).toBe("type");
    });

    it("gives each project independent grouping state", async () => {
      stubDefaults({
        projects: [makeProjectWithGitHub("proj-1"), makeProjectWithGitHub("proj-2")],
        benches: [],
      });
      const { router } = renderWithNavigation("/projects/proj-1");

      // Set a grouping on proj-1
      await userEvent.click(screen.getByTestId("set-grouping"));

      // Switch to proj-2: should start with no grouping
      await act(async () => {
        await router.navigate("/projects/proj-2");
      });

      expect(screen.getByTestId("issue-queue-panel").dataset.initialGroupBy).toBe("none");
    });
  });

  describe("sub-tab navigation", () => {
    function makeProjectWithGitHub(): RegisteredProject {
      return makeProject({
        config: {
          ...makeProject().config,
          project: {
            displayName: "My Project",
            name: "my-project",
            repo: "https://github.com/org/repo",
          },
        } as RegisteredProject["config"],
      });
    }

    it("Benches NavLink is active (aria-current=page) at /projects/proj-1", () => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard("/projects/proj-1");
      expect(screen.getByRole("link", { name: "Benches" })).toHaveAttribute("aria-current", "page");
      expect(screen.getByRole("link", { name: "Settings" })).not.toHaveAttribute(
        "aria-current",
        "page",
      );
    });

    it("Settings NavLink is active (aria-current=page) at /projects/proj-1/settings", () => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard("/projects/proj-1/settings");
      expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute(
        "aria-current",
        "page",
      );
      expect(screen.getByRole("link", { name: "Benches" })).not.toHaveAttribute(
        "aria-current",
        "page",
      );
    });

    it("Settings NavLink is active at a settings sub-path (/projects/proj-1/settings/setup)", () => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard("/projects/proj-1/settings/setup");
      // The breadcrumb also renders a "Settings" link; the nav-tab link comes first in DOM order.
      const [navTabLink, breadcrumbLink] = screen.getAllByRole("link", {
        name: "Settings",
      });
      expect(navTabLink).toHaveAttribute("aria-current", "page");
      expect(breadcrumbLink).not.toHaveAttribute("aria-current");
    });

    it("renders bench grid container on Benches tab", () => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard("/projects/proj-1");
      expect(screen.queryByText("Setup")).not.toBeInTheDocument();
    });

    it("renders settings tile grid on Settings tab", () => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard("/projects/proj-1/settings");
      expect(screen.getByText("Setup")).toBeInTheDocument();
    });

    it("hides Set up bench button on Settings tab", () => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard("/projects/proj-1/settings");
      expect(screen.queryByText("Set up bench")).not.toBeInTheDocument();
    });

    it("shows IssueQueuePanel on Benches tab when hasIssueSource", () => {
      stubDefaults({ projects: [makeProjectWithGitHub()], benches: [] });
      renderDashboard("/projects/proj-1");
      expect(screen.getByTestId("issue-queue-panel")).toBeInTheDocument();
    });

    // #1867: the cut list follows the issue source of the project. The project
    // of makeProject() has no project.repo and no project.github.project.
    function sourcePlugin(
      plugin: Partial<NonNullable<ProjectIntegrationState["plugin"]>>,
    ): ProjectIntegrationState {
      return {
        effective: { plugin: "acme-custom" },
        committed: null,
        override: { plugin: "acme-custom" },
        plugin: {
          id: "acme-custom",
          installed: true,
          status: "enabled",
          manifest: { name: "Acme Tracker" },
          ...plugin,
        },
        captionKey: "override-only",
      };
    }

    it.each([
      ["enabled", sourcePlugin({})],
      ["has an error", sourcePlugin({ status: "errored" })],
    ])(
      "shows the cut list for a project with no repository whose plugin is installed and %s",
      (_label, integration) => {
        stubDefaults({ projects: [makeProject()], benches: [], integration });
        renderDashboard("/projects/proj-1");
        expect(screen.getByTestId("issue-queue-panel")).toBeInTheDocument();
      },
    );

    it.each([
      ["has no plugin", undefined],
      ["names a plugin that is not installed", sourcePlugin({ installed: false, status: null })],
      ["has a disabled plugin", sourcePlugin({ status: "disabled" })],
    ])("hides the cut list for a project with no repository that %s", (_label, integration) => {
      stubDefaults({ projects: [makeProject()], benches: [], integration });
      renderDashboard("/projects/proj-1");
      expect(screen.queryByTestId("issue-queue-panel")).not.toBeInTheDocument();
      expect(screen.queryByLabelText("Show cut list")).not.toBeInTheDocument();
    });

    it("offers the collapsed cut list of a project with no repository whose plugin is enabled", async () => {
      stubDefaults({ projects: [makeProject()], benches: [], integration: sourcePlugin({}) });
      renderDashboard("/projects/proj-1");
      await userEvent.click(screen.getByTestId("collapse-queue"));
      expect(screen.getByLabelText("Show cut list")).toBeInTheDocument();
      expect(screen.queryByTestId("issue-queue-panel")).not.toBeInTheDocument();
    });

    it("hides IssueQueuePanel on Settings tab", () => {
      stubDefaults({ projects: [makeProjectWithGitHub()], benches: [] });
      renderDashboard("/projects/proj-1/settings");
      expect(screen.queryByTestId("issue-queue-panel")).not.toBeInTheDocument();
    });

    it("preserves tab nav when switching from Benches to Settings", async () => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      const { router } = renderWithNavigation("/projects/proj-1");
      expect(screen.getByRole("link", { name: "Benches" })).toBeInTheDocument();
      await act(async () => {
        await router.navigate("/projects/proj-1/settings");
      });
      expect(screen.getByRole("link", { name: "Benches" })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Settings" })).toBeInTheDocument();
    });

    it("hides panel toggle buttons on Settings tab", () => {
      stubDefaults({ projects: [makeProjectWithGitHub()], benches: [] });
      renderDashboard("/projects/proj-1/settings");
      // IssueQueuePanel not rendered on Settings tab: no collapse button
      expect(screen.queryByTestId("collapse-queue")).not.toBeInTheDocument();
      // Tab nav expand button only shows when collapsed: not shown here (not collapsed + on settings)
      expect(screen.queryByLabelText("Show cut list")).not.toBeInTheDocument();
    });

    it("redirects unknown child paths to the Benches tab", () => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard("/projects/proj-1/nonexistent");
      // The catch-all child route redirects to the index (Benches), so the settings
      // tile grid must not be present and the bench grid must be rendered instead.
      expect(screen.queryByText("Setup")).not.toBeInTheDocument();
      expect(screen.getAllByTestId("empty-bench-card")).toHaveLength(3);
    });
  });

  describe("missing-plugin prompt", () => {
    const missingIntegration: ProjectIntegrationState = {
      effective: { plugin: "jira-self-hosted", pluginSource: "https://example.com/p.git" },
      committed: { plugin: "jira-self-hosted", pluginSource: "https://example.com/p.git" },
      override: null,
      plugin: { id: "jira-self-hosted", installed: false, status: null, manifest: null },
      captionKey: "yaml-only",
    };

    it("renders MissingPluginDialog when integration plugin is not installed", () => {
      stubDefaults({
        projects: [makeProject()],
        benches: [],
        integration: missingIntegration,
      });
      renderDashboard("/projects/proj-1");
      const dialog = screen.getByTestId("missing-plugin-dialog");
      expect(dialog).toBeInTheDocument();
      expect(dialog).toHaveAttribute("data-plugin-id", "jira-self-hosted");
    });

    it("does not render the dialog when no plugin is referenced", () => {
      stubDefaults({
        projects: [makeProject()],
        benches: [],
        integration: {
          effective: {},
          committed: null,
          override: null,
          plugin: null,
          captionKey: "none",
        },
      });
      renderDashboard("/projects/proj-1");
      expect(screen.queryByTestId("missing-plugin-dialog")).toBeNull();
    });

    it("does not render the dialog when the plugin is installed", () => {
      stubDefaults({
        projects: [makeProject()],
        benches: [],
        integration: {
          effective: { plugin: "github-com" },
          committed: { plugin: "github-com" },
          override: null,
          plugin: {
            id: "github-com",
            installed: true,
            status: "enabled",
            manifest: { name: "GitHub.com" },
          },
          captionKey: "yaml-only",
        },
      });
      renderDashboard("/projects/proj-1");
      expect(screen.queryByTestId("missing-plugin-dialog")).toBeNull();
    });

    it("dismisses the dialog after Skip and keeps it dismissed for the session", async () => {
      const user = userEvent.setup();
      stubDefaults({
        projects: [makeProject()],
        benches: [],
        integration: missingIntegration,
      });
      renderDashboard("/projects/proj-1");
      expect(screen.getByTestId("missing-plugin-dialog")).toBeInTheDocument();
      await user.click(screen.getByTestId("missing-plugin-dialog-skip"));
      expect(screen.queryByTestId("missing-plugin-dialog")).toBeNull();
    });
  });

  describe("enable-plugin prompt (IP-WU-053)", () => {
    const disabledPlugin: NonNullable<ProjectIntegrationState["plugin"]> = {
      id: "github-com",
      installed: true,
      status: "disabled",
      manifest: { name: "GitHub.com" },
    };
    const disabledIntegration: ProjectIntegrationState = {
      effective: { plugin: "github-com" },
      committed: { plugin: "github-com" },
      override: null,
      plugin: disabledPlugin,
      captionKey: "yaml-only",
    };

    it("renders EnablePluginPromptModal when integration plugin is installed-but-disabled (IP-TC-120)", () => {
      stubDefaults({
        projects: [makeProject()],
        benches: [],
        integration: disabledIntegration,
      });
      renderDashboard("/projects/proj-1");
      const modal = screen.getByTestId("enable-plugin-modal");
      expect(modal).toBeInTheDocument();
      expect(modal).toHaveAttribute("data-plugin-id", "github-com");
      expect(modal).toHaveAttribute("data-plugin-name", "GitHub.com");
    });

    it("falls back to plugin id when manifest name is missing", () => {
      stubDefaults({
        projects: [makeProject()],
        benches: [],
        integration: {
          ...disabledIntegration,
          plugin: { ...disabledPlugin, manifest: null },
        },
      });
      renderDashboard("/projects/proj-1");
      expect(screen.getByTestId("enable-plugin-modal")).toHaveAttribute(
        "data-plugin-name",
        "github-com",
      );
    });

    it("does not render the prompt when status is enabled", () => {
      stubDefaults({
        projects: [makeProject()],
        benches: [],
        integration: {
          ...disabledIntegration,
          plugin: { ...disabledPlugin, status: "enabled" },
        },
      });
      renderDashboard("/projects/proj-1");
      expect(screen.queryByTestId("enable-plugin-modal")).toBeNull();
    });

    it("does not render the prompt when status is errored", () => {
      stubDefaults({
        projects: [makeProject()],
        benches: [],
        integration: {
          ...disabledIntegration,
          plugin: { ...disabledPlugin, status: "errored" },
        },
      });
      renderDashboard("/projects/proj-1");
      expect(screen.queryByTestId("enable-plugin-modal")).toBeNull();
    });

    it("renders MissingPluginDialog (not EnablePluginPromptModal) when plugin is not installed (IP-TC-192)", () => {
      stubDefaults({
        projects: [makeProject()],
        benches: [],
        integration: {
          effective: { plugin: "jira-self-hosted" },
          committed: { plugin: "jira-self-hosted" },
          override: null,
          plugin: { id: "jira-self-hosted", installed: false, status: null, manifest: null },
          captionKey: "yaml-only",
        },
      });
      renderDashboard("/projects/proj-1");
      expect(screen.getByTestId("missing-plugin-dialog")).toBeInTheDocument();
      expect(screen.queryByTestId("enable-plugin-modal")).toBeNull();
    });

    it("dismisses the prompt after Cancel and stays dismissed for the session (IP-TC-121)", async () => {
      const user = userEvent.setup();
      stubDefaults({
        projects: [makeProject()],
        benches: [],
        integration: disabledIntegration,
      });
      renderDashboard("/projects/proj-1");
      expect(screen.getByTestId("enable-plugin-modal")).toBeInTheDocument();
      await user.click(screen.getByTestId("enable-plugin-modal-cancel"));
      expect(screen.queryByTestId("enable-plugin-modal")).toBeNull();
    });
  });

  describe("breadcrumb (#214)", () => {
    const githubIntegration: ProjectIntegrationState = {
      effective: { plugin: "github-com" },
      committed: { plugin: "github-com" },
      override: null,
      plugin: {
        id: "github-com",
        installed: true,
        status: "enabled",
        manifest: { name: "GitHub.com" },
      },
      captionKey: "yaml-only",
    };

    function getBreadcrumb() {
      return screen.getByRole("navigation", { name: "Breadcrumb" });
    }

    it("renders Projects and project name on the single-project layout, without the integration name", () => {
      stubDefaults({
        projects: [makeProject()],
        benches: [],
        integration: githubIntegration,
      });
      renderDashboard("/projects/proj-1");
      const crumb = getBreadcrumb();
      expect(crumb).toHaveTextContent("Projects");
      expect(crumb).toHaveTextContent("My Project");
      expect(crumb).not.toHaveTextContent("GitHub.com");
    });

    it("links the Projects crumb to the projects overview", () => {
      stubDefaults({
        projects: [makeProject()],
        benches: [],
        integration: githubIntegration,
      });
      renderDashboard("/projects/proj-1");
      expect(screen.getByRole("link", { name: "Projects" })).toHaveAttribute("href", "/projects");
    });

    it("marks the project-name crumb as the current page", () => {
      stubDefaults({
        projects: [makeProject()],
        benches: [],
        integration: githubIntegration,
      });
      renderDashboard("/projects/proj-1");
      expect(screen.getByText("My Project")).toHaveAttribute("aria-current", "page");
    });

    it("is not rendered on the projects overview", () => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard();
      expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();
    });
  });

  describe("TestBench create flow (#467)", () => {
    function setTestBench(enabled: boolean) {
      mockedUseSettings.mockReturnValue({
        settings: { theme: "system", testBench: { enabled } },
        isLoading: false,
        updateSettings: vi.fn(),
      } as unknown as ReturnType<typeof useSettings>);
    }

    it("enables the empty-slot TestBench option when the feature is on", () => {
      setTestBench(true);
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard("/projects/proj-1");
      expect(screen.getAllByTestId("empty-bench-card")[0]).toHaveAttribute(
        "data-testbench-enabled",
        "true",
      );
    });

    it("disables the empty-slot TestBench option when the feature is off", () => {
      setTestBench(false);
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard("/projects/proj-1");
      expect(screen.getAllByTestId("empty-bench-card")[0]).toHaveAttribute(
        "data-testbench-enabled",
        "false",
      );
    });

    it("opens the spec picker from the empty-slot option", async () => {
      setTestBench(true);
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard("/projects/proj-1");
      expect(screen.queryByTestId("spec-picker")).toBeNull();
      await userEvent.click(screen.getAllByTestId("create-testbench-1")[0]);
      expect(screen.getByTestId("spec-picker")).toBeInTheDocument();
    });

    it("creates a TestBench, opens it on the testbench tab, and navigates to the bench", async () => {
      setTestBench(true);
      const { createMutate, getCapturedOptions } = stubDefaults({
        projects: [makeProject()],
        benches: [],
      });
      mockNavigate.mockClear();
      renderDashboard("/projects/proj-1");
      await userEvent.click(screen.getAllByTestId("create-testbench-1")[0]);
      await userEvent.click(screen.getByTestId("spec-picker-create"));

      expect(createMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: "proj-1",
          variant: "testbench",
          focusedSpecPath: "/repos/proj-1/.specifications/testbench/test-cases.json",
        }),
        expect.objectContaining({ onSuccess: expect.any(Function) }),
      );

      // Drive the success path: the bench should open on the testbench tab and
      // navigate to the bench detail.
      act(() => {
        getCapturedOptions().onSuccess?.(makeBench({ id: 2 }));
      });
      const store = JSON.parse(localStorage.getItem("roubo-bench-view-state") ?? "{}");
      expect(store["proj-1:2"].activeTab).toBe("testbench");
      expect(mockNavigate).toHaveBeenCalledWith("/projects/proj-1/benches/2");
    });

    it("surfaces a toast when TestBench creation fails", async () => {
      setTestBench(true);
      const { getCapturedOptions, addToast } = stubDefaults({
        projects: [makeProject()],
        benches: [],
      });
      renderDashboard("/projects/proj-1");
      await userEvent.click(screen.getAllByTestId("create-testbench-1")[0]);
      await userEvent.click(screen.getByTestId("spec-picker-create"));
      act(() => {
        getCapturedOptions().onError?.(new Error("nope"));
      });
      expect(addToast).toHaveBeenCalledWith("nope", expect.objectContaining({ duration: 8000 }));
    });
  });

  describe("the pile of waiting benches", () => {
    it.each([
      { page: "the projects overview", path: "/projects", text: "Projects" },
      { page: "the Benches page of a project", path: "/projects/proj-1", text: "Benches" },
    ])("can take the place of $page", ({ path, text }) => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard(path);
      const pile = screen.getByRole("complementary", { name: "Pile" });
      expect(within(pile).getAllByText(text)[0]).toBeInTheDocument();
    });

    it.each([
      { end: "drops it", finish: () => dndCallbacks.onDragEnd?.({ over: null }) },
      { end: "cancels the drag", finish: () => dndCallbacks.onDragCancel?.() },
    ])("waits while the user drags an issue to a bench, until the user $end", ({ finish }) => {
      stubDefaults({ projects: [makeProject()], benches: [] });
      renderDashboard("/projects/proj-1");
      const issue = { externalId: "EXT-5", title: "Dragged issue" };
      act(() => dndCallbacks.onDragStart?.({ active: { data: { current: { issue } } } }));
      expect(screen.getByRole("complementary", { name: "Held pile" })).toBeInTheDocument();
      act(finish);
      expect(screen.getByRole("complementary", { name: "Pile" })).toBeInTheDocument();
    });

    it.each([
      { when: "", projects: [makeProject()] },
      { when: " while the projects load", projects: undefined },
    ])("is off on the settings pages of a project$when", ({ projects }) => {
      stubDefaults({ projects, projectsLoading: !projects, benches: [] });
      renderDashboard("/projects/proj-1/settings");
      expect(screen.queryByRole("complementary", { name: "Pile" })).not.toBeInTheDocument();
    });
  });
});
