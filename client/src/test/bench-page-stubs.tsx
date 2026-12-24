// The parts of the Benches page and the bench page that a delivery journey does not
// cross, as stubs. Import this module before the pages: a mock holds for each module
// that loads after it.
import { vi } from "vitest";

vi.mock("../hooks/useProjects", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../hooks/useProjects")>();
  return { ...actual, useProjects: vi.fn() };
});
vi.mock("../hooks/useProjectIntegration", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../hooks/useProjectIntegration")>();
  return {
    ...actual,
    useProjectIntegration: vi.fn(() => ({ data: undefined, isLoading: false, isError: false })),
  };
});
vi.mock("../hooks/useSettings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../hooks/useSettings")>();
  return {
    ...actual,
    useSettings: vi.fn(() => ({ settings: undefined, isLoading: false, updateSettings: vi.fn() })),
  };
});
vi.mock("../hooks/useGlobalCap", () => ({
  useGlobalCap: vi.fn(() => ({
    current: 0,
    max: null,
    isCapped: false,
    isAtCap: false,
    isOverCap: false,
  })),
}));
vi.mock("../hooks/useToast", () => ({
  useToast: () => ({ addToast: vi.fn(), removeToast: vi.fn() }),
}));
vi.mock("../hooks/useRegisterProjectModal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../hooks/useRegisterProjectModal")>();
  return { ...actual, useRegisterProjectModal: () => ({ open: vi.fn() }) };
});
vi.mock("../hooks/useClearingTracker", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../hooks/useClearingTracker")>();
  return {
    ...actual,
    useTeardownTracker: () => ({ register: vi.fn(), teardowns: new Map() }),
  };
});
vi.mock("../hooks/useContainers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../hooks/useContainers")>();
  return { ...actual, useUnassignContainer: () => ({ mutate: vi.fn(), isPending: false }) };
});
vi.mock("../hooks/usePlugins", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../hooks/usePlugins")>();
  return {
    ...actual,
    usePlugins: () => ({ data: { hostApiVersion: "1.0.0", plugins: [] } }),
  };
});
vi.mock("../hooks/useBenchIssue", () => ({
  useBenchIssue: vi.fn(() => ({ data: undefined })),
}));
vi.mock("../hooks/useElapsed", () => ({ useElapsed: () => null }));
vi.mock("../components/IssueQueuePanel", () => ({
  default: () => <div data-testid="issue-queue-panel" />,
}));
vi.mock("../components/CreateBenchModal", () => ({ default: () => null }));
vi.mock("../components/IssuePickerModal", () => ({ default: () => null }));
vi.mock("../components/BranchConflictDialog", () => ({ default: () => null }));
vi.mock("../components/MissingPluginDialog", () => ({ default: () => null }));
vi.mock("../components/EnablePluginPromptModal", () => ({ default: () => null }));
vi.mock("../components/settings/plugins/ConsentReviewDialog", () => ({ default: () => null }));
vi.mock("../components/ComponentStatusDot", () => ({
  default: () => <span data-testid="status-dot" />,
}));
vi.mock("../components/ToolButtons", () => ({
  default: () => <span data-testid="tool-buttons" />,
}));
vi.mock("../components/LogStream", () => ({ default: () => <div data-testid="log-stream" /> }));
vi.mock("../components/TerminalTabs", () => ({
  default: () => <div data-testid="terminal-tabs" />,
}));
vi.mock("../components/Terminal", () => ({ default: () => <div data-testid="live-terminal" /> }));
vi.mock("../components/AssignContainerModal", () => ({ default: () => null }));
vi.mock("../components/IssueTransitionDropdown", () => ({ default: () => null }));
vi.mock("../components/IssueAssignControl", () => ({ default: () => null }));
vi.mock("../components/testbench/TestBenchPanel", () => ({ default: () => null }));
