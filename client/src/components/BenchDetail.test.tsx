import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Routes, Route, useNavigate } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Bench, DirtyReason } from "@roubo/shared";
import App from "../App";
import BenchDetail from "./BenchDetail";
import { ApiError } from "../lib/api";
import { passTime, useFakeClock } from "../test/fake-clock";
import { refusal, server } from "../test/fake-server";
import { onShowBench, showBenchWindow } from "../lib/window-mode";

vi.mock("../hooks/useBenches");
vi.mock("../hooks/useProjects");
vi.mock("../hooks/useProjectIntegration", () => ({
  useProjectIntegration: vi.fn(() => ({ data: undefined })),
}));
vi.mock("../hooks/useClearingTracker");
vi.mock("../hooks/useContainers");
vi.mock("../hooks/usePlugins");
vi.mock("../hooks/useToast");
vi.mock("../hooks/useElapsed", () => ({ useElapsed: () => null }));
vi.mock("./ComponentStatusDot", () => ({ default: () => <span data-testid="status-dot" /> }));
vi.mock("./ToolButtons", () => ({ default: () => <span data-testid="tool-buttons" /> }));
vi.mock("./LogStream", () => ({ default: () => <div data-testid="log-stream" /> }));
vi.mock("./TerminalTabs", () => ({ default: () => <div data-testid="terminal-tabs" /> }));
vi.mock("./AssignContainerModal", () => ({ default: () => null }));
vi.mock("./RegisterProjectModal", () => ({ default: () => null }));
vi.mock("./BenchDashboard", () => ({ default: () => <p>The project</p> }));
vi.mock("./IssueTransitionDropdown", () => ({
  default: () => <span data-testid="issue-transition-dropdown" />,
}));
const issueAssignControlMock = vi.fn();
vi.mock("./IssueAssignControl", () => ({
  default: (props: Record<string, unknown>) => {
    issueAssignControlMock(props);
    return <span data-testid="issue-assign-control" />;
  },
}));
vi.mock("../hooks/useBenchIssue", () => ({
  useBenchIssue: vi.fn(() => ({ data: undefined })),
}));
// #978: stand in for the dialog so these tests assert the WIRING (does a
// missing-plugin start error open it, with which resolution, and does resuming
// retry the start), not the dialog's own rendering, which MissingPluginDialog.test
// covers.
vi.mock("./MissingPluginDialog", () => ({
  default: ({
    pluginId,
    componentName,
    benchLabel,
    resolution,
    onInstalled,
  }: {
    pluginId: string;
    componentName?: string;
    benchLabel?: string;
    resolution?: { state: string };
    onInstalled?: () => void;
  }) => (
    <div data-testid="missing-plugin-dialog">
      <span data-testid="missing-plugin-dialog-id">{pluginId}</span>
      <span data-testid="missing-plugin-dialog-component">{componentName}</span>
      <span data-testid="missing-plugin-dialog-bench">{benchLabel}</span>
      <span data-testid="missing-plugin-dialog-state">{resolution?.state}</span>
      <button data-testid="missing-plugin-dialog-installed" onClick={() => onInstalled?.()}>
        installed
      </button>
    </div>
  ),
}));

// #991 (AC3): the bench page's defensive consent fallback. We assert the
// WIRING (a consent-gate 400 opens the prompt, granting re-runs the start), not the
// dialog's own rendering, which ConsentReviewDialog.test covers.
vi.mock("./settings/plugins/ConsentReviewDialog", () => ({
  default: ({
    pluginId,
    pluginName,
    startTarget,
    onGranted,
    onClose,
  }: {
    pluginId: string;
    pluginName?: string;
    startTarget?: { component: string; benchLabel: string };
    onGranted?: () => void;
    onClose?: () => void;
  }) => (
    <div data-testid="consent-review-dialog">
      <span data-testid="consent-review-dialog-id">{pluginId}</span>
      <span data-testid="consent-review-dialog-name">{pluginName}</span>
      <span data-testid="consent-review-dialog-target">
        {startTarget ? `${startTarget.component} on ${startTarget.benchLabel}` : ""}
      </span>
      <button data-testid="consent-review-dialog-grant" onClick={() => onGranted?.()}>
        grant
      </button>
      <button data-testid="consent-review-dialog-close" onClick={() => onClose?.()}>
        close
      </button>
    </div>
  ),
}));

vi.mock("./testbench/TestBenchPanel", () => ({
  default: () => <div data-testid="testbench-panel" />,
}));
// The Delivery tab reads the delivery through React Query, which this file does
// not provide; its own suite covers it.
vi.mock("./delivery-v3/DeliveryTabSwitch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./delivery-v3/DeliveryTabSwitch")>()),
  default: ({ bench }: { bench: Bench }) => (
    <div data-testid="delivery-tab">{bench.focusedSpecPath}</div>
  ),
}));
import { useBenchIssue } from "../hooks/useBenchIssue";
const mockUseBenchIssue = vi.mocked(useBenchIssue);

import {
  useAllBenches,
  useBenchDetail,
  useStartBench,
  useStopBench,
  useTeardownBench,
  useCleanupAndRetryBench,
  useStartComponent,
  useStopComponent,
  useDismissBenchNotifications,
  useDismissNotification,
} from "../hooks/useBenches";
import { useProjects } from "../hooks/useProjects";
import { useProjectIntegration } from "../hooks/useProjectIntegration";
import { useTeardownTracker } from "../hooks/useClearingTracker";
import { useUnassignContainer } from "../hooks/useContainers";
import { usePlugins } from "../hooks/usePlugins";
import { useToast } from "../hooks/useToast";

const START_COMPONENT = "POST /projects/:projectId/benches/:benchId/components/:component/start";

const mockUseBenchDetail = vi.mocked(useBenchDetail);
const mockUseProjects = vi.mocked(useProjects);
const mockUseTeardownTracker = vi.mocked(useTeardownTracker);
const mockUseUnassignContainer = vi.mocked(useUnassignContainer);

function makeMutation() {
  return { mutate: vi.fn(), isPending: false } as never;
}

const baseBench = {
  id: 1,
  projectId: "proj-1",
  branch: "feature/my-branch",
  status: "active",
  provisioningSteps: [],
  teardownSteps: [],
  notifications: [],
  components: {
    server: {
      status: "running",
      startedAt: "2024-01-01T00:00:00Z",
      phases: [],
      setupComplete: true,
    },
  },
  ports: { frontend: 3000 },
  workspacePath: "/workspace/bench-1",
  createdAt: "2024-01-01T00:00:00Z",
  assignedContainers: {},
  assignedIssue: null,
};

const baseProject = {
  id: "proj-1",
  repoPath: "/repo",
  configValid: true,
  config: {
    project: { name: "my-app", displayName: "My App" },
    components: { server: { type: "process", command: "npm start" } },
  },
};

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  vi.mocked(useStartBench).mockReturnValue(makeMutation());
  vi.mocked(useStopBench).mockReturnValue(makeMutation());
  vi.mocked(useTeardownBench).mockReturnValue(makeMutation());
  vi.mocked(useCleanupAndRetryBench).mockReturnValue(makeMutation());
  vi.mocked(useStartComponent).mockReturnValue({
    mutate: vi.fn(),
    mutateAsync: vi.fn(() => Promise.resolve()),
    isPending: false,
  } as never);
  vi.mocked(useStopComponent).mockReturnValue(makeMutation());
  vi.mocked(useDismissBenchNotifications).mockReturnValue(makeMutation());
  vi.mocked(useDismissNotification).mockReturnValue(makeMutation());
  mockUseUnassignContainer.mockReturnValue(makeMutation());
  vi.mocked(usePlugins).mockReturnValue({
    data: { hostApiVersion: "1.0.0", plugins: [] },
  } as never);
  mockUseTeardownTracker.mockReturnValue({ register: vi.fn(), teardowns: new Map() } as never);
  mockUseProjects.mockReturnValue({ data: [baseProject] } as never);
  vi.mocked(useToast).mockReturnValue({ addToast: vi.fn(), removeToast: vi.fn() });

  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
    writable: true,
    configurable: true,
  });
});

function renderBench(bench = baseBench as never) {
  mockUseBenchDetail.mockReturnValue({ data: bench, isLoading: false, isError: false } as never);
  return render(
    <MemoryRouter initialEntries={["/projects/proj-1/benches/1"]}>
      <Routes>
        <Route path="/projects/:projectId/benches/:benchId" element={<BenchDetail />} />
        <Route path="/projects/:projectId" element={<div>Project page</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("BenchDetail", () => {
  it("shows loading state while fetching", () => {
    mockUseBenchDetail.mockReturnValue({
      data: undefined,
      isLoading: true,
      isError: false,
    } as never);
    render(
      <MemoryRouter initialEntries={["/projects/proj-1/benches/1"]}>
        <Routes>
          <Route path="/projects/:projectId/benches/:benchId" element={<BenchDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText(/loading/i)).toBeInTheDocument();
  });

  it("shows not found state when bench missing", () => {
    mockUseBenchDetail.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
    } as never);
    render(
      <MemoryRouter initialEntries={["/projects/proj-1/benches/1"]}>
        <Routes>
          <Route path="/projects/:projectId/benches/:benchId" element={<BenchDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText(/bench not found/i)).toBeInTheDocument();
  });

  it("copies the workspace path", async () => {
    renderBench();
    await userEvent.click(screen.getByRole("tab", { name: /info/i }));
    await userEvent.click(screen.getByRole("button", { name: "Copy workspace path" }));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(baseBench.workspacePath);
    expect(screen.getByText("Copied")).toBeInTheDocument();
  });

  it("renders branch name", () => {
    renderBench();
    expect(screen.getByText("feature/my-branch")).toBeInTheDocument();
  });

  it('renders "Branched from" line when bench has baseBranch and baseCommit', () => {
    renderBench({ ...baseBench, baseBranch: "main", baseCommit: "abc1234" } as never);
    expect(screen.getByText(/branched from/i)).toBeInTheDocument();
    expect(screen.getByText("main")).toBeInTheDocument();
    expect(screen.getByText("abc1234")).toBeInTheDocument();
  });

  it('hides the "Branched from" line when base fields are absent', () => {
    renderBench();
    expect(screen.queryByText(/branched from/i)).not.toBeInTheDocument();
  });

  it("shows running status badge", () => {
    renderBench();
    expect(screen.getByText("active")).toBeInTheDocument();
  });

  it("shows Stop All button when bench is active", () => {
    renderBench();
    expect(screen.getByRole("button", { name: /stop all/i })).toBeInTheDocument();
  });

  it("shows Start All button when bench is inactive", () => {
    renderBench({ ...baseBench, status: "inactive" } as never);
    expect(screen.getByRole("button", { name: /start all/i })).toBeInTheDocument();
  });

  it("renders component entries", () => {
    renderBench();
    expect(screen.getByText("server")).toBeInTheDocument();
  });

  it("renders port information in Info tab", async () => {
    renderBench();
    await userEvent.click(screen.getByRole("tab", { name: /info/i }));
    expect(screen.getByText("3000")).toBeInTheDocument();
  });

  it("renders workspace path in Info tab", async () => {
    renderBench();
    await userEvent.click(screen.getByRole("tab", { name: /info/i }));
    expect(screen.getByText("/workspace/bench-1")).toBeInTheDocument();
  });

  it("shows teardown dialog when Clear is clicked", async () => {
    renderBench();
    await userEvent.click(screen.getByRole("button", { name: /clear/i }));
    expect(screen.getByText(/clear bench/i)).toBeInTheDocument();
  });

  // #985 / #902: React Aria omits aria-modal and strips the prop, so the
  // shared stampAriaModal ref is what makes the modality explicit to AT.
  it("stamps aria-modal on the teardown dialog", async () => {
    renderBench();
    await userEvent.click(screen.getByRole("button", { name: /clear/i }));
    expect(screen.getByRole("dialog")).toHaveAttribute("aria-modal", "true");
  });

  it("calls teardown mutation and registerTeardown (via onSuccess) when confirmed in dialog", async () => {
    const registerTeardown = vi.fn();
    const teardownMutate = vi.fn((_vars: unknown, options?: { onSuccess?: () => void }) => {
      options?.onSuccess?.();
    });
    vi.mocked(useTeardownBench).mockReturnValue({
      mutate: teardownMutate,
      isPending: false,
    } as never);
    mockUseTeardownTracker.mockReturnValue({
      register: registerTeardown,
      teardowns: new Map(),
    } as never);
    renderBench();
    await userEvent.click(screen.getByRole("button", { name: /clear/i }));
    const dialog = screen.getByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: /^clear$/i }));
    expect(teardownMutate).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "proj-1", benchId: 1 }),
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
    expect(registerTeardown).toHaveBeenCalledWith("proj-1", 1, "feature/my-branch");
  });

  it("shows a toast when cleanup and retry fails", async () => {
    const addToast = vi.fn();
    vi.mocked(useToast).mockReturnValue({ addToast, removeToast: vi.fn() });
    const cleanupMutate = vi.fn(
      (_vars: unknown, options?: { onError?: (err: unknown) => void }) => {
        options?.onError?.(new Error("git worktree remove --force /workspace/bench-1 failed"));
      },
    );
    vi.mocked(useCleanupAndRetryBench).mockReturnValue({
      mutate: cleanupMutate,
      isPending: false,
    } as never);
    renderBench({ ...baseBench, status: "error", error: "provisioning failed" } as never);
    await userEvent.click(screen.getByRole("button", { name: /cleanup & retry/i }));
    expect(addToast).toHaveBeenCalledWith(
      "git worktree remove --force /workspace/bench-1 failed",
      expect.objectContaining({ duration: 8000 }),
    );
  });

  it("collapses long errors with a Show more toggle by default", async () => {
    const longError = "x".repeat(500);
    renderBench({ ...baseBench, status: "error", error: longError } as never);
    const errorParagraph = screen.getByText(longError);
    expect(errorParagraph.className).toContain("line-clamp-3");
    expect(screen.getByRole("button", { name: /show more/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /show less/i })).not.toBeInTheDocument();
  });

  it("expands long errors when Show more is clicked", async () => {
    const longError = "x".repeat(500);
    renderBench({ ...baseBench, status: "error", error: longError } as never);
    await userEvent.click(screen.getByRole("button", { name: /show more/i }));
    const errorParagraph = screen.getByText(longError);
    expect(errorParagraph.className).not.toContain("line-clamp-3");
    expect(screen.getByRole("button", { name: /show less/i })).toBeInTheDocument();
  });

  it("does not show a collapse toggle for short errors", () => {
    renderBench({ ...baseBench, status: "error", error: "provisioning failed" } as never);
    expect(screen.queryByRole("button", { name: /show more/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /show less/i })).not.toBeInTheDocument();
  });

  it("keeps Cleanup & Retry visible when the error is collapsed and expanded", async () => {
    const longError = "x".repeat(500);
    renderBench({ ...baseBench, status: "error", error: longError } as never);
    expect(screen.getByRole("button", { name: /cleanup & retry/i })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /show more/i }));
    expect(screen.getByRole("button", { name: /cleanup & retry/i })).toBeInTheDocument();
  });

  // AP-NFR-003: a failed auto-launch must stay visible on the bench until the
  // user dismisses it, including the paths the resolver tried (TODO: cite
  // tracking issue once filed).
  it("renders the structured launch failure, including every path tried", () => {
    renderBench({
      ...baseBench,
      notifications: [
        {
          id: "n1",
          type: "agent-launch-failed",
          priority: "action-needed",
          createdAt: "2026-01-01T00:00:00.000Z",
          launchFailure: {
            class: "missing-binary",
            message: 'Acme Agent could not start: the "acme" CLI was not found.',
            guidance: "Install the agent CLI. Tried: /usr/bin/acme, /opt/acme/bin/acme.",
            actions: ["open-plugin-settings"],
          },
        },
      ],
    } as never);

    const panel = screen.getByTestId("agent-launch-failure-inline");
    expect(panel).toHaveTextContent('the "acme" CLI was not found');
    expect(panel).toHaveTextContent("Tried: /usr/bin/acme, /opt/acme/bin/acme");
  });

  it("dismisses the structured launch failure notification", async () => {
    const dismissNotification = vi.fn();
    vi.mocked(useDismissNotification).mockReturnValue({
      mutate: dismissNotification,
      isPending: false,
    } as never);
    renderBench({
      ...baseBench,
      notifications: [
        {
          id: "launch-failed-1",
          type: "agent-launch-failed",
          priority: "action-needed",
          createdAt: "2026-01-01T00:00:00.000Z",
          launchFailure: {
            class: "missing-binary",
            message: 'Acme Agent could not start: the "acme" CLI was not found.',
            actions: [],
          },
        },
      ],
    } as never);

    await userEvent.click(screen.getByTestId("agent-launch-failure-dismiss"));

    expect(dismissNotification).toHaveBeenCalledWith({
      projectId: "proj-1",
      benchId: 1,
      notificationId: "launch-failed-1",
    });
  });

  it("renders a plain message and dismiss control for a launch failure with no structured detail", async () => {
    const dismissNotification = vi.fn();
    vi.mocked(useDismissNotification).mockReturnValue({
      mutate: dismissNotification,
      isPending: false,
    } as never);
    renderBench({
      ...baseBench,
      notifications: [
        {
          id: "launch-failed-2",
          type: "agent-launch-failed",
          priority: "action-needed",
          createdAt: "2026-01-01T00:00:00.000Z",
          metadata: { message: "No AI coding agent is available to launch." },
        },
      ],
    } as never);

    expect(screen.getByText("No AI coding agent is available to launch.")).toBeInTheDocument();
    expect(screen.queryByTestId("agent-launch-failure-inline")).toBeNull();

    await userEvent.click(screen.getByTestId("agent-launch-failed-dismiss"));

    expect(dismissNotification).toHaveBeenCalledWith({
      projectId: "proj-1",
      benchId: 1,
      notificationId: "launch-failed-2",
    });
  });

  describe("an agent that died unexpectedly", () => {
    const unexpectedNotification = (
      id: string,
      label: string,
      signal: string | null = "SIGKILL",
    ) => ({
      id,
      type: "agent-exited-unexpectedly",
      priority: "action-needed",
      sourceSessionId: `session-${id}`,
      createdAt: "2026-01-01T00:00:00.000Z",
      metadata: { label },
      unexpectedExit: {
        exitCode: signal === null ? 3 : 137,
        signal,
        timeToExitMs: 45 * 60 * 1000,
        endedAt: "2026-01-01T00:45:00.000Z",
      },
    });

    it("shows what ended the agent without opening a terminal", () => {
      renderBench({
        ...baseBench,
        notifications: [unexpectedNotification("n1", "Session 1 - demo #1")],
      } as never);

      const panel = screen.getByTestId("agent-unexpected-exit-inline");
      expect(panel).toHaveTextContent("SIGKILL (exit 137)");
      expect(panel).toHaveTextContent("45 minutes");
      expect(screen.getByTestId("agent-unexpected-exit-label")).toHaveTextContent(
        "Session 1 - demo #1",
      );
    });

    it("shows one notice per session that died", () => {
      renderBench({
        ...baseBench,
        notifications: [
          unexpectedNotification("n1", "Session 1"),
          unexpectedNotification("n2", "Session 2", null),
        ],
      } as never);

      expect(screen.getAllByTestId("agent-unexpected-exit-inline")).toHaveLength(2);
    });

    it("dismisses only the notice it belongs to", async () => {
      const dismissNotification = vi.fn();
      vi.mocked(useDismissNotification).mockReturnValue({
        mutate: dismissNotification,
        isPending: false,
      } as never);
      renderBench({
        ...baseBench,
        notifications: [
          unexpectedNotification("n1", "Session 1"),
          unexpectedNotification("n2", "Session 2"),
        ],
      } as never);

      await userEvent.click(screen.getAllByTestId("agent-unexpected-exit-dismiss")[1]);

      expect(dismissNotification).toHaveBeenCalledWith({
        projectId: "proj-1",
        benchId: 1,
        notificationId: "n2",
      });
    });

    it("renders nothing for a notice that carries no record of the exit", () => {
      renderBench({
        ...baseBench,
        notifications: [
          { ...unexpectedNotification("n1", "Session 1"), unexpectedExit: undefined },
        ],
      } as never);

      expect(screen.queryByTestId("agent-unexpected-exit-inline")).toBeNull();
    });
  });

  it("renders nothing extra when the bench has no agent-launch-failed notification", () => {
    renderBench();
    expect(screen.queryByTestId("agent-launch-failure-inline")).toBeNull();
    expect(screen.queryByTestId("agent-launch-failed-dismiss")).toBeNull();
  });

  it("announces an agent fallback with its from, to and reason, and dismisses it", async () => {
    const dismissNotification = vi.fn();
    vi.mocked(useDismissNotification).mockReturnValue({
      mutate: dismissNotification,
      isPending: false,
    } as never);
    renderBench({
      ...baseBench,
      notifications: [
        {
          id: "fallback-1",
          type: "agent-fallback",
          priority: "info",
          createdAt: "2026-01-01T00:00:00.000Z",
          metadata: { from: "codex", to: "claude-code", reason: "codex is not installed" },
        },
      ],
    } as never);

    expect(screen.getByTestId("agent-fallback-notice")).toHaveTextContent(
      "Started claude-code instead of the default agent codex: codex is not installed",
    );

    await userEvent.click(screen.getByTestId("agent-fallback-dismiss"));

    expect(dismissNotification).toHaveBeenCalledWith({
      projectId: "proj-1",
      benchId: 1,
      notificationId: "fallback-1",
    });
  });

  it("keeps sticky launch notices visible when the header is collapsed", async () => {
    renderBench({
      ...baseBench,
      notifications: [
        {
          id: "launch-failed-3",
          type: "agent-launch-failed",
          priority: "action-needed",
          createdAt: "2026-01-01T00:00:00.000Z",
          metadata: { message: "No AI coding agent is available to launch." },
        },
        {
          id: "fallback-2",
          type: "agent-fallback",
          priority: "info",
          createdAt: "2026-01-01T00:00:00.000Z",
          metadata: { from: "codex", to: "claude-code" },
        },
      ],
    } as never);

    await userEvent.click(screen.getByRole("button", { name: /collapse bench header/i }));

    expect(screen.getByText("No AI coding agent is available to launch.")).toBeInTheDocument();
    expect(screen.getByTestId("agent-fallback-notice")).toBeInTheDocument();
  });

  it("recollapses when the error string changes after being expanded", async () => {
    const firstError = "x".repeat(500);
    const secondError = "y".repeat(500);
    mockUseBenchDetail.mockReturnValue({
      data: { ...baseBench, status: "error", error: firstError } as never,
      isLoading: false,
      isError: false,
    } as never);
    const { rerender } = render(
      <MemoryRouter initialEntries={["/projects/proj-1/benches/1"]}>
        <Routes>
          <Route path="/projects/:projectId/benches/:benchId" element={<BenchDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByRole("button", { name: /show more/i }));
    expect(screen.getByRole("button", { name: /show less/i })).toBeInTheDocument();

    mockUseBenchDetail.mockReturnValue({
      data: { ...baseBench, status: "error", error: secondError } as never,
      isLoading: false,
      isError: false,
    } as never);
    rerender(
      <MemoryRouter initialEntries={["/projects/proj-1/benches/1"]}>
        <Routes>
          <Route path="/projects/:projectId/benches/:benchId" element={<BenchDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText(secondError).className).toContain("line-clamp-3");
    expect(screen.getByRole("button", { name: /show more/i })).toBeInTheDocument();
  });

  it("sets aria-expanded on the disclosure button to reflect state", async () => {
    const longError = "x".repeat(500);
    renderBench({ ...baseBench, status: "error", error: longError } as never);
    const toggle = screen.getByRole("button", { name: /show more/i });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveAttribute("aria-controls", "bench-error-message");
    await userEvent.click(toggle);
    expect(screen.getByRole("button", { name: /show less/i })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("renders tool buttons", () => {
    renderBench();
    expect(screen.getByTestId("tool-buttons")).toBeInTheDocument();
  });

  it("renders provisioning steps during preparation", () => {
    const preparingBench = {
      ...baseBench,
      status: "preparing",
      provisioningSteps: [{ id: "step-1", label: "Installing", status: "running" }],
    };
    renderBench(preparingBench as never);
    expect(screen.getByText("Installing")).toBeInTheDocument();
  });

  it("shows blocked badge and renders the blocker refs (string[]) when assigned issue has blockers", async () => {
    renderBench({
      ...baseBench,
      assignedIssue: {
        number: 42,
        title: "Fix the bug",
        // blockedBy is now a string[] of externalIds.
        blockedBy: ["owner/repo#10"],
      },
    } as never);
    const badge = screen.getByRole("button", { name: /blocked/i });
    expect(badge).toBeInTheDocument();

    // The tooltip renders each blocker via shortIssueRef (strips the owner/repo).
    // A React Aria TooltipTrigger opens on hover only when the last input was
    // the pointer, so move the pointer over the page before hovering (#1734).
    await userEvent.pointer({ target: document.body });
    await userEvent.hover(badge);
    expect(await screen.findByText("#10")).toBeInTheDocument();
  });

  it("does not show blocked badge when assigned issue has no blockers", () => {
    renderBench({
      ...baseBench,
      assignedIssue: { number: 42, title: "Fix the bug", blockedBy: [] },
    } as never);
    expect(screen.queryByRole("button", { name: /blocked/i })).not.toBeInTheDocument();
  });

  it("does not show blocked badge when assigned issue has no blockedBy field", () => {
    renderBench({
      ...baseBench,
      assignedIssue: { number: 42, title: "Fix the bug" },
    } as never);
    expect(screen.queryByRole("button", { name: /blocked/i })).not.toBeInTheDocument();
  });

  describe("IP-WU-033: alert-backed bench (IP-TC-095)", () => {
    function mockBenchIssue(issueType: string | null) {
      mockUseBenchIssue.mockReturnValue({
        data: {
          integrationId: "github-com",
          externalId: "org/repo#code-scanning-7",
          externalUrl: "https://github.com/org/repo/security/code-scanning/7",
          title: "SQL injection",
          body: null,
          currentState: "open",
          allowedTransitions: [],
          assignees: [],
          labels: [],
          issueType,
          blocks: [],
          blockedBy: [],
          updatedAt: "2026-05-24T00:00:00Z",
          raw: null,
        },
      } as never);
    }

    function renderAlertBench(bench: typeof baseBench) {
      mockUseBenchDetail.mockReturnValue({
        data: bench,
        isLoading: false,
        isError: false,
      } as never);
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      return render(
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={["/projects/proj-1/benches/1"]}>
            <Routes>
              <Route path="/projects/:projectId/benches/:benchId" element={<BenchDetail />} />
              <Route path="/projects/:projectId" element={<div>Project page</div>} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    }

    const alertBench = {
      ...baseBench,
      assignedIssue: {
        number: 7,
        integrationId: "github-com",
        externalId: "org/repo#code-scanning-7",
        title: "SQL injection",
      },
    };

    it("hides the Transition dropdown and shows the muted Resolved-by-pushing-code line", () => {
      mockBenchIssue("security-code-scanning");
      renderAlertBench(alertBench as never);
      expect(screen.queryByTestId("issue-transition-dropdown")).not.toBeInTheDocument();
      expect(screen.getByTestId("alert-bench-transition-explanation")).toHaveTextContent(
        "Resolved by pushing code that fixes the underlying alert. GitHub auto-closes the alert.",
      );
    });

    it("passes isDisabled and the documented tooltip copy to IssueAssignControl (IP-TC-095)", () => {
      mockBenchIssue("security-dependabot");
      renderAlertBench(alertBench as never);
      expect(screen.getByTestId("issue-assign-control")).toBeInTheDocument();
      const props = issueAssignControlMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(props.isDisabled).toBe(true);
      expect(props.disabledTooltip).toBe(
        "Security alerts cannot be assigned from Roubo. They are repo-level findings, not user-assigned work.",
      );
    });

    it("renders the Transition dropdown and a non-disabled Assign for non-security issueTypes", () => {
      mockBenchIssue("bug");
      renderAlertBench(alertBench as never);
      expect(screen.getByTestId("issue-transition-dropdown")).toBeInTheDocument();
      expect(screen.queryByTestId("alert-bench-transition-explanation")).not.toBeInTheDocument();
      const props = issueAssignControlMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(props.isDisabled).toBeFalsy();
      expect(props.disabledTooltip).toBeUndefined();
    });
  });

  describe("notification indicators", () => {
    it("calls dismissBenchNotifications on mount to clear bench-level notifications", () => {
      const dismissMutate = vi.fn();
      vi.mocked(useDismissBenchNotifications).mockReturnValue({
        mutate: dismissMutate,
        isPending: false,
      } as never);
      renderBench();
      expect(dismissMutate).toHaveBeenCalledWith({ projectId: "proj-1", benchId: 1 });
    });

    it("shows notification indicator on Terminal tab for session-scoped notifications", () => {
      renderBench({
        ...baseBench,
        notifications: [
          {
            id: "n1",
            type: "agent-waiting",
            priority: "action-needed",
            sourceSessionId: "term-1",
            createdAt: "2024-01-01T00:00:00Z",
          },
        ],
      } as never);
      const terminalTab = screen.getByRole("tab", { name: /terminal/i });
      expect(terminalTab.querySelector('[role="img"]')).not.toBeNull();
    });

    it("does not show notification indicator on Terminal tab for bench-level notifications", () => {
      renderBench({
        ...baseBench,
        notifications: [
          { id: "n1", type: "bench-ready", priority: "info", createdAt: "2024-01-01T00:00:00Z" },
        ],
      } as never);
      const terminalTab = screen.getByRole("tab", { name: /terminal/i });
      expect(terminalTab.querySelector('[role="img"]')).toBeNull();
    });

    it("does not show notification indicator on Terminal tab when bench has no notifications", () => {
      renderBench({ ...baseBench, notifications: [] } as never);
      const terminalTab = screen.getByRole("tab", { name: /terminal/i });
      expect(terminalTab.querySelector('[role="img"]')).toBeNull();
    });
  });

  describe("in the desktop app", () => {
    const openBenchWindow = vi.fn();
    const closeWindow = vi.fn();
    const POP_OUT = { name: "Pop out" };
    const SERVED = baseBench as unknown as Bench;

    /** The page is the one of the window of `windowKey`, while `keys` are open. */
    const openPageOf = (windowKey: RouboWindowKey, keys?: RouboWindowKey[]) =>
      vi.stubGlobal("roubo", {
        windowKey,
        openBenchWindow,
        closeWindow,
        getAppVersion: () => new Promise(() => undefined),
        listWindows: () => (keys ? Promise.resolve({ keys }) : new Promise(() => undefined)),
        onWindowsChanged: () => () => undefined,
        onDeepLink: () => () => undefined,
        onFocusSession: () => () => undefined,
        onNavigate: () => () => undefined,
        setTitleBarOverlayTheme: vi.fn(),
        setBadgeCount: vi.fn(),
      });

    /** The whole app, on the page of the bench unless `route` is another one. */
    function renderApp(route = "/projects/proj-1/benches/1") {
      vi.stubGlobal(
        "EventSource",
        class extends EventTarget {
          close() {}
        },
      );
      // What the rest of the app reads. No test of this file is about it.
      server.hold("GET /system/status");
      server.hold("GET /marketplace/sources");
      server.hold("GET /settings");
      vi.mocked(useAllBenches).mockReturnValue({ data: [baseBench] } as never);
      mockUseBenchDetail.mockReturnValue({ data: baseBench } as never);
      return render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter initialEntries={[route]}>
            <App />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    }

    beforeEach(() => {
      openBenchWindow.mockReset().mockResolvedValue({ status: "opened" });
      closeWindow.mockReset().mockResolvedValue(undefined);
      server.answer("GET /benches", [SERVED]);
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    it("asks for the window of the bench on each press of Pop out, and stays on the bench", async () => {
      openPageOf("main");
      renderBench();
      await userEvent.click(screen.getByRole("button", POP_OUT));
      await userEvent.click(screen.getByRole("button", POP_OUT));
      expect(openBenchWindow.mock.calls).toEqual([
        ["proj-1", 1],
        ["proj-1", 1],
      ]);
      expect(screen.getByRole("heading", { name: "Bench 1" })).toBeInTheDocument();
    });

    it("says that the window could not be opened", async () => {
      const addToast = vi.fn();
      vi.mocked(useToast).mockReturnValue({ addToast, removeToast: vi.fn() });
      openBenchWindow.mockRejectedValue(new Error("Not a window that Roubo can open"));
      openPageOf("main");
      renderBench();
      await userEvent.click(screen.getByRole("button", POP_OUT));
      await waitFor(() =>
        expect(addToast.mock.calls).toEqual([["The window could not be opened"]]),
      );
    });

    it("offers no Pop out in a browser", () => {
      renderBench();
      expect(screen.queryByRole("button", POP_OUT)).not.toBeInTheDocument();
    });

    it("shows the bench in its own window with its name, and no sidebar and no Pop out", () => {
      document.title = "Roubo";
      openPageOf("bench:proj-1:1");
      const { unmount } = renderApp();
      // The title of the window is the second step of MBI-TC-041 (NeedsResponsePile.test.tsx).
      expect(document.title).toMatchInlineSnapshot(`"Bench 1 (My App)"`);
      expect(screen.getByRole("banner")).toHaveTextContent("Bench 1 (My App)");
      expect(screen.getByRole("tab", { name: /terminal/i })).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /components/i })).toBeInTheDocument();
      expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", POP_OUT)).not.toBeInTheDocument();
      unmount();

      openPageOf("main");
      renderApp();
      expect(document.title).toBe("Roubo");
      expect(screen.getByRole("navigation")).toBeInTheDocument();
    });

    it("shows the sidebar on another page of that window, until a window asks for the bench", async () => {
      document.title = "Roubo";
      openPageOf("bench:proj-1:1");
      renderApp("/updates");
      expect(screen.getByRole("navigation")).toBeInTheDocument();
      expect(document.title).toBe("Roubo");
      await showBenchWindow("proj-1", 2);
      await showBenchWindow("proj-1", 1);
      expect(await screen.findByRole("heading", { name: "Bench 1" })).toBeInTheDocument();
      expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    });

    it("clears the notifications of the bench again when a window asks for the bench", async () => {
      const dismiss = vi.fn();
      vi.mocked(useDismissBenchNotifications).mockReturnValue({ mutate: dismiss } as never);
      openPageOf("bench:proj-1:1");
      renderBench();
      dismiss.mockClear();
      await showBenchWindow("proj-1", 2);
      await showBenchWindow("proj-1", 1);
      await waitFor(() => expect(dismiss).toHaveBeenCalled());
      expect(dismiss.mock.calls).toEqual([[{ projectId: "proj-1", benchId: 1 }]]);
    });

    it("keeps the notifications of a bench that the window of another one shows", async () => {
      const dismiss = vi.fn();
      vi.mocked(useDismissBenchNotifications).mockReturnValue({ mutate: dismiss } as never);
      openPageOf("bench:proj-1:2");
      renderBench();
      dismiss.mockClear();
      const asked = vi.fn();
      const stop = onShowBench(asked);
      await showBenchWindow("proj-1", 2);
      await waitFor(() => expect(asked).toHaveBeenCalled());
      stop();
      expect(dismiss).not.toHaveBeenCalled();
    });

    it.each<{ name: string; route: string; benches: Bench[] }>([
      { name: "on the page of the bench", route: "/projects/proj-1/benches/1", benches: [] },
      { name: "on another page", route: "/updates", benches: [{ ...SERVED, id: 2 }] },
    ])("closes the window of a bench that was cleared, $name", async ({ route, benches }) => {
      openPageOf("bench:proj-1:1", ["main", "bench:proj-1:1"]);
      server.answer("GET /benches", benches);
      renderApp(route);
      await waitFor(() => expect(closeWindow).toHaveBeenCalledTimes(1));
    });

    it("closes that window also while it is hidden, and after a read that failed", async () => {
      useFakeClock();
      vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
      openPageOf("bench:proj-1:1", ["main", "bench:proj-1:1"]);
      server.answer("GET /benches", [SERVED], refusal(500, "Error"), []);
      renderApp();
      await waitFor(() => expect(server.requests("GET /benches")).toHaveLength(1));
      expect(closeWindow).not.toHaveBeenCalled();
      await passTime(5000);
      await passTime(5000);
      await waitFor(() => expect(closeWindow).toHaveBeenCalledTimes(1));
    });

    it("shows the project in a window that stays open after its bench was cleared", async () => {
      // The desktop app keeps the last window, whatever its page asks.
      openPageOf("bench:proj-1:1", ["bench:proj-1:1"]);
      server.answer("GET /benches", []);
      renderApp();
      expect(await screen.findByText("The project")).toBeInTheDocument();
    });

    it.each<{ name: string; key: RouboWindowKey; benches: Bench[] | null }>([
      { name: "whose bench is there", key: "bench:proj-1:1", benches: [SERVED] },
      { name: "that could not read the benches", key: "bench:proj-1:1", benches: null },
      { name: "that is the main one", key: "main", benches: [] },
    ])("closes no window $name", async ({ key, benches }) => {
      openPageOf(key, ["main", key]);
      server.answer("GET /benches", benches ?? refusal(500, "Internal Server Error"));
      renderApp();
      const reads = key === "main" ? 0 : 1;
      await waitFor(() => expect(server.requests("GET /benches")).toHaveLength(reads));
      await act(async () => undefined);
      expect(screen.getByRole("heading", { name: "Bench 1" })).toBeInTheDocument();
      expect(closeWindow).not.toHaveBeenCalled();
    });
  });

  describe("tab persistence", () => {
    it("restores the last-selected tab after unmount and remount", async () => {
      const { unmount } = renderBench();
      await userEvent.click(screen.getByRole("tab", { name: /info/i }));
      expect(screen.getByRole("tab", { name: /info/i })).toHaveAttribute("aria-selected", "true");

      unmount();
      renderBench();

      expect(screen.getByRole("tab", { name: /info/i })).toHaveAttribute("aria-selected", "true");
    });

    it("falls back to Components when the persisted tab is no longer available", () => {
      // "inspection" was a tab before the Inspection feature was removed; a
      // browser that last had it selected still carries it in localStorage.
      localStorage.setItem(
        "roubo-bench-view-state",
        JSON.stringify({ "proj-1:1": { activeTab: "inspection" } }),
      );
      renderBench();

      expect(screen.queryByRole("tab", { name: /inspection/i })).not.toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /components/i })).toHaveAttribute(
        "aria-selected",
        "true",
      );
    });

    it("keeps separate tab state per bench when navigating without unmounting", async () => {
      // Harness: a nav button + the route, so BenchDetail stays mounted
      // across navigation (react-router v6 keeps the same element alive when
      // only params change: this is the real-world bug path).
      function Harness() {
        const navigate = useNavigate();
        return (
          <>
            <button onClick={() => navigate("/projects/proj-1/benches/2")}>go-bench-2</button>
            <Routes>
              <Route path="/projects/:projectId/benches/:benchId" element={<BenchDetail />} />
            </Routes>
          </>
        );
      }

      mockUseBenchDetail.mockImplementation(
        (_projectId, benchId) =>
          ({
            data: { ...baseBench, id: benchId as number },
            isLoading: false,
            isError: false,
          }) as never,
      );

      render(
        <MemoryRouter initialEntries={["/projects/proj-1/benches/1"]}>
          <Harness />
        </MemoryRouter>,
      );

      // Select Info tab on bench 1
      await userEvent.click(screen.getByRole("tab", { name: /info/i }));
      expect(screen.getByRole("tab", { name: /info/i })).toHaveAttribute("aria-selected", "true");

      // Navigate to bench 2 without unmounting BenchDetail
      await userEvent.click(screen.getByRole("button", { name: /go-bench-2/i }));

      // Bench 2 has no persisted tab: should default to Components, NOT Info
      expect(screen.getByRole("tab", { name: /components/i })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      expect(screen.getByRole("tab", { name: /info/i })).toHaveAttribute("aria-selected", "false");
    });
  });

  describe("in the pile", () => {
    const inPile = (sessionId: string, raises = 0) => (
      <MemoryRouter initialEntries={["/projects/proj-2"]}>
        <Routes>
          <Route
            path="/projects/:projectId"
            element={<BenchDetail pile={{ projectId: "proj-1", benchId: 1, sessionId, raises }} />}
          />
          <Route path="*" element={<div>Another page</div>} />
        </Routes>
      </MemoryRouter>
    );
    const show = (answer: object) => mockUseBenchDetail.mockReturnValue(answer as never);
    const selected = () => screen.getByRole("tab", { selected: true });

    it("shows the bench of the card on its Terminal tab, and keeps the tab of its page", async () => {
      const page = renderBench();
      await userEvent.click(screen.getByRole("tab", { name: /info/i }));
      page.unmount();

      const { rerender, unmount } = render(inPile("a"));
      expect(mockUseBenchDetail).toHaveBeenLastCalledWith("proj-1", 1);
      expect(selected()).toHaveAccessibleName(/terminal/i);
      await userEvent.click(screen.getByRole("tab", { name: /components/i }));
      expect(selected()).toHaveAccessibleName(/components/i);
      rerender(inPile("b"));
      expect(selected()).toHaveAccessibleName(/terminal/i);
      unmount();

      renderBench();
      expect(selected()).toHaveAccessibleName(/info/i);
    });

    it("dismisses no notice of the bench", () => {
      const dismiss = vi.fn();
      vi.mocked(useDismissBenchNotifications).mockReturnValue({
        mutate: dismiss,
        isPending: false,
      } as never);
      show({ data: baseBench, isLoading: false, isError: false });
      render(inPile("a"));
      expect(dismiss).not.toHaveBeenCalled();
    });

    it("stays on the page when the bench is cleared", () => {
      show({ data: { ...baseBench, status: "clearing" }, isLoading: false, isError: false });
      const { rerender } = render(inPile("a"));
      show({ data: undefined, isLoading: false, isError: true });
      rerender(inPile("a"));
      expect(screen.getByText("Bench not found.")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Go back" })).not.toBeInTheDocument();
    });
  });

  describe("TestBench variant tab (#467, #466)", () => {
    const testbenchBench = {
      ...baseBench,
      variant: "testbench",
      focusedSpecPath: ".specifications/demo/test-cases.json",
    };

    it("renders a TestBench first tab while keeping all existing tabs", () => {
      renderBench(testbenchBench as never);
      const tabs = screen.getAllByRole("tab").map((t) => t.textContent);
      // TestBench is first, and the existing tabs remain.
      expect(tabs[0]).toMatch(/testbench/i);
      expect(screen.getByRole("tab", { name: /components/i })).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /terminal/i })).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /info/i })).toBeInTheDocument();
    });

    it("selects the TestBench tab by default and shows its panel", () => {
      renderBench(testbenchBench as never);
      expect(screen.getByRole("tab", { name: /testbench/i })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      expect(screen.getByTestId("testbench-panel")).toBeInTheDocument();
    });

    it("does not render the TestBench tab for a non-testbench bench", () => {
      renderBench();
      expect(screen.queryByRole("tab", { name: /testbench/i })).not.toBeInTheDocument();
    });

    it("opens on the TestBench tab when it is the persisted active tab (#467)", () => {
      localStorage.setItem(
        "roubo-bench-view-state",
        JSON.stringify({ "proj-1:1": { activeTab: "testbench" } }),
      );
      renderBench(testbenchBench as never);
      expect(screen.getByRole("tab", { name: /testbench/i })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      expect(screen.getByTestId("testbench-panel")).toBeInTheDocument();
    });

    it("ignores a persisted testbench tab for a non-testbench bench (#467)", () => {
      localStorage.setItem(
        "roubo-bench-view-state",
        JSON.stringify({ "proj-1:1": { activeTab: "testbench" } }),
      );
      renderBench();
      expect(screen.getByRole("tab", { name: /components/i })).toHaveAttribute(
        "aria-selected",
        "true",
      );
    });
  });

  describe("Spec Bench variant: badge and Delivery tab", () => {
    const specBench = {
      ...baseBench,
      variant: "specbench",
      focusedSpecPath: "/repos/proj-1/.specifications/fixture-spec",
      deliveryBindMode: "launch",
    };

    it("SB-TC-001: shows the Spec Bench variant badge and opens on the Delivery tab", () => {
      renderBench(specBench as never);
      expect(screen.getByTestId("bench-variant-badge")).toHaveTextContent("Spec Bench");
      const tabs = screen.getAllByRole("tab").map((t) => t.textContent);
      expect(tabs[0]).toMatch(/delivery/i);
      expect(screen.getByRole("tab", { name: /delivery/i })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      expect(screen.getByTestId("delivery-tab")).toHaveTextContent("fixture-spec");
      expect(screen.getByRole("tab", { name: /components/i })).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /terminal/i })).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /info/i })).toBeInTheDocument();
    });

    it("SB-TC-008: shows no Delivery tab and no variant badge on a plain bench or a TestBench", () => {
      localStorage.setItem(
        "roubo-bench-view-state",
        JSON.stringify({ "proj-1:1": { activeTab: "delivery" } }),
      );
      const { unmount } = renderBench();
      expect(screen.queryByRole("tab", { name: /delivery/i })).not.toBeInTheDocument();
      expect(screen.queryByTestId("bench-variant-badge")).not.toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /components/i })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      unmount();

      renderBench({
        ...baseBench,
        variant: "testbench",
        focusedSpecPath: ".specifications/demo/test-cases.json",
      } as never);
      expect(screen.queryByRole("tab", { name: /delivery/i })).not.toBeInTheDocument();
      expect(screen.queryByTestId("bench-variant-badge")).not.toBeInTheDocument();
    });

    it("warns in the Clear bench dialog that the delivery record goes with the workspace, while the workspace is removed", async () => {
      renderBench(specBench as never);
      await userEvent.click(screen.getByRole("button", { name: /clear/i }));
      expect(screen.getByTestId("delivery-record-warning")).toHaveTextContent(
        /delivery record .* will be deleted with it/,
      );
      await userEvent.click(screen.getByRole("checkbox", { name: /remove git worktree/i }));
      expect(screen.queryByTestId("delivery-record-warning")).not.toBeInTheDocument();
    });

    it("asks for a confirmation before Cleanup & Retry, and retries only once confirmed", async () => {
      const cleanupMutate = vi.fn();
      vi.mocked(useCleanupAndRetryBench).mockReturnValue({
        mutate: cleanupMutate,
        isPending: false,
      } as never);
      renderBench({ ...specBench, status: "error", error: "provisioning failed" } as never);

      await userEvent.click(screen.getByRole("button", { name: /cleanup & retry/i }));
      expect(cleanupMutate).not.toHaveBeenCalled();
      const dialog = screen.getByRole("dialog");
      expect(dialog).toHaveTextContent(/delivery record .* will be deleted/);
      await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      expect(cleanupMutate).not.toHaveBeenCalled();

      await userEvent.click(screen.getByRole("button", { name: /cleanup & retry/i }));
      await userEvent.click(screen.getByRole("button", { name: "Delete record and retry" }));
      expect(cleanupMutate).toHaveBeenCalledWith(
        { projectId: "proj-1", benchId: 1 },
        expect.objectContaining({ onError: expect.any(Function) }),
      );
    });

    it("shows no warning for a plain bench, which retries on one press", async () => {
      const cleanupMutate = vi.fn();
      vi.mocked(useCleanupAndRetryBench).mockReturnValue({
        mutate: cleanupMutate,
        isPending: false,
      } as never);
      renderBench({ ...baseBench, status: "error", error: "provisioning failed" } as never);
      await userEvent.click(screen.getByRole("button", { name: /cleanup & retry/i }));
      expect(cleanupMutate).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

      await userEvent.click(screen.getByRole("button", { name: /clear/i }));
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(screen.queryByTestId("delivery-record-warning")).not.toBeInTheDocument();
    });
  });

  describe("dirty-bench confirmation", () => {
    const dirtyReasons: DirtyReason[] = [
      { kind: "dirty-worktree", location: "workspace", detail: "3 modified" },
      { kind: "stash", location: "vendor/ui", detail: "2 stashes" },
    ];

    it("opens dirty-bench dialog when teardown returns 409 bench-dirty", async () => {
      const registerTeardown = vi.fn();
      const teardownMutate = vi.fn(
        (_vars: unknown, options?: { onError?: (err: unknown) => void }) => {
          options?.onError?.(new ApiError("dirty", 409, "bench-dirty", { reasons: dirtyReasons }));
        },
      );
      vi.mocked(useTeardownBench).mockReturnValue({
        mutate: teardownMutate,
        isPending: false,
      } as never);
      mockUseTeardownTracker.mockReturnValue({
        register: registerTeardown,
        teardowns: new Map(),
      } as never);

      renderBench();
      await userEvent.click(screen.getByRole("button", { name: /clear/i }));
      const firstDialog = screen.getByRole("dialog");
      await userEvent.click(within(firstDialog).getByRole("button", { name: /^clear$/i }));

      expect(
        screen.getByRole("dialog", { name: /uncommitted work detected/i }),
      ).toBeInTheDocument();
      expect(screen.getByText("3 modified")).toBeInTheDocument();
      expect(screen.getByText("2 stashes")).toBeInTheDocument();
      expect(registerTeardown).not.toHaveBeenCalled();
    });

    it("retries with force=true and calls registerTeardown when dirty dialog is confirmed", async () => {
      const registerTeardown = vi.fn();
      let callCount = 0;
      const teardownMutate = vi.fn(
        (
          _vars: unknown,
          options?: { onSuccess?: () => void; onError?: (err: unknown) => void },
        ) => {
          callCount++;
          if (callCount === 1) {
            options?.onError?.(
              new ApiError("dirty", 409, "bench-dirty", { reasons: dirtyReasons }),
            );
          } else {
            options?.onSuccess?.();
          }
        },
      );
      vi.mocked(useTeardownBench).mockReturnValue({
        mutate: teardownMutate,
        isPending: false,
      } as never);
      mockUseTeardownTracker.mockReturnValue({
        register: registerTeardown,
        teardowns: new Map(),
      } as never);

      renderBench();
      await userEvent.click(screen.getByRole("button", { name: /clear/i }));
      const firstDialog = screen.getByRole("dialog");
      await userEvent.click(within(firstDialog).getByRole("button", { name: /^clear$/i }));
      // Dirty dialog is open: confirm it
      await userEvent.click(screen.getByRole("button", { name: "Clear anyway" }));

      expect(teardownMutate).toHaveBeenCalledTimes(2);
      expect(teardownMutate).toHaveBeenLastCalledWith(
        expect.objectContaining({ projectId: "proj-1", benchId: 1, force: true }),
        expect.objectContaining({ onSuccess: expect.any(Function) }),
      );
      expect(registerTeardown).toHaveBeenCalledTimes(1);
      expect(registerTeardown).toHaveBeenCalledWith("proj-1", 1, "feature/my-branch");
    });

    it("closes dirty dialog without retrying when Cancel is pressed", async () => {
      const registerTeardown = vi.fn();
      const teardownMutate = vi.fn(
        (_vars: unknown, options?: { onError?: (err: unknown) => void }) => {
          options?.onError?.(new ApiError("dirty", 409, "bench-dirty", { reasons: dirtyReasons }));
        },
      );
      vi.mocked(useTeardownBench).mockReturnValue({
        mutate: teardownMutate,
        isPending: false,
      } as never);
      mockUseTeardownTracker.mockReturnValue({
        register: registerTeardown,
        teardowns: new Map(),
      } as never);

      renderBench();
      await userEvent.click(screen.getByRole("button", { name: /clear/i }));
      const firstDialog = screen.getByRole("dialog");
      await userEvent.click(within(firstDialog).getByRole("button", { name: /^clear$/i }));
      // Dirty dialog opens: cancel it
      await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

      expect(
        screen.queryByRole("dialog", { name: /uncommitted work detected/i }),
      ).not.toBeInTheDocument();
      expect(teardownMutate).toHaveBeenCalledTimes(1);
      expect(registerTeardown).not.toHaveBeenCalled();
    });

    it("does not show dirty dialog for removeWorkspace=false teardown", async () => {
      // With removeWorkspace=false the server never runs the dirty check, so the
      // client should simply succeed without any dirty dialog appearing.
      const teardownMutate = vi.fn((_vars: unknown, options?: { onSuccess?: () => void }) => {
        options?.onSuccess?.();
      });
      vi.mocked(useTeardownBench).mockReturnValue({
        mutate: teardownMutate,
        isPending: false,
      } as never);

      renderBench();
      await userEvent.click(screen.getByRole("button", { name: /clear/i }));
      // Uncheck "Remove git worktree" checkbox
      const checkbox = screen.getByRole("checkbox", { name: /remove git worktree/i });
      await userEvent.click(checkbox);
      const firstDialog = screen.getByRole("dialog");
      await userEvent.click(within(firstDialog).getByRole("button", { name: /^clear$/i }));

      expect(
        screen.queryByRole("dialog", { name: /uncommitted work detected/i }),
      ).not.toBeInTheDocument();
      expect(teardownMutate).toHaveBeenCalledWith(
        expect.objectContaining({ removeWorkspace: false }),
        expect.objectContaining({ onSuccess: expect.any(Function) }),
      );
    });

    it("clears stale forceError when a retry hits a fresh bench-dirty 409", async () => {
      const registerTeardown = vi.fn();
      let callCount = 0;
      const teardownMutate = vi.fn(
        (
          _vars: unknown,
          options?: { onSuccess?: () => void; onError?: (err: unknown) => void },
        ) => {
          callCount++;
          if (callCount === 1) {
            options?.onError?.(
              new ApiError("dirty", 409, "bench-dirty", { reasons: dirtyReasons }),
            );
          } else if (callCount === 2) {
            options?.onError?.(new ApiError("Server error", 500));
          } else {
            options?.onError?.(
              new ApiError("dirty", 409, "bench-dirty", { reasons: dirtyReasons }),
            );
          }
        },
      );
      vi.mocked(useTeardownBench).mockReturnValue({
        mutate: teardownMutate,
        isPending: false,
      } as never);
      mockUseTeardownTracker.mockReturnValue({
        register: registerTeardown,
        teardowns: new Map(),
      } as never);

      renderBench();
      await userEvent.click(screen.getByRole("button", { name: /clear/i }));
      const firstDialog = screen.getByRole("dialog");
      await userEvent.click(within(firstDialog).getByRole("button", { name: /^clear$/i }));
      // First force attempt → 500
      await userEvent.click(screen.getByRole("button", { name: "Clear anyway" }));
      expect(screen.getByText("Clear failed. Please try again.")).toBeInTheDocument();
      // Second force attempt → fresh dirty 409: stale error must disappear
      await userEvent.click(screen.getByRole("button", { name: "Clear anyway" }));
      expect(screen.queryByText("Clear failed. Please try again.")).not.toBeInTheDocument();
      expect(
        screen.getByRole("dialog", { name: /uncommitted work detected/i }),
      ).toBeInTheDocument();
      expect(registerTeardown).not.toHaveBeenCalled();
    });

    it("keeps dirty dialog open and shows error when force teardown fails with non-dirty error", async () => {
      const registerTeardown = vi.fn();
      let callCount = 0;
      const teardownMutate = vi.fn(
        (
          _vars: unknown,
          options?: { onSuccess?: () => void; onError?: (err: unknown) => void },
        ) => {
          callCount++;
          if (callCount === 1) {
            options?.onError?.(
              new ApiError("dirty", 409, "bench-dirty", { reasons: dirtyReasons }),
            );
          } else {
            options?.onError?.(new ApiError("Internal server error", 500));
          }
        },
      );
      vi.mocked(useTeardownBench).mockReturnValue({
        mutate: teardownMutate,
        isPending: false,
      } as never);
      mockUseTeardownTracker.mockReturnValue({
        register: registerTeardown,
        teardowns: new Map(),
      } as never);

      renderBench();
      await userEvent.click(screen.getByRole("button", { name: /clear/i }));
      const firstDialog = screen.getByRole("dialog");
      await userEvent.click(within(firstDialog).getByRole("button", { name: /^clear$/i }));
      // Dirty dialog is open: confirm it
      await userEvent.click(screen.getByRole("button", { name: "Clear anyway" }));

      // Dialog must stay open and show an error: bench stays intact
      expect(
        screen.getByRole("dialog", { name: /uncommitted work detected/i }),
      ).toBeInTheDocument();
      expect(screen.getByText("Clear failed. Please try again.")).toBeInTheDocument();
      expect(registerTeardown).not.toHaveBeenCalled();
    });
  });

  // BenchDetail stays mounted when only the route params change, so a Clear
  // started on one bench must keep targeting that bench after the user moves
  // to another one.
  describe("switching bench during a clear", () => {
    const dirtyReasons: DirtyReason[] = [
      { kind: "dirty-worktree", location: "workspace", detail: "3 modified" },
    ];
    const branchOf = (id: number) => (id === 1 ? "feature/my-branch" : `feature/bench-${id}`);

    let navigateTo: (path: string) => void = () => {};
    function Harness() {
      const navigate = useNavigate();
      navigateTo = (path) => void navigate(path);
      return (
        <Routes>
          <Route path="/projects/:projectId/benches/:benchId" element={<BenchDetail />} />
          <Route path="/projects/:projectId" element={<div>Project page</div>} />
        </Routes>
      );
    }

    function renderSwitchable(overrides: (id: number) => Record<string, unknown> = () => ({})) {
      mockUseBenchDetail.mockImplementation(
        (_projectId, benchId) =>
          ({
            data: {
              ...baseBench,
              id: benchId as number,
              branch: branchOf(benchId as number),
              ...overrides(benchId as number),
            },
            isLoading: false,
            isError: false,
          }) as never,
      );
      return render(
        <MemoryRouter initialEntries={["/projects/proj-1/benches/1"]}>
          <Harness />
        </MemoryRouter>,
      );
    }

    // A navigation that does not come from a click on the page, such as a
    // notification deep link, so an open modal is not dismissed first.
    const switchTo = (id: number) => act(() => navigateTo(`/projects/proj-1/benches/${id}`));

    type MutateOptions = { onSuccess?: () => void; onError?: (err: unknown) => void };

    it("force-clears the bench the Clear was started on, not the bench now on screen", async () => {
      const registerTeardown = vi.fn();
      const pending: MutateOptions[] = [];
      const teardownMutate = vi.fn((_vars: unknown, options: MutateOptions) => {
        pending.push(options);
      });
      vi.mocked(useTeardownBench).mockReturnValue({
        mutate: teardownMutate,
        isPending: false,
      } as never);
      mockUseTeardownTracker.mockReturnValue({
        register: registerTeardown,
        teardowns: new Map(),
      } as never);

      renderSwitchable();
      await userEvent.click(screen.getByRole("button", { name: /clear/i }));
      await userEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", { name: /^clear$/i }),
      );
      expect(teardownMutate).toHaveBeenLastCalledWith(
        expect.objectContaining({ projectId: "proj-1", benchId: 1, removeWorkspace: true }),
        expect.anything(),
      );

      // The user moves to bench 2 while the server checks bench 1 for work.
      switchTo(2);
      act(() =>
        pending[0].onError?.(new ApiError("dirty", 409, "bench-dirty", { reasons: dirtyReasons })),
      );

      expect(
        screen.getByRole("dialog", { name: /clear bench 1: uncommitted work detected/i }),
      ).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Clear anyway" }));

      expect(teardownMutate).toHaveBeenCalledTimes(2);
      expect(teardownMutate).toHaveBeenLastCalledWith(
        { projectId: "proj-1", benchId: 1, removeWorkspace: true, force: true },
        expect.anything(),
      );
      act(() => pending[1].onSuccess?.());
      expect(registerTeardown).toHaveBeenCalledWith("proj-1", 1, "feature/my-branch");
      expect(registerTeardown).not.toHaveBeenCalledWith(expect.anything(), 2, expect.anything());
    });

    it("names the project in the prompt when the user has moved to another project's bench", async () => {
      const pending: MutateOptions[] = [];
      const teardownMutate = vi.fn((_vars: unknown, options: MutateOptions) => {
        pending.push(options);
      });
      vi.mocked(useTeardownBench).mockReturnValue({
        mutate: teardownMutate,
        isPending: false,
      } as never);
      // A different display name, so the prompt must name the target's project.
      mockUseProjects.mockReturnValue({
        data: [
          baseProject,
          {
            ...baseProject,
            id: "proj-2",
            config: {
              ...baseProject.config,
              project: { name: "other-app", displayName: "Other App" },
            },
          },
        ],
      } as never);

      renderSwitchable();
      await userEvent.click(screen.getByRole("button", { name: /clear/i }));
      await userEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", { name: /^clear$/i }),
      );
      // Bench 1 of another project: the same number, a different bench.
      act(() => navigateTo("/projects/proj-2/benches/1"));
      act(() =>
        pending[0].onError?.(new ApiError("dirty", 409, "bench-dirty", { reasons: dirtyReasons })),
      );

      expect(
        screen.getByRole("dialog", {
          name: "Clear Bench 1 (My App): uncommitted work detected",
        }),
      ).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Clear anyway" }));
      expect(teardownMutate).toHaveBeenLastCalledWith(
        expect.objectContaining({ projectId: "proj-1", benchId: 1, force: true }),
        expect.anything(),
      );
    });

    it("keeps the Remove git worktree choice made for the bench being cleared", async () => {
      const pending: MutateOptions[] = [];
      const teardownMutate = vi.fn((_vars: unknown, options: MutateOptions) => {
        pending.push(options);
      });
      vi.mocked(useTeardownBench).mockReturnValue({
        mutate: teardownMutate,
        isPending: false,
      } as never);

      renderSwitchable();
      await userEvent.click(screen.getByRole("button", { name: /clear/i }));
      await userEvent.click(screen.getByRole("checkbox", { name: /remove git worktree/i }));
      await userEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", { name: /^clear$/i }),
      );
      // Moving to bench 2 resets the live choice to its default.
      switchTo(2);
      act(() =>
        pending[0].onError?.(new ApiError("dirty", 409, "bench-dirty", { reasons: dirtyReasons })),
      );
      await userEvent.click(screen.getByRole("button", { name: "Clear anyway" }));

      expect(teardownMutate).toHaveBeenLastCalledWith(
        { projectId: "proj-1", benchId: 1, removeWorkspace: false, force: true },
        expect.anything(),
      );
    });

    it("opens the prompt when the user has moved to a bench that is not found", async () => {
      const pending: MutateOptions[] = [];
      const teardownMutate = vi.fn((_vars: unknown, options: MutateOptions) => {
        pending.push(options);
      });
      vi.mocked(useTeardownBench).mockReturnValue({
        mutate: teardownMutate,
        isPending: false,
      } as never);
      mockUseBenchDetail.mockImplementation((_projectId, benchId) =>
        benchId === 1
          ? ({ data: baseBench, isLoading: false, isError: false } as never)
          : ({ data: undefined, isLoading: false, isError: true } as never),
      );
      render(
        <MemoryRouter initialEntries={["/projects/proj-1/benches/1"]}>
          <Harness />
        </MemoryRouter>,
      );
      await userEvent.click(screen.getByRole("button", { name: /clear/i }));
      await userEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", { name: /^clear$/i }),
      );

      switchTo(9);
      expect(screen.getByText("Bench not found.")).toBeInTheDocument();
      act(() =>
        pending[0].onError?.(new ApiError("dirty", 409, "bench-dirty", { reasons: dirtyReasons })),
      );

      expect(
        screen.getByRole("dialog", { name: /clear bench 1: uncommitted work detected/i }),
      ).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Clear anyway" }));
      expect(teardownMutate).toHaveBeenLastCalledWith(
        expect.objectContaining({ projectId: "proj-1", benchId: 1, force: true }),
        expect.anything(),
      );
    });

    it("opens the prompt when the user has moved to a bench that is still loading", async () => {
      const pending: MutateOptions[] = [];
      const teardownMutate = vi.fn((_vars: unknown, options: MutateOptions) => {
        pending.push(options);
      });
      vi.mocked(useTeardownBench).mockReturnValue({
        mutate: teardownMutate,
        isPending: false,
      } as never);
      mockUseBenchDetail.mockImplementation((_projectId, benchId) =>
        benchId === 1
          ? ({ data: baseBench, isLoading: false, isError: false } as never)
          : ({ data: undefined, isLoading: true, isError: false } as never),
      );
      render(
        <MemoryRouter initialEntries={["/projects/proj-1/benches/1"]}>
          <Harness />
        </MemoryRouter>,
      );
      await userEvent.click(screen.getByRole("button", { name: /clear/i }));
      await userEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", { name: /^clear$/i }),
      );

      switchTo(9);
      expect(screen.getByText("Loading bench...")).toBeInTheDocument();
      act(() =>
        pending[0].onError?.(new ApiError("dirty", 409, "bench-dirty", { reasons: dirtyReasons })),
      );

      expect(
        screen.getByRole("dialog", { name: /clear bench 1: uncommitted work detected/i }),
      ).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Clear anyway" }));
      expect(teardownMutate).toHaveBeenLastCalledWith(
        expect.objectContaining({ projectId: "proj-1", benchId: 1, force: true }),
        expect.anything(),
      );
    });

    it("resumes a component start on the bench it failed on, not the bench now on screen", async () => {
      const rejects: ((err: unknown) => void)[] = [];
      const startMutate = vi.fn(() => new Promise((_resolve, reject) => void rejects.push(reject)));
      vi.mocked(useStartComponent).mockReturnValue({
        mutate: vi.fn(),
        mutateAsync: startMutate,
        isPending: false,
      } as never);
      renderSwitchable(() => ({
        components: {
          server: { status: "stopped", startedAt: null, phases: [], setupComplete: true },
        },
      }));

      await userEvent.click(screen.getByRole("button", { name: /^Start$/ }));
      switchTo(2);
      await act(async () =>
        rejects[0](
          new ApiError("not installed", 400, "COMPONENT_NOT_BOUND", {
            resolution: {
              pluginId: "google-clasp",
              state: "single-source",
              source: { sourceId: "acme-1a2b", label: "ACME workplace", registered: true },
            },
          }),
        ),
      );
      await userEvent.click(screen.getByTestId("missing-plugin-dialog-installed"));

      expect(startMutate).toHaveBeenLastCalledWith({
        projectId: "proj-1",
        benchId: 1,
        component: "server",
      });
    });

    it("closes the Clear dialog when the bench changes underneath it", async () => {
      const teardownMutate = vi.fn();
      vi.mocked(useTeardownBench).mockReturnValue({
        mutate: teardownMutate,
        isPending: false,
      } as never);
      renderSwitchable();
      await userEvent.click(screen.getByRole("button", { name: /clear/i }));
      expect(screen.getByRole("dialog")).toHaveTextContent(/clear bench 1/i);

      switchTo(2);

      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(teardownMutate).not.toHaveBeenCalled();
    });

    it("closes the Cleanup & Retry confirmation when the bench changes underneath it", async () => {
      const cleanupMutate = vi.fn();
      vi.mocked(useCleanupAndRetryBench).mockReturnValue({
        mutate: cleanupMutate,
        isPending: false,
      } as never);
      renderSwitchable(() => ({
        variant: "specbench",
        status: "error",
        error: "provisioning failed",
      }));
      await userEvent.click(screen.getByRole("button", { name: /cleanup & retry/i }));
      expect(screen.getByRole("button", { name: "Delete record and retry" })).toBeInTheDocument();

      switchTo(2);

      expect(
        screen.queryByRole("button", { name: "Delete record and retry" }),
      ).not.toBeInTheDocument();
      expect(cleanupMutate).not.toHaveBeenCalled();
    });

    it("does not carry the Remove git worktree choice over to the next bench", async () => {
      renderSwitchable();
      await userEvent.click(screen.getByRole("button", { name: /clear/i }));
      await userEvent.click(screen.getByRole("checkbox", { name: /remove git worktree/i }));
      expect(screen.getByRole("checkbox", { name: /remove git worktree/i })).not.toBeChecked();
      await userEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }),
      );

      switchTo(2);
      await userEvent.click(screen.getByRole("button", { name: /clear/i }));

      expect(screen.getByRole("checkbox", { name: /remove git worktree/i })).toBeChecked();
    });

    it("does not navigate away from the next bench because the previous one was clearing", () => {
      let bench2Missing = false;
      mockUseBenchDetail.mockImplementation((_projectId, benchId) => {
        if (benchId === 1) {
          return {
            data: {
              ...baseBench,
              status: "clearing",
              teardownSteps: [{ id: "td-1", label: "Stopping components", status: "running" }],
            },
            isLoading: false,
            isError: false,
          } as never;
        }
        return bench2Missing
          ? ({ data: undefined, isLoading: false, isError: true } as never)
          : ({
              data: { ...baseBench, id: 2, branch: branchOf(2) },
              isLoading: false,
              isError: false,
            } as never);
      });
      const { rerender } = render(
        <MemoryRouter initialEntries={["/projects/proj-1/benches/1"]}>
          <Harness />
        </MemoryRouter>,
      );

      switchTo(2);
      bench2Missing = true;
      rerender(
        <MemoryRouter initialEntries={["/projects/proj-1/benches/1"]}>
          <Harness />
        </MemoryRouter>,
      );

      expect(screen.queryByText("Project page")).not.toBeInTheDocument();
    });

    it("forgets a teardown it saw once the user has moved to another bench", () => {
      let bench1Gone = false;
      mockUseBenchDetail.mockImplementation((_projectId, benchId) => {
        if (benchId !== 1) {
          return {
            data: { ...baseBench, id: benchId as number, branch: branchOf(benchId as number) },
            isLoading: false,
            isError: false,
          } as never;
        }
        return bench1Gone
          ? ({ data: undefined, isLoading: false, isError: true } as never)
          : ({
              data: {
                ...baseBench,
                status: "clearing",
                teardownSteps: [{ id: "td-1", label: "Stopping components", status: "running" }],
              },
              isLoading: false,
              isError: false,
            } as never);
      });
      render(
        <MemoryRouter initialEntries={["/projects/proj-1/benches/1"]}>
          <Harness />
        </MemoryRouter>,
      );

      switchTo(2);
      bench1Gone = true;
      switchTo(1);

      expect(screen.queryByText("Project page")).not.toBeInTheDocument();
      expect(screen.getByText("Bench not found.")).toBeInTheDocument();
    });

    it("still navigates away when the bench seen clearing disappears", () => {
      let bench1Gone = false;
      mockUseBenchDetail.mockImplementation(() =>
        bench1Gone
          ? ({ data: undefined, isLoading: false, isError: true } as never)
          : ({
              data: {
                ...baseBench,
                status: "clearing",
                teardownSteps: [{ id: "td-1", label: "Stopping components", status: "running" }],
              },
              isLoading: false,
              isError: false,
            } as never),
      );
      const { rerender } = render(
        <MemoryRouter initialEntries={["/projects/proj-1/benches/1"]}>
          <Harness />
        </MemoryRouter>,
      );

      bench1Gone = true;
      rerender(
        <MemoryRouter initialEntries={["/projects/proj-1/benches/1"]}>
          <Harness />
        </MemoryRouter>,
      );

      expect(screen.getByText("Project page")).toBeInTheDocument();
    });
  });

  // The start recovery prompts belong to the bench whose start failed. The
  // route keeps BenchDetail mounted while the bench changes, but the loading
  // and not-found pages render no Components tab, so the prompts must not live
  // there (#1657).
  describe("component start recovery across a bench switch (#1657)", () => {
    const stoppedComponents = {
      components: {
        server: { status: "stopped", startedAt: null, phases: [], setupComplete: true },
      },
    };
    const resolution = {
      pluginId: "google-clasp",
      state: "single-source",
      source: { sourceId: "acme-1a2b", label: "ACME workplace", registered: true },
    };
    const notInstalled =
      "Component plugin 'google-clasp' for component 'server' is not installed; it is available from ACME workplace (registered). Install it from that source to start 'server'.";
    const missingPluginError = () =>
      new ApiError(notInstalled, 400, "COMPONENT_NOT_BOUND", { resolution });
    const missingPlugin = refusal(400, {
      error: notInstalled,
      code: "COMPONENT_NOT_BOUND",
      resolution,
    });
    const consentError = () =>
      new ApiError("has not been consented", 400, "COMPONENT_NOT_BOUND", {
        code: "COMPONENT_NOT_BOUND",
        consent: { pluginId: "google-clasp" },
      });
    const claspRecord = {
      id: "google-clasp",
      manifest: {
        id: "google-clasp",
        name: "Google Clasp",
        version: "1.2.3",
        permissions: {
          network: { hosts: [] },
          credentials: { slots: [] },
          filesystem: { paths: [] },
          processes: true,
        },
      },
      source: "user",
      status: "enabled",
    };

    let navigateTo: (path: string) => void = () => {};
    function Harness() {
      const navigate = useNavigate();
      navigateTo = (path) => void navigate(path);
      return (
        <Routes>
          <Route path="/projects/:projectId/benches/:benchId" element={<BenchDetail />} />
          <Route path="/projects/:projectId" element={<div>Project page</div>} />
        </Routes>
      );
    }
    const switchTo = (id: number) => act(() => navigateTo(`/projects/proj-1/benches/${id}`));

    /** Bench 1 and 2 are loaded, bench 9 is in `otherState`. */
    function mockBenches(otherState: "loading" | "not-found") {
      mockUseBenchDetail.mockImplementation((_projectId, benchId) => {
        if (benchId === 9) {
          return (
            otherState === "loading"
              ? { data: undefined, isLoading: true, isError: false }
              : { data: undefined, isLoading: false, isError: true }
          ) as never;
        }
        return {
          data: { ...baseBench, id: benchId as number, ...stoppedComponents },
          isLoading: false,
          isError: false,
        } as never;
      });
    }

    function renderHarness() {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      return render(
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={["/projects/proj-1/benches/1"]}>
            <Harness />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    }

    /** A mocked start mutation whose requests the test settles one by one. */
    function deferredStartMutation() {
      const rejects: ((err: unknown) => void)[] = [];
      const mutateAsync = vi.fn(() => new Promise((_resolve, reject) => void rejects.push(reject)));
      vi.mocked(useStartComponent).mockReturnValue({
        mutate: vi.fn(),
        mutateAsync,
        isPending: false,
      } as never);
      return { mutateAsync, rejects };
    }

    /** The real useStartComponent, with the start request settled by the test. */
    async function realStartMutation() {
      const actual =
        await vi.importActual<typeof import("../hooks/useBenches")>("../hooks/useBenches");
      vi.mocked(useStartComponent).mockImplementation(actual.useStartComponent);
      const answers: ((answer: typeof missingPlugin) => void)[] = [];
      server.answer(START_COMPONENT, () => new Promise((resolve) => void answers.push(resolve)));
      return answers;
    }

    it("opens the missing-plugin prompt on a loading bench and resumes on the failed bench", async () => {
      const { mutateAsync, rejects } = deferredStartMutation();
      mockBenches("loading");
      renderHarness();

      await userEvent.click(screen.getByRole("button", { name: /^Start$/ }));
      switchTo(9);
      expect(screen.getByText("Loading bench...")).toBeInTheDocument();
      await act(async () => rejects[0](missingPluginError()));

      expect(screen.getByTestId("missing-plugin-dialog-component")).toHaveTextContent("server");
      expect(screen.getByTestId("missing-plugin-dialog-bench")).toHaveTextContent("Bench 1");
      await userEvent.click(screen.getByTestId("missing-plugin-dialog-installed"));
      expect(mutateAsync).toHaveBeenLastCalledWith({
        projectId: "proj-1",
        benchId: 1,
        component: "server",
      });
    });

    it("opens the consent prompt on a loading bench and resumes on the failed bench", async () => {
      const { mutateAsync, rejects } = deferredStartMutation();
      vi.mocked(usePlugins).mockReturnValue({
        data: { hostApiVersion: "1.0.0", plugins: [claspRecord] },
      } as never);
      mockBenches("loading");
      renderHarness();

      await userEvent.click(screen.getByRole("button", { name: /^Start$/ }));
      switchTo(9);
      await act(async () => rejects[0](consentError()));

      expect(screen.getByTestId("consent-review-dialog-id")).toHaveTextContent("google-clasp");
      expect(screen.getByTestId("consent-review-dialog-target")).toHaveTextContent(
        "server on Bench 1",
      );
      await userEvent.click(screen.getByTestId("consent-review-dialog-grant"));
      expect(mutateAsync).toHaveBeenLastCalledWith({
        projectId: "proj-1",
        benchId: 1,
        component: "server",
      });
    });

    it("opens the missing-plugin prompt on a bench that is not found", async () => {
      const { mutateAsync, rejects } = deferredStartMutation();
      mockBenches("not-found");
      renderHarness();

      await userEvent.click(screen.getByRole("button", { name: /^Start$/ }));
      switchTo(9);
      expect(screen.getByText("Bench not found.")).toBeInTheDocument();
      await act(async () => rejects[0](missingPluginError()));

      expect(screen.getByTestId("missing-plugin-dialog-bench")).toHaveTextContent("Bench 1");
      await userEvent.click(screen.getByTestId("missing-plugin-dialog-installed"));
      expect(mutateAsync).toHaveBeenLastCalledWith({
        projectId: "proj-1",
        benchId: 1,
        component: "server",
      });
    });

    it("names the project when the start failed on another project's bench", async () => {
      const { rejects } = deferredStartMutation();
      // A different display name, so the label must name the target's project.
      mockUseProjects.mockReturnValue({
        data: [
          baseProject,
          {
            ...baseProject,
            id: "proj-2",
            config: {
              ...baseProject.config,
              project: { name: "other-app", displayName: "Other App" },
            },
          },
        ],
      } as never);
      mockBenches("loading");
      renderHarness();

      await userEvent.click(screen.getByRole("button", { name: /^Start$/ }));
      // Bench 1 of another project: the same number, a different bench.
      act(() => navigateTo("/projects/proj-2/benches/1"));
      await act(async () => rejects[0](missingPluginError()));

      expect(screen.getByTestId("missing-plugin-dialog-bench")).toHaveTextContent(
        "Bench 1 (My App)",
      );
    });

    // The mocked mutations above cannot show the cause: React Query does not run
    // a mutate call's own callbacks once the component that made it unmounts.
    it("opens the prompt with the real start mutation after a move to a loading bench", async () => {
      const answers = await realStartMutation();
      mockBenches("loading");
      renderHarness();

      await userEvent.click(screen.getByRole("button", { name: /^Start$/ }));
      expect(server.requests(START_COMPONENT)).toEqual([
        { path: "/projects/proj-1/benches/1/components/server/start" },
      ]);
      switchTo(9);
      await act(async () => answers[0](missingPlugin));

      expect(await screen.findByTestId("missing-plugin-dialog")).toBeInTheDocument();
      expect(screen.getByTestId("missing-plugin-dialog-bench")).toHaveTextContent("Bench 1");
      await userEvent.click(screen.getByTestId("missing-plugin-dialog-installed"));
      const path = "/projects/proj-1/benches/1/components/server/start";
      expect(server.requests(START_COMPONENT)).toEqual([{ path }, { path }]);
    });

    // React Query runs a mutate call's own callbacks only for the latest call,
    // so a second start must not swallow the first start's failure.
    it("keeps the first start's prompt when another start follows before it fails", async () => {
      const answers = await realStartMutation();
      mockBenches("loading");
      renderHarness();

      await userEvent.click(screen.getByRole("button", { name: /^Start$/ }));
      switchTo(2);
      await userEvent.click(screen.getByRole("button", { name: /^Start$/ }));
      expect(server.requests(START_COMPONENT).at(-1)).toEqual({
        path: "/projects/proj-1/benches/2/components/server/start",
      });
      await act(async () => answers[0](missingPlugin));

      expect(await screen.findByTestId("missing-plugin-dialog")).toBeInTheDocument();
      expect(screen.getByTestId("missing-plugin-dialog-bench")).toHaveTextContent("Bench 1");
      await userEvent.click(screen.getByTestId("missing-plugin-dialog-installed"));
      expect(server.requests(START_COMPONENT).at(-1)).toEqual({
        path: "/projects/proj-1/benches/1/components/server/start",
      });
    });
  });

  describe("previous integration handling", () => {
    const benchWithIssue = {
      ...baseBench,
      assignedIssue: {
        number: 7,
        integrationId: "github-com",
        externalId: "7",
        title: "Old issue",
      },
    };

    it("renders the badge when integration mismatch", async () => {
      vi.mocked(useProjectIntegration).mockReturnValue({
        data: {
          effective: { plugin: "jira-self-hosted" },
          committed: null,
          override: { plugin: "jira-self-hosted" },
          plugin: {
            id: "jira-self-hosted",
            installed: true,
            status: "enabled",
            manifest: { name: "Jira" },
          },
          captionKey: "override-only",
        },
      } as never);

      renderBench(benchWithIssue as never);

      expect(screen.getByTestId("previous-integration-badge")).toBeInTheDocument();
    });

    it("does not render the badge when integrations match", async () => {
      vi.mocked(useProjectIntegration).mockReturnValue({
        data: {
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
      } as never);

      renderBench(benchWithIssue as never);

      expect(screen.queryByTestId("previous-integration-badge")).not.toBeInTheDocument();
    });
  });

  describe("header collapse (#809)", () => {
    const benchWithMeta = {
      ...baseBench,
      baseBranch: "main",
      baseCommit: "abc1234",
    };

    it("collapses the header, hiding only the metadata while keeping the tabs and actions", async () => {
      renderBench(benchWithMeta as never);
      // Expanded by default: metadata + tabs visible.
      expect(screen.getByText("feature/my-branch")).toBeInTheDocument();
      expect(screen.getByText(/branched from/i)).toBeInTheDocument();
      expect(screen.getByText("My App")).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /components/i })).toBeInTheDocument();

      await userEvent.click(screen.getByRole("button", { name: /collapse bench header/i }));

      // Title row + actions + tabs remain; only the metadata above the tabs is gone.
      expect(screen.getByText("Bench 1")).toBeInTheDocument();
      expect(screen.getByText("active")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /stop all/i })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /clear/i })).toBeInTheDocument();
      expect(screen.queryByText("feature/my-branch")).not.toBeInTheDocument();
      expect(screen.queryByText(/branched from/i)).not.toBeInTheDocument();
      expect(screen.queryByText("My App")).not.toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /components/i })).toBeInTheDocument();
    });

    it("hides the error banner when collapsed", async () => {
      renderBench({ ...benchWithMeta, status: "error", error: "provisioning failed" } as never);
      expect(screen.getByText("provisioning failed")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: /collapse bench header/i }));
      expect(screen.queryByText("provisioning failed")).not.toBeInTheDocument();
    });

    it("keeps the terminal mounted (not torn down) when collapsed (#809)", async () => {
      renderBench(benchWithMeta as never);
      // The Terminal panel uses shouldForceMount, so it is mounted while expanded.
      expect(screen.getByTestId("terminal-tabs")).toBeInTheDocument();

      await userEvent.click(screen.getByRole("button", { name: /collapse bench header/i }));

      // Collapsing keeps the tab row visible and the Tabs mounted: the live terminal
      // session has to survive a collapse/expand cycle.
      expect(screen.getByRole("tab", { name: /components/i })).toBeInTheDocument();
      expect(screen.getByTestId("terminal-tabs")).toBeInTheDocument();
    });

    it("expands again, restoring the metadata", async () => {
      renderBench(benchWithMeta as never);
      await userEvent.click(screen.getByRole("button", { name: /collapse bench header/i }));
      expect(screen.queryByText("feature/my-branch")).not.toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /components/i })).toBeInTheDocument();

      await userEvent.click(screen.getByRole("button", { name: /expand bench header/i }));
      expect(screen.getByText("feature/my-branch")).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /components/i })).toBeInTheDocument();
    });

    it("reflects collapsed state via aria-expanded", async () => {
      renderBench(benchWithMeta as never);
      const toggle = screen.getByRole("button", { name: /collapse bench header/i });
      expect(toggle).toHaveAttribute("aria-expanded", "true");
      await userEvent.click(toggle);
      expect(screen.getByRole("button", { name: /expand bench header/i })).toHaveAttribute(
        "aria-expanded",
        "false",
      );
    });

    it("persists the collapsed state across unmount and remount", async () => {
      const { unmount } = renderBench(benchWithMeta as never);
      await userEvent.click(screen.getByRole("button", { name: /collapse bench header/i }));
      expect(screen.queryByText("feature/my-branch")).not.toBeInTheDocument();

      unmount();
      renderBench(benchWithMeta as never);

      // Still collapsed: the toggle offers to expand and the metadata stays hidden.
      expect(screen.getByRole("button", { name: /expand bench header/i })).toBeInTheDocument();
      expect(screen.queryByText("feature/my-branch")).not.toBeInTheDocument();
    });

    it("keeps header collapse independent per bench", async () => {
      localStorage.setItem(
        "roubo-bench-view-state",
        JSON.stringify({ "proj-1:1": { headerCollapsed: true } }),
      );
      // Bench 1 persisted collapsed.
      const { unmount } = renderBench(benchWithMeta as never);
      expect(screen.getByRole("button", { name: /expand bench header/i })).toBeInTheDocument();
      unmount();

      // Bench 2 (no persisted entry) renders expanded.
      mockUseBenchDetail.mockReturnValue({
        data: { ...benchWithMeta, id: 2 },
        isLoading: false,
        isError: false,
      } as never);
      render(
        <MemoryRouter initialEntries={["/projects/proj-1/benches/2"]}>
          <Routes>
            <Route path="/projects/:projectId/benches/:benchId" element={<BenchDetail />} />
          </Routes>
        </MemoryRouter>,
      );
      expect(screen.getByRole("button", { name: /collapse bench header/i })).toBeInTheDocument();
    });
  });

  // #978 (CPHMTP-FR-008 / CPHMTP-US-002): a component start blocked by an
  // uninstalled bound plugin becomes actionable, but ONLY when the server resolved
  // somewhere to install it from.
  describe("missing-plugin start recovery (#978)", () => {
    const stoppedBench = {
      ...baseBench,
      components: {
        server: { status: "stopped", startedAt: null, phases: [], setupComplete: true },
      },
    };

    const singleSource = {
      pluginId: "google-clasp",
      state: "single-source",
      source: { sourceId: "acme-1a2b", label: "ACME workplace", registered: true },
    };

    /** Fail the next component start with `body` as the error response. */
    function failStartWith(body: Record<string, unknown> | null) {
      const mutateAsync = vi.fn(() =>
        Promise.reject(
          body === null
            ? new Error("network down")
            : new ApiError("not installed", 400, "COMPONENT_NOT_BOUND", body),
        ),
      );
      vi.mocked(useStartComponent).mockReturnValue({
        mutate: vi.fn(),
        mutateAsync,
        isPending: false,
      } as never);
      return mutateAsync;
    }

    it("opens the dialog with the resolved source when start hits a missing plugin", async () => {
      const user = userEvent.setup();
      failStartWith({ code: "COMPONENT_NOT_BOUND", resolution: singleSource });
      renderBench(stoppedBench as never);

      await user.click(screen.getByRole("button", { name: /^Start$/ }));

      expect(screen.getByTestId("missing-plugin-dialog")).toBeInTheDocument();
      expect(screen.getByTestId("missing-plugin-dialog-id")).toHaveTextContent("google-clasp");
      expect(screen.getByTestId("missing-plugin-dialog-component")).toHaveTextContent("server");
      expect(screen.getByTestId("missing-plugin-dialog-state")).toHaveTextContent("single-source");
      expect(screen.getByTestId("missing-plugin-dialog-bench")).toHaveTextContent("Bench 1");
    });

    // CPHMTP-TC-077 S003-O02 (AC1): the install resumes the start it blocked, by
    // retrying the SAME component.
    it("retries the blocked component start once the plugin is installed", async () => {
      const user = userEvent.setup();
      const mutate = failStartWith({ code: "COMPONENT_NOT_BOUND", resolution: singleSource });
      renderBench(stoppedBench as never);

      await user.click(screen.getByRole("button", { name: /^Start$/ }));
      expect(mutate).toHaveBeenCalledTimes(1);

      await user.click(screen.getByTestId("missing-plugin-dialog-installed"));
      expect(mutate).toHaveBeenCalledTimes(2);
      expect(mutate).toHaveBeenLastCalledWith({
        projectId: "proj-1",
        benchId: 1,
        component: "server",
      });
    });

    // CPHMTP-TC-082 S002-O01 (AC3): an id no source serves offers nothing. The
    // plain error stands and no install affordance appears.
    it("does not open the dialog for an unresolvable id", async () => {
      const user = userEvent.setup();
      const mutateAsync = failStartWith({
        code: "COMPONENT_NOT_BOUND",
        resolution: { pluginId: "nowhere", state: "unresolvable" },
      });
      renderBench(stoppedBench as never);

      await user.click(screen.getByRole("button", { name: /^Start$/ }));
      expect(mutateAsync).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId("missing-plugin-dialog")).not.toBeInTheDocument();
    });

    it("does not open the dialog for an unrelated start failure", async () => {
      const user = userEvent.setup();
      const mutateAsync = failStartWith(null);
      renderBench(stoppedBench as never);

      await user.click(screen.getByRole("button", { name: /^Start$/ }));
      expect(mutateAsync).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId("missing-plugin-dialog")).not.toBeInTheDocument();
    });
  });

  // #991 (AC3): defensive fallback for when the resumed start still hits the
  // consent gate. The bench page must surface an actionable consent prompt rather
  // than stopping silently with the dialog closed, and granting must resume the
  // start it blocked.
  describe("consent-gate start recovery (#991)", () => {
    const stoppedBench = {
      ...baseBench,
      components: {
        server: { status: "stopped", startedAt: null, phases: [], setupComplete: true },
      },
    };

    const claspRecord = {
      id: "google-clasp",
      manifest: {
        id: "google-clasp",
        name: "Google Clasp",
        version: "1.2.3",
        permissions: {
          network: { hosts: ["script.google.com"] },
          credentials: { slots: [] },
          filesystem: { paths: [] },
          processes: true,
        },
      },
      source: "user",
      status: "enabled",
    };

    /** Fail the next component start with a consent-gate 400 for `pluginId`. */
    function failStartWithConsent(pluginId: string) {
      const mutateAsync = vi.fn(() =>
        Promise.reject(
          new ApiError("has not been consented", 400, "COMPONENT_NOT_BOUND", {
            code: "COMPONENT_NOT_BOUND",
            consent: { pluginId },
          }),
        ),
      );
      vi.mocked(useStartComponent).mockReturnValue({
        mutate: vi.fn(),
        mutateAsync,
        isPending: false,
      } as never);
      return mutateAsync;
    }

    it("opens the consent prompt when start hits the consent gate", async () => {
      const user = userEvent.setup();
      failStartWithConsent("google-clasp");
      vi.mocked(usePlugins).mockReturnValue({
        data: { hostApiVersion: "1.0.0", plugins: [claspRecord] },
      } as never);
      renderBench(stoppedBench as never);

      await user.click(screen.getByRole("button", { name: /^Start$/ }));

      expect(screen.getByTestId("consent-review-dialog")).toBeInTheDocument();
      expect(screen.getByTestId("consent-review-dialog-id")).toHaveTextContent("google-clasp");
      expect(screen.getByTestId("consent-review-dialog-name")).toHaveTextContent("Google Clasp");
      expect(screen.getByTestId("consent-review-dialog-target")).toHaveTextContent(
        "server on Bench 1",
      );
    });

    // Granting consent resumes the start it blocked, by retrying the SAME component.
    it("retries the blocked component start once consent is granted", async () => {
      const user = userEvent.setup();
      const mutate = failStartWithConsent("google-clasp");
      vi.mocked(usePlugins).mockReturnValue({
        data: { hostApiVersion: "1.0.0", plugins: [claspRecord] },
      } as never);
      renderBench(stoppedBench as never);

      await user.click(screen.getByRole("button", { name: /^Start$/ }));
      expect(mutate).toHaveBeenCalledTimes(1);

      await user.click(screen.getByTestId("consent-review-dialog-grant"));
      expect(mutate).toHaveBeenCalledTimes(2);
      expect(mutate).toHaveBeenLastCalledWith({
        projectId: "proj-1",
        benchId: 1,
        component: "server",
      });
    });

    it("does not open the consent prompt for an unrelated start failure", async () => {
      const user = userEvent.setup();
      const mutateAsync = vi.fn(() => Promise.reject(new Error("network down")));
      vi.mocked(useStartComponent).mockReturnValue({
        mutate: vi.fn(),
        mutateAsync,
        isPending: false,
      } as never);
      renderBench(stoppedBench as never);

      await user.click(screen.getByRole("button", { name: /^Start$/ }));
      expect(mutateAsync).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId("consent-review-dialog")).not.toBeInTheDocument();
    });
  });
});
