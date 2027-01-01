import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, act, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "vitest-axe";
import { expectNoAxeFindings } from "../test/axe";
import { MemoryRouter } from "react-router";
import { refusal, server } from "../test/fake-server";
import { makeQueryClient, renderWithProviders } from "../test/renderWithProviders";
import TerminalTabs, { type PileView } from "./TerminalTabs";
import WindowCapNotice from "./WindowCapNotice";

vi.mock("../hooks/useTerminal");
vi.mock("../hooks/useJigs");
vi.mock("../hooks/useSettings");
vi.mock("../hooks/useBenches");
vi.mock("../hooks/useToast");
vi.mock("../hooks/useAgentTools");
vi.mock("../hooks/useProjectAgents");
vi.mock("../hooks/useProjectDefaultJig");
// Stands in for the real pane: the `waitingNotificationId` prop that drives the pane
// strip (#1119), the text area that takes the keys, the key that leaves it, and the retry
// of a failed session. The text area keeps the Tab key, as the real one does.
vi.mock("./Terminal", () => ({
  default: ({
    sessionId,
    waitingNotificationId,
    onRetry,
    onLeave,
  }: {
    sessionId: string;
    waitingNotificationId?: string;
    onRetry: () => void;
    onLeave: () => void;
  }) => (
    <>
      <textarea
        aria-label={`Input of ${sessionId}`}
        onKeyDown={(event) => {
          if (isLeaveTerminalKey(event)) onLeave();
          else if (event.key === "Tab") event.preventDefault();
        }}
      />
      <button onClick={onRetry}>{`Retry ${sessionId}`}</button>
      {waitingNotificationId !== undefined && (
        <div data-testid="pane-waiting" data-notification-id={waitingNotificationId} />
      )}
    </>
  ),
}));

import type {
  BenchNotification,
  AgentLaunchFailure,
  JigMeta,
  ProjectAgentState,
  ResolvedAgentPreset,
} from "@roubo/shared";
import { ApiError } from "../lib/api";
import { isLeaveTerminalKey } from "../lib/leave-terminal-key";
import { useTerminalSessions, useCreateTerminal, useDestroyTerminal } from "../hooks/useTerminal";
import { useJigs, useInjectJig } from "../hooks/useJigs";
import { useSettings } from "../hooks/useSettings";
import { useDismissNotification, useMarkWaitSeen } from "../hooks/useBenches";
import { useToast } from "../hooks/useToast";
import { useAgentPresets } from "../hooks/useAgentTools";
import { useProjectAgents } from "../hooks/useProjectAgents";
import { useProjectDefaultJig } from "../hooks/useProjectDefaultJig";

const mockInjectMutate = vi.fn();
const mockCreateMutate = vi.fn();

const JIGS: JigMeta[] = [
  {
    id: "feature-dev",
    name: "Feature Dev",
    description: "",
    icon: "file-text",
    source: "app" as const,
  },
];

const DEFAULT_PRESET: ResolvedAgentPreset = {
  id: "__builtin_agent__",
  name: "Agent",
  icon: "bot",
  source: "builtin",
  agent: "default",
  bindsDefaultAgent: true,
  agentPluginId: "claude-code",
  resolvedAgentName: "Claude Code",
  params: {},
};

/** A preset that both overrides a param and pins "no jig" (AGENT_TOOL_JIG_NONE). */
const PLAN_PRESET: ResolvedAgentPreset = {
  ...DEFAULT_PRESET,
  id: "__builtin_agent_plan__",
  name: "Agent (Plan)",
  params: { mode: "plan" },
  jig: "__none__",
};

const CLAUDE_AGENT: ProjectAgentState = {
  id: "claude-code",
  name: "Claude Code",
  appDefaults: {},
  overrides: {},
  effective: { model: "opus" },
  unavailable: null,
  misconfigured: null,
};

/** An agent installed and resolvable, but whose effective config does not validate. */
const UNCONFIGURED_CLAUDE: ProjectAgentState = {
  ...CLAUDE_AGENT,
  effective: {},
  misconfigured: { message: "apiKey: must have required property 'apiKey'" },
};

const CODEX_AGENT: ProjectAgentState = {
  id: "codex-cli",
  name: "Codex CLI",
  appDefaults: {},
  overrides: {},
  effective: { reasoningEffort: "medium" },
  unavailable: null,
  misconfigured: null,
};

function setupAgentMocks(
  presets: ResolvedAgentPreset[] = [DEFAULT_PRESET, PLAN_PRESET],
  agents: ProjectAgentState[] = [CLAUDE_AGENT],
  defaultJigId: string | undefined = "feature-dev",
) {
  vi.mocked(useAgentPresets).mockReturnValue({ data: { presets } } as unknown as ReturnType<
    typeof useAgentPresets
  >);
  vi.mocked(useProjectAgents).mockReturnValue({
    data: { agents, orphanedOverrides: [] },
  } as unknown as ReturnType<typeof useProjectAgents>);
  vi.mocked(useProjectDefaultJig).mockReturnValue({
    data: defaultJigId === undefined ? undefined : { jigId: defaultJigId, source: "app" },
  } as unknown as ReturnType<typeof useProjectDefaultJig>);
}

// Every describe below renders TerminalTabs, and the split-button reads both
// agent queries on every render, so they are seeded once for the whole file.
beforeEach(() => {
  setupAgentMocks();
});

function setupMocks({
  autoInject,
  isLoading = false,
}: {
  autoInject: boolean;
  isLoading?: boolean;
}) {
  vi.mocked(useTerminalSessions).mockReturnValue({
    data: [],
  } as unknown as ReturnType<typeof useTerminalSessions>);
  vi.mocked(useDestroyTerminal).mockReturnValue({
    mutate: vi.fn(),
  } as unknown as ReturnType<typeof useDestroyTerminal>);
  vi.mocked(useCreateTerminal).mockReturnValue({
    mutateAsync: (vars: unknown) =>
      new Promise((resolve, reject) =>
        mockCreateMutate(vars, { onSuccess: resolve, onError: reject }),
      ),
  } as unknown as ReturnType<typeof useCreateTerminal>);
  vi.mocked(useJigs).mockReturnValue({
    data: JIGS,
  } as unknown as ReturnType<typeof useJigs>);
  vi.mocked(useInjectJig).mockReturnValue({
    mutate: mockInjectMutate,
  } as unknown as ReturnType<typeof useInjectJig>);
  vi.mocked(useSettings).mockReturnValue({
    settings: isLoading
      ? undefined
      : {
          theme: "dark",
          jigs: {
            autoInject,
            autoExecute: false,
            defaultJigId: "feature-dev",
          },
        },
    isLoading,
    updateSettings: vi.fn(),
  } as unknown as ReturnType<typeof useSettings>);
  vi.mocked(useMarkWaitSeen).mockReturnValue({
    mutate: vi.fn(),
  } as unknown as ReturnType<typeof useMarkWaitSeen>);
  vi.mocked(useDismissNotification).mockReturnValue({
    mutate: vi.fn(),
  } as unknown as ReturnType<typeof useDismissNotification>);
  vi.mocked(useToast).mockReturnValue({
    addToast: vi.fn(),
    removeToast: vi.fn(),
  });
}

describe("TerminalTabs: agent launch and jig resolution", () => {
  beforeEach(() => {
    localStorage.clear();
    mockInjectMutate.mockClear();
    mockCreateMutate.mockClear();
    mockCreateMutate.mockImplementation(
      (_vars, options: { onSuccess?: (r: { sessionId: string }) => void }) => {
        options?.onSuccess?.({ sessionId: "session-abc" });
      },
    );
  });

  const SESSION = [
    {
      id: "existing-session",
      benchKey: "project1:1",
      label: "Claude 1",
      createdAt: "2024-01-01",
      command: "claude",
      status: "live",
    },
  ];

  it("launches the default-agent preset with the auto-injected jig and a toast (AP-TC-017)", async () => {
    setupMocks({ autoInject: true });
    const addToast = vi.fn();
    vi.mocked(useToast).mockReturnValue({ addToast, removeToast: vi.fn() });

    renderWithProviders(
      <TerminalTabs
        projectId="project1"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={true}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Claude Code" }));

    expect(mockCreateMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        agentPluginId: "claude-code",
        jigId: "feature-dev",
      }),
      expect.anything(),
    );
    // The launch no longer rides the built-in `claude` command path.
    expect(mockCreateMutate.mock.calls[0][0]).not.toHaveProperty("command");
    expect(addToast).toHaveBeenCalledWith("Claude Code session started");
  });

  it("does not pass a jig when autoInject is false", async () => {
    setupMocks({ autoInject: false });
    renderWithProviders(
      <TerminalTabs
        projectId="project1"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={true}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Claude Code" }));

    expect(mockCreateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ agentPluginId: "claude-code", jigId: undefined }),
      expect.anything(),
    );
    expect(mockInjectMutate).not.toHaveBeenCalled();
  });

  it("passes the GLOBAL_DEFAULT_JIG_ID sentinel when no defaultJigId is configured", async () => {
    setupMocks({ autoInject: true });
    vi.mocked(useSettings).mockReturnValue({
      settings: { theme: "dark", jigs: { autoInject: true, autoExecute: false } },
      isLoading: false,
      updateSettings: vi.fn(),
    } as unknown as ReturnType<typeof useSettings>);

    renderWithProviders(
      <TerminalTabs
        projectId="project1"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={true}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Claude Code" }));

    expect(mockCreateMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        agentPluginId: "claude-code",
        jigId: "__global_default__",
      }),
      expect.anything(),
    );
  });

  it("does not pass a jig when the bench has no assigned issue", async () => {
    setupMocks({ autoInject: true });
    renderWithProviders(
      <TerminalTabs
        projectId="project1"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Claude Code" }));

    expect(mockCreateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ jigId: undefined }),
      expect.anything(),
    );
  });

  it("carries a preset's params as presetOverrides and lets its jig override auto-inject", async () => {
    setupMocks({ autoInject: true });
    renderWithProviders(
      <TerminalTabs
        projectId="project1"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={true}
      />,
    );

    await userEvent.click(screen.getAllByRole("button", { name: "Choose launch option" })[0]);
    await userEvent.click(screen.getByRole("menuitem", { name: /^Agent \(Plan\):/ }));

    expect(mockCreateMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        agentPluginId: "claude-code",
        presetOverrides: { mode: "plan" },
        // `__none__` beats the auto-inject baseline.
        jigId: undefined,
      }),
      expect.anything(),
    );
  });

  // #1072: the dialog is the producer of the transient fourth layer, so the
  // whole chain (menu action -> dialog -> mutation payload) is asserted here.
  // Without `perLaunchOverrides` reaching the request the layer the server
  // already merges would have no producer at all (AP-TC-030).
  it("carries the override dialog's draft as perLaunchOverrides", async () => {
    setupMocks({ autoInject: false });
    renderWithProviders(
      <TerminalTabs
        projectId="project1"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
      />,
    );

    await userEvent.click(screen.getAllByRole("button", { name: "Choose launch option" })[0]);
    await userEvent.click(screen.getByRole("menuitem", { name: /Launch with overrides/ }));

    await userEvent.type(screen.getByLabelText("Mode"), "auto");
    await userEvent.click(screen.getByRole("button", { name: /Launch session/ }));

    expect(mockCreateMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        agentPluginId: "claude-code",
        perLaunchOverrides: { mode: "auto" },
      }),
      expect.anything(),
    );
  });

  it("sends no perLaunchOverrides when the dialog's fields are left inheriting", async () => {
    setupMocks({ autoInject: false });
    renderWithProviders(
      <TerminalTabs
        projectId="project1"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
      />,
    );

    await userEvent.click(screen.getAllByRole("button", { name: "Choose launch option" })[0]);
    await userEvent.click(screen.getByRole("menuitem", { name: /Launch with overrides/ }));
    await userEvent.click(screen.getByRole("button", { name: /Launch session/ }));

    const payload = mockCreateMutate.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.agentPluginId).toBe("claude-code");
    expect("perLaunchOverrides" in payload).toBe(false);
  });

  // #1086: the dialog launches with the bench's own jig baseline, never the
  // selected preset's jig, so its Agent select has to resolve through that same
  // baseline. Resolving through the preset's jig instead would name an agent
  // bound by a jig this session never runs under.
  it("resolves the override dialog's agent through the baseline jig, not the preset's", async () => {
    setupMocks({ autoInject: true });
    vi.mocked(useJigs).mockReturnValue({
      data: [
        JIGS[0],
        { ...JIGS[0], id: "codex-jig", name: "Codex Jig", agentPluginId: "codex-cli" },
      ],
    } as unknown as ReturnType<typeof useJigs>);
    const JIG_PRESET: ResolvedAgentPreset = {
      ...DEFAULT_PRESET,
      id: "at-codex-jig",
      name: "Jig Preset",
      source: "app",
      jig: "codex-jig",
    };
    setupAgentMocks([DEFAULT_PRESET, JIG_PRESET], [CLAUDE_AGENT, CODEX_AGENT]);

    renderWithProviders(
      <TerminalTabs projectId="project1" benchId={1} projectName="Project" hasAssignedIssue />,
    );

    await userEvent.click(screen.getAllByRole("button", { name: "Choose launch option" })[0]);

    // The menu row DOES carry the preset's jig, so it still names Codex CLI.
    // That is what pins the two resolvers apart.
    expect(screen.getByRole("menuitem", { name: /^Jig Preset:/ }).textContent).toContain(
      "Codex CLI",
    );

    await userEvent.click(screen.getByRole("menuitem", { name: /Launch with overrides/ }));
    await userEvent.selectOptions(screen.getByLabelText("Preset"), "at-codex-jig");

    expect((screen.getByLabelText("Agent") as HTMLSelectElement).value).toBe("claude-code");

    await userEvent.click(screen.getByRole("button", { name: /Launch session/ }));

    expect(mockCreateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ agentPluginId: "claude-code", jigId: "feature-dev" }),
      expect.anything(),
    );
  });

  it("launches an All-agents entry directly", async () => {
    setupMocks({ autoInject: false });
    renderWithProviders(
      <TerminalTabs
        projectId="project1"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
      />,
    );

    await userEvent.click(screen.getAllByRole("button", { name: "Choose launch option" })[0]);
    await userEvent.click(screen.getAllByTestId("launch-agent-item")[0]);

    expect(mockCreateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ agentPluginId: "claude-code" }),
      expect.anything(),
    );
  });

  it("launches from the tab-bar split-button when sessions exist", async () => {
    setupMocks({ autoInject: true });
    vi.mocked(useTerminalSessions).mockReturnValue({
      data: SESSION,
    } as unknown as ReturnType<typeof useTerminalSessions>);

    renderWithProviders(
      <TerminalTabs
        projectId="project1"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={true}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Launch Claude Code" }));

    expect(mockCreateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ agentPluginId: "claude-code", jigId: "feature-dev" }),
      expect.anything(),
    );
  });

  // The chevron holds only a 12px icon while the primary segment holds a line of
  // text (or a larger icon), so a centring row renders the chevron shorter than
  // its partner. The row has to stretch both segments to one height.
  it("stretches both split-button segments to one height, in the tab bar and the empty state", () => {
    setupMocks({ autoInject: true });
    vi.mocked(useTerminalSessions).mockReturnValue({
      data: SESSION,
    } as unknown as ReturnType<typeof useTerminalSessions>);
    const { unmount } = renderWithProviders(
      <TerminalTabs projectId="project1" benchId={1} projectName="Project" hasAssignedIssue />,
    );
    const tabBarRow = screen.getByRole("button", { name: "Launch Claude Code" })
      .parentElement as HTMLElement;
    expect(tabBarRow.className).toContain("items-stretch");
    expect(tabBarRow).toContainElement(
      screen.getByRole("button", { name: "Choose launch option" }),
    );
    unmount();

    vi.mocked(useTerminalSessions).mockReturnValue({
      data: [],
    } as unknown as ReturnType<typeof useTerminalSessions>);
    renderWithProviders(
      <TerminalTabs projectId="project1" benchId={1} projectName="Project" hasAssignedIssue />,
    );
    const emptyStateRow = screen.getByRole("button", { name: "Claude Code" })
      .parentElement as HTMLElement;
    expect(emptyStateRow.className).toContain("items-stretch");
    expect(
      within(emptyStateRow).getByRole("button", { name: "Choose launch option" }),
    ).toBeInTheDocument();
  });

  // AP-FR-006: a jig's own agent binding beats the DEFAULT agent. The host
  // applies that order only when the request names no agent, and every launch
  // from this surface names one, so the surface has to apply it. Without this
  // an auto-injected jig bound to another agent silently launches the default.
  it("lets the auto-injected jig's own agent binding beat the default agent", async () => {
    setupMocks({ autoInject: true });
    vi.mocked(useJigs).mockReturnValue({
      data: [{ ...JIGS[0], agentPluginId: "codex-cli" }],
    } as unknown as ReturnType<typeof useJigs>);
    setupAgentMocks(undefined, [CLAUDE_AGENT, CODEX_AGENT]);
    const addToast = vi.fn();
    vi.mocked(useToast).mockReturnValue({ addToast, removeToast: vi.fn() });

    renderWithProviders(
      <TerminalTabs projectId="project1" benchId={1} projectName="Project" hasAssignedIssue />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Launch Codex CLI" }));

    expect(mockCreateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ agentPluginId: "codex-cli", jigId: "feature-dev" }),
      expect.anything(),
    );
    expect(addToast).toHaveBeenCalledWith("Codex CLI session started");
  });

  // The sentinel is the only reason `useProjectDefaultJig` is read at all: the
  // baseline jig id can be `__global_default__`, which only the host expands,
  // so without expanding it here the jig's binding is invisible and the launch
  // silently reverts to the default agent.
  it("expands the GLOBAL_DEFAULT_JIG_ID sentinel to read that jig's agent binding", async () => {
    setupMocks({ autoInject: true });
    vi.mocked(useSettings).mockReturnValue({
      settings: { theme: "dark", jigs: { autoInject: true, autoExecute: false } },
      isLoading: false,
      updateSettings: vi.fn(),
    } as unknown as ReturnType<typeof useSettings>);
    vi.mocked(useJigs).mockReturnValue({
      data: [{ ...JIGS[0], agentPluginId: "codex-cli" }],
    } as unknown as ReturnType<typeof useJigs>);
    setupAgentMocks(undefined, [CLAUDE_AGENT, CODEX_AGENT], "feature-dev");

    renderWithProviders(
      <TerminalTabs projectId="project1" benchId={1} projectName="Project" hasAssignedIssue />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Launch Codex CLI" }));

    expect(mockCreateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ agentPluginId: "codex-cli", jigId: "__global_default__" }),
      expect.anything(),
    );
  });

  // A preset's params are validated host-side against the agent the preset
  // resolves to, and nothing re-validates them at launch, so redirecting a
  // param-bearing preset would ship `mode` to an agent whose schema never saw
  // it. Only the bare, override-free preset follows the jig.
  it("keeps a preset that overrides params on the agent those params were validated against", async () => {
    setupMocks({ autoInject: true });
    vi.mocked(useJigs).mockReturnValue({
      data: [{ ...JIGS[0], agentPluginId: "codex-cli" }],
    } as unknown as ReturnType<typeof useJigs>);
    setupAgentMocks(
      [DEFAULT_PRESET, { ...PLAN_PRESET, jig: undefined }],
      [CLAUDE_AGENT, CODEX_AGENT],
    );

    renderWithProviders(
      <TerminalTabs projectId="project1" benchId={1} projectName="Project" hasAssignedIssue />,
    );

    await userEvent.click(screen.getAllByRole("button", { name: "Choose launch option" })[0]);
    await userEvent.click(screen.getByRole("menuitem", { name: /^Agent \(Plan\):/ }));

    expect(mockCreateMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        agentPluginId: "claude-code",
        presetOverrides: { mode: "plan" },
      }),
      expect.anything(),
    );
  });

  // A `roubo.yaml` agent tool may name an explicit plugin and no params at all
  // (config-schema requires `agent`, leaves `params` optional), so the redirect
  // has to gate on the binding as well as on the params. That author picked an
  // agent on purpose and a jig does not get to overrule it.
  it("keeps a preset pinned to a specific agent on that agent, jig binding notwithstanding", async () => {
    setupMocks({ autoInject: true });
    vi.mocked(useJigs).mockReturnValue({
      data: [{ ...JIGS[0], agentPluginId: "codex-cli" }],
    } as unknown as ReturnType<typeof useJigs>);
    setupAgentMocks(
      [
        DEFAULT_PRESET,
        {
          ...DEFAULT_PRESET,
          id: "at-pinned",
          name: "Pinned Claude",
          source: "app",
          agent: "claude-code",
          bindsDefaultAgent: false,
        },
      ],
      [CLAUDE_AGENT, CODEX_AGENT],
    );

    renderWithProviders(
      <TerminalTabs projectId="project1" benchId={1} projectName="Project" hasAssignedIssue />,
    );

    await userEvent.click(screen.getAllByRole("button", { name: "Choose launch option" })[0]);
    await userEvent.click(screen.getByRole("menuitem", { name: /^Pinned Claude:/ }));

    expect(mockCreateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ agentPluginId: "claude-code" }),
      expect.anything(),
    );
  });

  // The menu row and the split-button must never disagree: the row reads the
  // same resolved target the button does, so a jig-redirected preset renders
  // enabled here exactly when the button beside it is enabled.
  it("shows the redirected agent on the preset row, matching the split-button", async () => {
    setupMocks({ autoInject: true });
    vi.mocked(useJigs).mockReturnValue({
      data: [{ ...JIGS[0], agentPluginId: "codex-cli" }],
    } as unknown as ReturnType<typeof useJigs>);
    setupAgentMocks(undefined, [UNCONFIGURED_CLAUDE, CODEX_AGENT]);

    renderWithProviders(
      <TerminalTabs projectId="project1" benchId={1} projectName="Project" hasAssignedIssue />,
    );

    // The default agent is unconfigured, but the jig redirects to a healthy
    // one, so both surfaces are live rather than the row saying otherwise.
    expect(screen.getByRole("button", { name: "Launch Codex CLI" })).not.toBeDisabled();

    await userEvent.click(screen.getAllByRole("button", { name: "Choose launch option" })[0]);

    const row = screen.getByRole("menuitem", { name: /^Agent:/ });
    expect(row.getAttribute("aria-disabled")).not.toBe("true");
    expect(row.textContent).toContain("Codex CLI");
  });

  it("falls back to the default agent when the jig binds an agent that is not installed", async () => {
    setupMocks({ autoInject: true });
    vi.mocked(useJigs).mockReturnValue({
      data: [{ ...JIGS[0], agentPluginId: "ghost-agent" }],
    } as unknown as ReturnType<typeof useJigs>);

    renderWithProviders(
      <TerminalTabs projectId="project1" benchId={1} projectName="Project" hasAssignedIssue />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Launch Claude Code" }));

    expect(mockCreateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ agentPluginId: "claude-code" }),
      expect.anything(),
    );
  });

  // The binding is availability-gated, not merely presence-checked: a jig
  // pointing at an agent that IS installed but does not validate must fall back
  // to the default rather than redirecting into a session that cannot start.
  it("falls back to the default agent when the jig binds an installed but unconfigured agent", async () => {
    setupMocks({ autoInject: true });
    vi.mocked(useJigs).mockReturnValue({
      data: [{ ...JIGS[0], agentPluginId: "codex-cli" }],
    } as unknown as ReturnType<typeof useJigs>);
    setupAgentMocks(undefined, [
      CLAUDE_AGENT,
      {
        ...CODEX_AGENT,
        effective: {},
        misconfigured: { message: "apiKey: must have required property 'apiKey'" },
      },
    ]);

    renderWithProviders(
      <TerminalTabs projectId="project1" benchId={1} projectName="Project" hasAssignedIssue />,
    );

    const primary = screen.getByRole("button", { name: "Launch Claude Code" });
    expect(primary).not.toBeDisabled();

    await userEvent.click(primary);

    expect(mockCreateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ agentPluginId: "claude-code" }),
      expect.anything(),
    );
  });

  // AP-TC-038 reaches further than the All-agents rows: a preset resolves fine
  // while the agent behind it is unconfigured, because preset resolution only
  // validates the keys the preset itself sets, and every built-in sets none.
  it("refuses to launch when the default agent is installed but unconfigured (AP-TC-038)", async () => {
    setupMocks({ autoInject: false });
    setupAgentMocks(undefined, [UNCONFIGURED_CLAUDE]);
    const addToast = vi.fn();
    vi.mocked(useToast).mockReturnValue({ addToast, removeToast: vi.fn() });

    renderWithProviders(
      <TerminalTabs
        projectId="project1"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
      />,
    );

    const primary = screen.getByRole("button", { name: "Launch Claude Code" });
    expect(primary).toBeDisabled();

    await userEvent.click(primary);
    expect(mockCreateMutate).not.toHaveBeenCalled();
    expect(addToast).not.toHaveBeenCalledWith(expect.stringContaining("session started"));
  });

  it("refuses to launch when the default-agent preset is unresolved", async () => {
    setupMocks({ autoInject: false });
    setupAgentMocks([
      {
        ...DEFAULT_PRESET,
        agentPluginId: undefined,
        resolvedAgentName: undefined,
        unresolved: { reason: "no-default-agent", message: "No default agent is available." },
      },
    ]);

    renderWithProviders(
      <TerminalTabs
        projectId="project1"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
      />,
    );

    const primary = screen.getByRole("button", { name: "Agent" });
    await userEvent.click(primary);

    expect(mockCreateMutate).not.toHaveBeenCalled();
  });

  it("still injects a jig into a live session from the jig picker", async () => {
    setupMocks({ autoInject: false });
    vi.mocked(useTerminalSessions).mockReturnValue({
      data: SESSION,
    } as unknown as ReturnType<typeof useTerminalSessions>);

    renderWithProviders(
      <TerminalTabs
        projectId="project1"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Inject jig" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Feature Dev" }));

    expect(mockInjectMutate).toHaveBeenCalledWith(
      expect.objectContaining({ jigId: "feature-dev" }),
    );
    expect(mockCreateMutate).not.toHaveBeenCalled();
  });

  it("calls addToast with the error message when the launch fails", async () => {
    setupMocks({ autoInject: false });
    const mockAddToast = vi.fn();
    vi.mocked(useToast).mockReturnValue({
      addToast: mockAddToast,
      removeToast: vi.fn(),
    });
    mockCreateMutate.mockImplementation(
      (_vars: unknown, options: { onError?: (err: Error) => void }) => {
        options?.onError?.(new Error("spawn failed: claude not found"));
      },
    );

    renderWithProviders(
      <TerminalTabs
        projectId="project1"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Claude Code" }));

    expect(mockAddToast).toHaveBeenCalledWith("spawn failed: claude not found");
  });
});

describe("TerminalTabs: notification indicators", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(useDestroyTerminal).mockReturnValue({
      mutate: vi.fn(),
    } as unknown as ReturnType<typeof useDestroyTerminal>);
    vi.mocked(useCreateTerminal).mockReturnValue({
      mutate: vi.fn(),
    } as unknown as ReturnType<typeof useCreateTerminal>);
    vi.mocked(useJigs).mockReturnValue({
      data: [],
    } as unknown as ReturnType<typeof useJigs>);
    vi.mocked(useInjectJig).mockReturnValue({
      mutate: vi.fn(),
    } as unknown as ReturnType<typeof useInjectJig>);
    vi.mocked(useSettings).mockReturnValue({
      settings: {
        theme: "dark",
        jigs: {
          autoInject: false,
          autoExecute: false,
          defaultJigId: "feature-dev",
        },
      },
      isLoading: false,
      updateSettings: vi.fn(),
    } as unknown as ReturnType<typeof useSettings>);
    vi.mocked(useDismissNotification).mockReturnValue({
      mutate: vi.fn(),
    } as unknown as ReturnType<typeof useDismissNotification>);
  });

  it("shows notification indicator on inactive tab when session has matching notification", () => {
    vi.mocked(useTerminalSessions).mockReturnValue({
      data: [
        {
          id: "session-1",
          benchKey: "p:1",
          label: "Terminal 1",
          createdAt: "2024-01-01",
          command: "bash",
          status: "live",
        },
        {
          id: "session-2",
          benchKey: "p:1",
          label: "Terminal 2",
          createdAt: "2024-01-01",
          command: "bash",
          status: "live",
        },
      ],
    } as unknown as ReturnType<typeof useTerminalSessions>);

    const notifications = [
      {
        id: "n1",
        type: "agent-waiting" as const,
        priority: "action-needed" as const,
        sourceSessionId: "session-2",
        createdAt: "2024-01-01T00:00:00Z",
      },
    ];
    renderWithProviders(
      <TerminalTabs
        projectId="proj"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
        notifications={notifications}
      />,
    );

    // session-2 is inactive (session-1 is the first/active tab), so it should show indicator
    const session2Tab = screen.getByText("Terminal 2").closest("div");
    expect(session2Tab?.querySelector('[role="img"]')).not.toBeNull();
  });

  it("shows the waiting indicator on an agent-plugin session tab (AP-TC-065)", () => {
    // The tab indicator keys off sourceSessionId alone, with no command or
    // agent gate, so a plugin-launched agent surfaces exactly like the built-in.
    vi.mocked(useTerminalSessions).mockReturnValue({
      data: [
        {
          id: "session-1",
          benchKey: "p:1",
          label: "Terminal 1",
          createdAt: "2024-01-01",
          command: "bash",
          status: "live",
        },
        {
          id: "agent-session",
          benchKey: "p:1",
          label: "Acme Agent 1",
          createdAt: "2024-01-01",
          command: "acme",
          status: "live",
          agentPluginId: "acme-agent",
        },
      ],
    } as unknown as ReturnType<typeof useTerminalSessions>);

    const notifications = [
      {
        id: "n1",
        type: "agent-waiting" as const,
        priority: "action-needed" as const,
        sourceSessionId: "agent-session",
        createdAt: "2024-01-01T00:00:00Z",
      },
    ];
    renderWithProviders(
      <TerminalTabs
        projectId="proj"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
        notifications={notifications}
      />,
    );

    const agentTab = screen.getByText("Acme Agent 1").closest("div");
    expect(agentTab?.querySelector('[role="img"]')).not.toBeNull();
  });

  it("marks the ACTIVE session's pane as waiting, where the tab dot is suppressed (#1119)", () => {
    vi.mocked(useTerminalSessions).mockReturnValue({
      data: [
        {
          id: "session-1",
          benchKey: "p:1",
          label: "Terminal 1",
          createdAt: "2024-01-01",
          command: "bash",
          status: "live",
        },
      ],
    } as unknown as ReturnType<typeof useTerminalSessions>);

    const notifications = [
      {
        id: "n1",
        type: "agent-waiting" as const,
        priority: "action-needed" as const,
        sourceSessionId: "session-1",
        createdAt: "2024-01-01T00:00:00Z",
      },
    ];
    renderWithProviders(
      <TerminalTabs
        projectId="proj"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
        notifications={notifications}
      />,
    );

    expect(screen.getByTestId("pane-waiting")).toHaveAttribute("data-notification-id", "n1");
  });

  it("does not mark a pane as waiting for a notification that is not a waiting one", () => {
    vi.mocked(useTerminalSessions).mockReturnValue({
      data: [
        {
          id: "session-1",
          benchKey: "p:1",
          label: "Terminal 1",
          createdAt: "2024-01-01",
          command: "bash",
          status: "live",
        },
      ],
    } as unknown as ReturnType<typeof useTerminalSessions>);

    const notifications = [
      {
        id: "n1",
        type: "agent-exited" as const,
        priority: "info" as const,
        sourceSessionId: "session-1",
        createdAt: "2024-01-01T00:00:00Z",
      },
    ];
    renderWithProviders(
      <TerminalTabs
        projectId="proj"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
        notifications={notifications}
      />,
    );

    expect(screen.queryByTestId("pane-waiting")).not.toBeInTheDocument();
  });

  it("does not mark a pane as waiting for another session's notification", () => {
    vi.mocked(useTerminalSessions).mockReturnValue({
      data: [
        {
          id: "session-1",
          benchKey: "p:1",
          label: "Terminal 1",
          createdAt: "2024-01-01",
          command: "bash",
          status: "live",
        },
      ],
    } as unknown as ReturnType<typeof useTerminalSessions>);

    const notifications = [
      {
        id: "n1",
        type: "terminal-waiting" as const,
        priority: "action-needed" as const,
        sourceSessionId: "session-other",
        createdAt: "2024-01-01T00:00:00Z",
      },
    ];
    renderWithProviders(
      <TerminalTabs
        projectId="proj"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
        notifications={notifications}
      />,
    );

    expect(screen.queryByTestId("pane-waiting")).not.toBeInTheDocument();
  });

  it("does not show notification indicator on the active tab", () => {
    vi.mocked(useTerminalSessions).mockReturnValue({
      data: [
        {
          id: "session-1",
          benchKey: "p:1",
          label: "Terminal 1",
          createdAt: "2024-01-01",
          command: "bash",
          status: "live",
        },
      ],
    } as unknown as ReturnType<typeof useTerminalSessions>);

    const notifications = [
      {
        id: "n1",
        type: "agent-waiting" as const,
        priority: "action-needed" as const,
        sourceSessionId: "session-1",
        createdAt: "2024-01-01T00:00:00Z",
      },
    ];
    renderWithProviders(
      <TerminalTabs
        projectId="proj"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
        notifications={notifications}
      />,
    );

    // session-1 is the only/active tab: indicator should be suppressed
    const session1Tab = screen.getByText("Terminal 1").closest("div");
    expect(session1Tab?.querySelector('[role="img"]')).toBeNull();
  });

  it("does not show notification indicator on tab when notification has different sourceSessionId", () => {
    vi.mocked(useTerminalSessions).mockReturnValue({
      data: [
        {
          id: "session-1",
          benchKey: "p:1",
          label: "Terminal 1",
          createdAt: "2024-01-01",
          command: "bash",
          status: "live",
        },
        {
          id: "session-2",
          benchKey: "p:1",
          label: "Terminal 2",
          createdAt: "2024-01-01",
          command: "bash",
          status: "live",
        },
      ],
    } as unknown as ReturnType<typeof useTerminalSessions>);

    const notifications = [
      {
        id: "n1",
        type: "agent-waiting" as const,
        priority: "action-needed" as const,
        sourceSessionId: "session-1",
        createdAt: "2024-01-01T00:00:00Z",
      },
    ];
    renderWithProviders(
      <TerminalTabs
        projectId="proj"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
        notifications={notifications}
      />,
    );

    // session-1 is active, session-2 has no matching notification
    const session2Tab = screen.getByText("Terminal 2").closest("div");
    expect(session2Tab?.querySelector('[role="img"]')).toBeNull();
  });
});

describe("TerminalTabs: agent-generic session tabs", () => {
  function setup(sessions: unknown[]) {
    vi.mocked(useDestroyTerminal).mockReturnValue({
      mutate: vi.fn(),
    } as unknown as ReturnType<typeof useDestroyTerminal>);
    vi.mocked(useCreateTerminal).mockReturnValue({
      mutate: vi.fn(),
    } as unknown as ReturnType<typeof useCreateTerminal>);
    vi.mocked(useJigs).mockReturnValue({ data: [] } as unknown as ReturnType<typeof useJigs>);
    vi.mocked(useInjectJig).mockReturnValue({
      mutate: vi.fn(),
    } as unknown as ReturnType<typeof useInjectJig>);
    vi.mocked(useSettings).mockReturnValue({
      settings: { theme: "dark", jigs: { autoInject: false, autoExecute: false } },
      isLoading: false,
      updateSettings: vi.fn(),
    } as unknown as ReturnType<typeof useSettings>);
    vi.mocked(useDismissNotification).mockReturnValue({
      mutate: vi.fn(),
    } as unknown as ReturnType<typeof useDismissNotification>);
    vi.mocked(useToast).mockReturnValue({ addToast: vi.fn(), removeToast: vi.fn() });
    vi.mocked(useTerminalSessions).mockReturnValue({
      data: sessions,
    } as unknown as ReturnType<typeof useTerminalSessions>);

    renderWithProviders(
      <TerminalTabs projectId="proj" benchId={1} projectName="Project" hasAssignedIssue={false} />,
    );
  }

  beforeEach(() => {
    localStorage.clear();
  });

  it("shows the agent glyph for a session that a plugin launched", () => {
    setup([
      {
        id: "agent-session",
        benchKey: "p:1",
        label: "Acme Agent 1",
        createdAt: "2024-01-01",
        status: "live",
        agentPluginId: "codex-cli",
      },
    ]);

    expect(screen.getByTestId("session-agent-icon")).toBeInTheDocument();
  });

  it("shows no agent glyph for a session whose only carrier is a command name (#1114)", () => {
    setup([
      {
        id: "legacy-session",
        benchKey: "p:1",
        label: "Claude 1",
        createdAt: "2024-01-01",
        command: "claude",
        status: "live",
      },
    ]);

    // `agentPluginId` is the only carrier now. A command name never identifies
    // an agent, so no product-specific mapping survives in the client
    // (AP-TC-104).
    expect(screen.queryByTestId("session-agent-icon")).toBeNull();
  });

  it("shows no agent glyph on a plain shell session", () => {
    setup([
      {
        id: "shell-session",
        benchKey: "p:1",
        label: "Terminal 1",
        createdAt: "2024-01-01",
        command: "bash",
        status: "live",
      },
    ]);

    expect(screen.queryByTestId("session-agent-icon")).toBeNull();
  });
});

describe("TerminalTabs: tab-switch dismiss behaviour", () => {
  const mockDismissNotificationMutate = vi.fn();
  const mockMarkWaitSeenMutate = vi.fn();

  beforeEach(() => {
    localStorage.clear();
    mockDismissNotificationMutate.mockClear();
    mockMarkWaitSeenMutate.mockClear();
    vi.mocked(useMarkWaitSeen).mockReturnValue({
      mutate: mockMarkWaitSeenMutate,
    } as unknown as ReturnType<typeof useMarkWaitSeen>);
    vi.mocked(useDismissNotification).mockReturnValue({
      mutate: mockDismissNotificationMutate,
    } as unknown as ReturnType<typeof useDismissNotification>);
    vi.mocked(useDestroyTerminal).mockReturnValue({
      mutate: vi.fn(),
    } as unknown as ReturnType<typeof useDestroyTerminal>);
    vi.mocked(useCreateTerminal).mockReturnValue({
      mutate: vi.fn(),
    } as unknown as ReturnType<typeof useCreateTerminal>);
    vi.mocked(useJigs).mockReturnValue({
      data: [],
    } as unknown as ReturnType<typeof useJigs>);
    vi.mocked(useInjectJig).mockReturnValue({
      mutate: vi.fn(),
    } as unknown as ReturnType<typeof useInjectJig>);
    vi.mocked(useSettings).mockReturnValue({
      settings: {
        theme: "dark",
        jigs: {
          autoInject: false,
          autoExecute: false,
          defaultJigId: "feature-dev",
        },
      },
      isLoading: false,
      updateSettings: vi.fn(),
    } as unknown as ReturnType<typeof useSettings>);
    vi.mocked(useTerminalSessions).mockReturnValue({
      data: [
        {
          id: "session-a",
          benchKey: "p:1",
          label: "Terminal 1",
          createdAt: "2024-01-01",
          command: "bash",
          status: "live",
        },
        {
          id: "session-b",
          benchKey: "p:1",
          label: "Terminal 2",
          createdAt: "2024-01-01",
          command: "bash",
          status: "live",
        },
      ],
    } as unknown as ReturnType<typeof useTerminalSessions>);
  });

  describe("in the pile", () => {
    const from = (
      sourceSessionId: string,
      id: string,
      type: BenchNotification["type"],
    ): BenchNotification => ({
      id,
      type,
      priority: "action-needed",
      sourceSessionId,
      createdAt: "2024-01-01T00:00:00Z",
    });
    /** The top card of the pile. */
    const card = (raises: number, sessionId = "session-b") => (
      <TerminalTabs
        projectId="proj"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
        pile={{ projectId: "proj", benchId: 1, sessionId, raises }}
        notifications={[
          from("session-b", "b-hook", "agent-waiting"),
          from("session-b", "b-quiet", "terminal-waiting"),
          from("session-b", "b-exit", "agent-exited"),
          from("session-a", "a-hook", "agent-waiting"),
          from("session-a", "a-exit", "agent-exited"),
        ]}
      />
    );
    const dismissed = () =>
      mockDismissNotificationMutate.mock.calls.map(([sent]) => sent.notificationId);

    it("dismisses the exit of the shown agent only after the user raised the card, and marks no wait as seen", () => {
      const { rerender } = renderWithProviders(card(0));
      expect(dismissed()).toEqual([]);
      rerender(card(1));
      expect(dismissed()).toEqual(["b-exit"]);
      expect(mockMarkWaitSeenMutate).not.toHaveBeenCalled();
    });

    it("keeps the exit of the next agent that a raised card goes on to by itself, until the user raises it again", () => {
      const { rerender } = renderWithProviders(card(1, "session-a"));
      expect(dismissed()).toEqual(["a-exit"]);
      rerender(card(1, "session-b"));
      expect(dismissed()).toEqual(["a-exit"]);
      rerender(card(2, "session-b"));
      expect(dismissed()).toEqual(["a-exit", "b-exit"]);
    });

    it("keeps the exit of the agent that takes the place of a terminal that the user closed", async () => {
      renderWithProviders(card(0));
      await userEvent.click(screen.getByRole("button", { name: /Close.*Terminal 2/ }));
      expect(screen.getByRole("tab", { selected: true })).toHaveAccessibleName(/Terminal 1/);
      expect(dismissed()).toEqual([]);
    });

    it("takes no earlier choice for a new one when it falls back to that terminal", async () => {
      const { rerender } = renderWithProviders(card(0));
      await userEvent.click(screen.getByRole("tab", { name: /Terminal 1/ }));
      expect(dismissed()).toEqual(["a-exit"]);
      await userEvent.click(screen.getByRole("button", { name: /Close.*Terminal 1/ }));
      await userEvent.click(screen.getByRole("button", { name: /Close.*Terminal 2/ }));
      expect(screen.getByRole("tab", { selected: true })).toHaveAccessibleName(/Terminal 1/);
      rerender(card(0));
      expect(dismissed()).toEqual(["a-exit"]);
    });

    it.each([
      ["another tab", "Terminal 1", "a-exit"],
      ["the tab of the shown terminal", "Terminal 2", "b-exit"],
    ])("dismisses the exit of the agent when the user chooses %s", async (_, name, exit) => {
      renderWithProviders(card(0));
      await userEvent.click(screen.getByRole("tab", { name: new RegExp(name) }));
      expect(dismissed()).toEqual([exit]);
      expect(mockMarkWaitSeenMutate).not.toHaveBeenCalled();
    });
  });

  it("has no session in place of the one that the pile shows while the list lacks it", () => {
    renderWithProviders(
      <TerminalTabs
        projectId="proj"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
        pile={{ projectId: "proj", benchId: 1, sessionId: "session-new", raises: 0 }}
        notifications={[
          {
            id: "n-exit",
            type: "agent-exited",
            priority: "action-needed",
            sourceSessionId: "session-a",
            createdAt: "2024-01-01T00:00:00Z",
          },
        ]}
      />,
    );
    expect(screen.queryByRole("tab", { selected: true })).not.toBeInTheDocument();
    expect(mockDismissNotificationMutate).not.toHaveBeenCalled();
  });

  it("marks the wait of the initially-active session as seen on mount, and dismisses none", () => {
    const notifications = [
      {
        id: "n-a",
        type: "agent-waiting" as const,
        priority: "action-needed" as const,
        sourceSessionId: "session-a",
        createdAt: "2024-01-01T00:00:00Z",
      },
      {
        id: "n-b",
        type: "agent-waiting" as const,
        priority: "action-needed" as const,
        sourceSessionId: "session-b",
        createdAt: "2024-01-01T00:00:00Z",
      },
    ];
    renderWithProviders(
      <TerminalTabs
        projectId="proj"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
        notifications={notifications}
      />,
    );

    // session-a is the active tab on mount: its wait should be marked as seen immediately
    expect(mockMarkWaitSeenMutate).toHaveBeenCalledWith({
      projectId: "proj",
      benchId: 1,
      notificationId: "n-a",
    });
    expect(mockMarkWaitSeenMutate).not.toHaveBeenCalledWith({
      projectId: "proj",
      benchId: 1,
      notificationId: "n-b",
    });
    expect(mockDismissNotificationMutate).not.toHaveBeenCalled();
  });

  it("never dismisses the notice for an agent that died unexpectedly, though its tab is active", () => {
    const notifications = [
      {
        id: "n-dead",
        type: "agent-exited-unexpectedly" as const,
        priority: "action-needed" as const,
        sourceSessionId: "session-a",
        createdAt: "2024-01-01T00:00:00Z",
      },
      {
        id: "n-wait",
        type: "agent-waiting" as const,
        priority: "action-needed" as const,
        sourceSessionId: "session-a",
        createdAt: "2024-01-01T00:00:00Z",
      },
    ];
    renderWithProviders(
      <TerminalTabs
        projectId="proj"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
        notifications={notifications}
      />,
    );

    // The wait on the active tab is still marked as seen; the death notice stays
    // until the bench view's own dismiss button clears it.
    expect(mockMarkWaitSeenMutate).toHaveBeenCalledWith({
      projectId: "proj",
      benchId: 1,
      notificationId: "n-wait",
    });
    expect(mockMarkWaitSeenMutate).toHaveBeenCalledOnce();
    expect(mockDismissNotificationMutate).not.toHaveBeenCalled();
  });

  it("marks only the tab whose agent died unexpectedly", () => {
    vi.mocked(useTerminalSessions).mockReturnValue({
      data: [
        {
          id: "session-a",
          benchKey: "p:1",
          label: "Terminal 1",
          createdAt: "2024-01-01",
          command: "bash",
          status: "ended",
          unexpectedExit: {
            exitCode: 137,
            signal: "SIGKILL",
            timeToExitMs: 60_000,
            endedAt: "2024-01-01T00:01:00Z",
          },
        },
        {
          id: "session-b",
          benchKey: "p:1",
          label: "Terminal 2",
          createdAt: "2024-01-01",
          command: "bash",
          status: "ended",
        },
      ],
    } as unknown as ReturnType<typeof useTerminalSessions>);
    renderWithProviders(
      <TerminalTabs
        projectId="proj"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
        notifications={[]}
      />,
    );

    const icons = screen.getAllByTestId("session-unexpected-exit-icon");
    expect(icons).toHaveLength(1);
    expect(icons[0]).toHaveAccessibleName("Ended unexpectedly");
  });

  it("marks the wait of the newly-active session as seen when switching tabs", async () => {
    const notifications = [
      {
        id: "n-b",
        type: "agent-waiting" as const,
        priority: "action-needed" as const,
        sourceSessionId: "session-b",
        createdAt: "2024-01-01T00:00:00Z",
      },
    ];
    renderWithProviders(
      <TerminalTabs
        projectId="proj"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
        notifications={notifications}
      />,
    );

    // session-a has no notification so mount marks none
    mockMarkWaitSeenMutate.mockClear();

    await userEvent.click(screen.getByText("Terminal 2"));

    expect(mockMarkWaitSeenMutate).toHaveBeenCalledTimes(1);
    expect(mockMarkWaitSeenMutate).toHaveBeenCalledWith({
      projectId: "proj",
      benchId: 1,
      notificationId: "n-b",
    });
  });

  it("marks nothing as seen when switching to a tab with no notifications", async () => {
    // session-a has a notification; session-b has none
    const notifications = [
      {
        id: "n-a",
        type: "agent-waiting" as const,
        priority: "action-needed" as const,
        sourceSessionId: "session-a",
        createdAt: "2024-01-01T00:00:00Z",
      },
    ];
    renderWithProviders(
      <TerminalTabs
        projectId="proj"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
        notifications={notifications}
      />,
    );

    // Clear the mark of the mount for session-a; we only want to test the tab-click behaviour
    mockMarkWaitSeenMutate.mockClear();

    await userEvent.click(screen.getByText("Terminal 2"));

    expect(mockMarkWaitSeenMutate).not.toHaveBeenCalled();
  });

  it("marks no wait as seen again when clicking the already-active tab", async () => {
    const notifications = [
      {
        id: "n-a",
        type: "agent-waiting" as const,
        priority: "action-needed" as const,
        sourceSessionId: "session-a",
        createdAt: "2024-01-01T00:00:00Z",
      },
    ];
    renderWithProviders(
      <TerminalTabs
        projectId="proj"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
        notifications={notifications}
      />,
    );

    // Clear the mark of the mount; clicking the already-active tab should not send another
    mockMarkWaitSeenMutate.mockClear();
    await userEvent.click(screen.getByText("Terminal 1"));

    expect(mockMarkWaitSeenMutate).not.toHaveBeenCalled();
  });

  it("marks no wait as seen again when notifications prop gets a new array reference (poll re-render)", () => {
    const notification = {
      id: "n-a",
      type: "agent-waiting" as const,
      priority: "action-needed" as const,
      sourceSessionId: "session-a",
      createdAt: "2024-01-01T00:00:00Z",
    };
    const { rerender } = renderWithProviders(
      <TerminalTabs
        projectId="proj"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
        notifications={[notification]}
      />,
    );

    // Clear the mark of the mount
    mockMarkWaitSeenMutate.mockClear();

    // Re-render with a new array reference containing the same notification (simulates a poll)
    act(() => {
      rerender(
        <TerminalTabs
          projectId="proj"
          benchId={1}
          projectName="Project"
          hasAssignedIssue={false}
          notifications={[{ ...notification }]}
        />,
      );
    });

    expect(mockMarkWaitSeenMutate).not.toHaveBeenCalled();
  });

  it("marks no wait as seen while the page has no focus, and that of the active session once when it gets it", () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const notifications = ["session-a", "session-b"].map((sourceSessionId) => ({
      id: `n-${sourceSessionId}`,
      type: "agent-waiting" as const,
      priority: "action-needed" as const,
      sourceSessionId,
      createdAt: "2024-01-01T00:00:00Z",
    }));
    const tabs = (shown: typeof notifications) => (
      <TerminalTabs
        projectId="proj"
        benchId={1}
        projectName="Project"
        hasAssignedIssue={false}
        notifications={shown}
      />
    );
    const { rerender } = renderWithProviders(tabs([]));
    rerender(tabs(notifications));
    expect(mockMarkWaitSeenMutate).not.toHaveBeenCalled();

    hasFocus.mockReturnValue(true);
    act(() => void window.dispatchEvent(new Event("focus")));
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(mockMarkWaitSeenMutate.mock.calls).toEqual([
      [{ projectId: "proj", benchId: 1, notificationId: "n-session-a" }],
    ]);
  });
});

describe("TerminalTabs: terminal session persistence", () => {
  function setupSessionMocks(sessions: { id: string; label: string }[]) {
    vi.mocked(useDestroyTerminal).mockReturnValue({
      mutate: vi.fn(),
    } as unknown as ReturnType<typeof useDestroyTerminal>);
    vi.mocked(useCreateTerminal).mockReturnValue({
      mutate: vi.fn(),
    } as unknown as ReturnType<typeof useCreateTerminal>);
    vi.mocked(useJigs).mockReturnValue({
      data: [],
    } as unknown as ReturnType<typeof useJigs>);
    vi.mocked(useInjectJig).mockReturnValue({
      mutate: vi.fn(),
    } as unknown as ReturnType<typeof useInjectJig>);
    vi.mocked(useSettings).mockReturnValue({
      settings: {
        theme: "dark",
        jigs: {
          autoInject: false,
          autoExecute: false,
          defaultJigId: "feature-dev",
        },
      },
      isLoading: false,
      updateSettings: vi.fn(),
    } as unknown as ReturnType<typeof useSettings>);
    vi.mocked(useDismissNotification).mockReturnValue({
      mutate: vi.fn(),
    } as unknown as ReturnType<typeof useDismissNotification>);
    vi.mocked(useTerminalSessions).mockReturnValue({
      data: sessions.map((s) => ({
        id: s.id,
        benchKey: "proj:1",
        label: s.label,
        createdAt: "2024-01-01",
        command: "bash",
        status: "live" as const,
      })),
    } as unknown as ReturnType<typeof useTerminalSessions>);
  }

  beforeEach(() => {
    localStorage.clear();
  });

  it("restores the last-clicked session after unmount and remount", async () => {
    setupSessionMocks([
      { id: "session-a", label: "Terminal 1" },
      { id: "session-b", label: "Terminal 2" },
    ]);
    const { unmount } = renderWithProviders(
      <TerminalTabs projectId="proj" benchId={1} projectName="Project" hasAssignedIssue={false} />,
    );

    await userEvent.click(screen.getByText("Terminal 2"));
    unmount();

    renderWithProviders(
      <TerminalTabs projectId="proj" benchId={1} projectName="Project" hasAssignedIssue={false} />,
    );

    // Terminal 2 (session-b) should be the active tab: its container is visually distinct
    // because it has no 'hidden' class (the active tab is shown)
    const terminal2Container =
      screen.getByText("Terminal 2").closest("[data-session-id]") ??
      screen.getByText("Terminal 2").closest("div");
    expect(terminal2Container).toBeTruthy();
    // The active tab has a distinct style; assert session-b would be active by checking
    // that session-a's tab does not have the active styles (the bg-pressed ground)
    const terminal1Tab = screen.getByText("Terminal 1").closest("div");
    expect(terminal1Tab?.className).not.toContain("bg-bg-pressed");
  });

  it("does not clear the persisted session id while sessions are still loading", () => {
    const STORAGE_KEY = "roubo-bench-view-state";
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ "proj:1": { activeTerminalSessionId: "session-a" } }),
    );

    // All required mocks via helper; override sessions to simulate loading state (data: undefined)
    setupSessionMocks([]);
    vi.mocked(useTerminalSessions).mockReturnValue({
      data: undefined,
    } as unknown as ReturnType<typeof useTerminalSessions>);

    renderWithProviders(
      <TerminalTabs projectId="proj" benchId={1} projectName="Project" hasAssignedIssue={false} />,
    );
    const store = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    expect(store["proj:1"].activeTerminalSessionId).toBe("session-a");
  });

  it("falls back to the first available session when the persisted session no longer exists", async () => {
    // First render: two sessions, click Terminal 2
    setupSessionMocks([
      { id: "session-a", label: "Terminal 1" },
      { id: "session-b", label: "Terminal 2" },
    ]);
    const { unmount } = renderWithProviders(
      <TerminalTabs projectId="proj" benchId={1} projectName="Project" hasAssignedIssue={false} />,
    );
    await userEvent.click(screen.getByText("Terminal 2"));
    unmount();

    // Second render: session-b is gone; only session-a remains
    vi.mocked(useTerminalSessions).mockReturnValue({
      data: [
        {
          id: "session-a",
          benchKey: "proj:1",
          label: "Terminal 1",
          createdAt: "2024-01-01",
          command: "bash",
          status: "live" as const,
        },
      ],
    } as unknown as ReturnType<typeof useTerminalSessions>);

    renderWithProviders(
      <TerminalTabs projectId="proj" benchId={1} projectName="Project" hasAssignedIssue={false} />,
    );

    // Terminal 2 is gone; Terminal 1 is the only available session (fallback)
    expect(screen.queryByText("Terminal 2")).not.toBeInTheDocument();
    expect(screen.getByText("Terminal 1")).toBeInTheDocument();
  });

  it("does not take a session that the pile shows as the choice of the user", async () => {
    setupSessionMocks([
      { id: "session-a", label: "Terminal 1" },
      { id: "session-b", label: "Terminal 2" },
      { id: "session-c", label: "Terminal 3" },
    ]);
    const tabs = (pile?: PileView) =>
      renderWithProviders(
        <TerminalTabs
          projectId="proj"
          benchId={1}
          projectName="Project"
          hasAssignedIssue={false}
          pile={pile}
        />,
      );
    const selected = () => screen.getByRole("tab", { selected: true });
    const page = tabs();
    await userEvent.click(screen.getByRole("tab", { name: "Terminal 2" }));
    page.unmount();

    const pile = tabs({ projectId: "proj", benchId: 1, sessionId: "session-c", raises: 0 });
    expect(selected()).toHaveAccessibleName("Terminal 3");
    await userEvent.click(screen.getByRole("tab", { name: "Terminal 1" }));
    expect(selected()).toHaveAccessibleName("Terminal 1");
    pile.unmount();

    tabs();
    expect(selected()).toHaveAccessibleName("Terminal 2");
  });
});

// The panel itself and the socket-side replay are covered elsewhere
// (AgentLaunchFailurePanel.test.tsx, useTerminalConnection.test.tsx). What only
// this component decides is whether a refused launch becomes a panel or a toast,
// and which launch Retry replays, so that is what this block pins down.
describe("TerminalTabs: launch-failure surface", () => {
  /** A refusal from the version gate: structured, and offering both actions. */
  const BELOW_FLOOR: AgentLaunchFailure = {
    class: "below-floor-version",
    message: "Claude Code 1.0.2 is below the minimum supported 2.0.0.",
    guidance: "Update the CLI, or point the plugin at a newer install.",
    detectedVersion: "1.0.2",
    minVersion: "2.0.0",
    actions: ["open-plugin-settings", "retry"],
  };

  const REFUSAL_MESSAGE = "Agent session could not be started";

  /** The shape a refused launch actually arrives in: a 409 carrying details. */
  function apiErrorWith(launchFailure?: unknown) {
    return new ApiError(REFUSAL_MESSAGE, 409, undefined, {
      error: REFUSAL_MESSAGE,
      ...(launchFailure !== undefined && { launchFailure }),
    });
  }

  /** Reject every launch with `err`, so `onError` is the path under test. */
  function failLaunchesWith(err: unknown) {
    mockCreateMutate.mockImplementation(
      (_vars: unknown, options: { onError?: (err: unknown) => void }) => {
        options?.onError?.(err);
      },
    );
  }

  function succeedLaunches() {
    mockCreateMutate.mockImplementation(
      (_vars: unknown, options: { onSuccess?: (r: { sessionId: string }) => void }) => {
        options?.onSuccess?.({ sessionId: "session-abc" });
      },
    );
  }

  // The failure panel links to plugin settings with a react-router `Link`, so
  // this block needs a router even though the rest of the file does not.
  function renderTabs(pile?: PileView) {
    return renderWithProviders(
      <MemoryRouter>
        <TerminalTabs
          projectId="project1"
          benchId={1}
          projectName="Project"
          hasAssignedIssue
          pile={pile}
        />
      </MemoryRouter>,
    );
  }

  const addToast = vi.fn();

  beforeEach(() => {
    localStorage.clear();
    addToast.mockClear();
    mockCreateMutate.mockClear();
    setupMocks({ autoInject: true });
    vi.mocked(useToast).mockReturnValue({ addToast, removeToast: vi.fn() });
    failLaunchesWith(apiErrorWith(BELOW_FLOOR));
  });

  it("raises the failure panel, not a toast, when the refusal carries a launchFailure", async () => {
    renderTabs();

    await userEvent.click(screen.getByRole("button", { name: "Claude Code" }));

    const panel = screen.getByTestId("agent-launch-failure");
    expect(panel.getAttribute("data-failure-class")).toBe("below-floor-version");
    expect(panel).toHaveTextContent("below the minimum supported 2.0.0");
    // AP-NFR-003: the refusal has a surface of its own, so it is not demoted to
    // a toast that disappears on its own.
    expect(addToast).not.toHaveBeenCalled();
  });

  it("raises a toast beside the panel in the pile, where the panel can go with its card", async () => {
    renderTabs({ projectId: "project1", benchId: 1, sessionId: "session-a", raises: 0 });

    await userEvent.click(screen.getByRole("button", { name: "Claude Code" }));

    expect(screen.getByTestId("agent-launch-failure")).toBeInTheDocument();
    expect(addToast.mock.calls).toEqual([[BELOW_FLOOR.message]]);
  });

  it("falls through to a toast when the refusal carries no launchFailure", async () => {
    failLaunchesWith(apiErrorWith());
    renderTabs();

    await userEvent.click(screen.getByRole("button", { name: "Claude Code" }));

    expect(addToast).toHaveBeenCalledWith(REFUSAL_MESSAGE);
    expect(screen.queryByTestId("agent-launch-failure")).toBeNull();
  });

  it("falls through to a toast when the failure is not an ApiError", async () => {
    failLaunchesWith(new Error("spawn ENOENT"));
    renderTabs();

    await userEvent.click(screen.getByRole("button", { name: "Claude Code" }));

    expect(addToast).toHaveBeenCalledWith("spawn ENOENT");
    expect(screen.queryByTestId("agent-launch-failure")).toBeNull();
  });

  // The panel renders `failure.message` as its headline, so a details payload
  // that only looks structured must not reach it: an empty panel would be the
  // silent dead terminal all over again.
  it("falls through to a toast when the launchFailure carries no message", async () => {
    failLaunchesWith(apiErrorWith({ class: "missing-binary", actions: ["retry"] }));
    renderTabs();

    await userEvent.click(screen.getByRole("button", { name: "Claude Code" }));

    expect(addToast).toHaveBeenCalledWith(REFUSAL_MESSAGE);
    expect(screen.queryByTestId("agent-launch-failure")).toBeNull();
  });

  it("replays the recorded agent launch when Retry is pressed (AP-TC-075)", async () => {
    renderTabs();

    await userEvent.click(screen.getByRole("button", { name: "Claude Code" }));
    expect(mockCreateMutate).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByTestId("agent-launch-failure-retry"));

    expect(mockCreateMutate).toHaveBeenCalledTimes(2);
    expect(mockCreateMutate.mock.calls[1][0]).toMatchObject({
      agentPluginId: "claude-code",
      jigId: "feature-dev",
    });
    // Retry re-runs the same launch, not a generic one.
    expect(mockCreateMutate.mock.calls[1][0]).toEqual(mockCreateMutate.mock.calls[0][0]);
  });

  // The bare-command path has its own `onError` branch and its own entry in the
  // recorded-launch ref, so Retry has to stay on that path rather than falling
  // into the agent pipeline.
  it("raises the panel from the bare-command path and replays that command on Retry", async () => {
    renderTabs();

    await userEvent.click(screen.getByRole("button", { name: "New Terminal" }));

    expect(screen.getByTestId("agent-launch-failure")).toBeTruthy();
    expect(mockCreateMutate.mock.calls[0][0]).not.toHaveProperty("agentPluginId");

    await userEvent.click(screen.getByTestId("agent-launch-failure-retry"));

    expect(mockCreateMutate).toHaveBeenCalledTimes(2);
    expect(mockCreateMutate.mock.calls[1][0]).toEqual(mockCreateMutate.mock.calls[0][0]);
    expect(mockCreateMutate.mock.calls[1][0]).not.toHaveProperty("agentPluginId");
  });

  it("clears the panel once a launch succeeds", async () => {
    renderTabs();

    await userEvent.click(screen.getByRole("button", { name: "Claude Code" }));
    expect(screen.getByTestId("agent-launch-failure")).toBeTruthy();

    succeedLaunches();
    await userEvent.click(screen.getByTestId("agent-launch-failure-retry"));

    expect(screen.queryByTestId("agent-launch-failure")).toBeNull();
  });
});

describe("TerminalTabs: controls of the tab bar", () => {
  const session = (n: number) => ({
    id: `session-${n}`,
    benchKey: "proj:1",
    label: `Terminal ${n} - zsh`,
    createdAt: "2024-01-01",
    command: "zsh",
    status: "live",
  });

  function renderTabBar() {
    setupMocks({ autoInject: false });
    vi.mocked(useTerminalSessions).mockReturnValue({
      data: [session(1), session(2)],
    } as unknown as ReturnType<typeof useTerminalSessions>);
    const destroy = vi.fn();
    vi.mocked(useDestroyTerminal).mockReturnValue({
      mutate: destroy,
    } as unknown as ReturnType<typeof useDestroyTerminal>);
    renderWithProviders(
      <TerminalTabs projectId="proj" benchId={1} projectName="Project" hasAssignedIssue={false} />,
    );
    return { destroy };
  }

  it("closes the session that the button names", async () => {
    const { destroy } = renderTabBar();
    await userEvent.click(screen.getByRole("button", { name: "Close Terminal 2" }));
    expect(destroy).toHaveBeenCalledExactlyOnceWith({
      projectId: "proj",
      benchId: 1,
      sessionId: "session-2",
    });
  });

  it("starts a new terminal", async () => {
    renderTabBar();
    await userEvent.click(screen.getByRole("button", { name: "New terminal" }));
    expect(mockCreateMutate).toHaveBeenCalledOnce();
    expect(mockCreateMutate.mock.calls[0][0]).not.toHaveProperty("agentPluginId");
  });
});

describe("TerminalTabs: split panes", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  let sessions: Array<{ id: string; label: string; status: string }>;
  const destroy = vi.fn();
  const session = (n: number) => ({
    id: `session-${n}`,
    label: `Terminal ${n} - Project #1`,
    status: "live",
  });

  const tabs = (notifications: BenchNotification[] = []) => (
    <TerminalTabs
      projectId="proj"
      benchId={1}
      projectName="Project"
      hasAssignedIssue={false}
      notifications={notifications}
    />
  );

  /** The tabs over a list of sessions that a new terminal adds to, as the server does. */
  function renderTabs(count = 1) {
    localStorage.clear();
    setupMocks({ autoInject: false });
    sessions = Array.from({ length: count }, (_, i) => session(i + 1));
    let last = count;
    vi.mocked(useTerminalSessions).mockImplementation(
      () => ({ data: sessions }) as unknown as ReturnType<typeof useTerminalSessions>,
    );
    mockCreateMutate.mockReset();
    mockCreateMutate.mockImplementation(
      (_vars, options: { onSuccess: (response: { sessionId: string }) => void }) => {
        last += 1;
        sessions = [...sessions, session(last)];
        options.onSuccess({ sessionId: `session-${last}` });
      },
    );
    destroy.mockReset();
    destroy.mockImplementation(({ sessionId }: { sessionId: string }) => {
      sessions = sessions.filter(({ id }) => id !== sessionId);
    });
    vi.mocked(useDestroyTerminal).mockReturnValue({
      mutate: destroy,
    } as unknown as ReturnType<typeof useDestroyTerminal>);
    return renderWithProviders(tabs());
  }

  async function choose(n: number, action: string) {
    await userEvent.click(screen.getByRole("button", { name: `Pane menu for Terminal ${n}` }));
    await userEvent.click(screen.getByRole("menuitem", { name: action }));
  }

  /** The panes on the page, in the order of their menus. */
  const panes = () =>
    screen
      .queryAllByRole("button", { name: /^Pane menu for / })
      .map((button) => button.getAttribute("aria-label")?.replace("Pane menu for ", ""));
  const pane = (n: number) => screen.getByRole("group", { name: `Terminal ${n}` });
  const input = (n: number) => screen.getByLabelText(`Input of session-${n}`);
  /** The name of a session in the tab strip, which comes before the names of the panes. */
  const tab = (n: number) => screen.getAllByText(`Terminal ${n}`)[0];
  /** The tabs with the in-split marker, by the text of the tab around it. */
  const markedTabs = () =>
    screen
      .queryAllByRole("img", { name: "In split" })
      .map((marker) => marker.parentElement?.textContent);

  // Steps 1 and 2 of MBI-TC-021 only, so the title does not name the case.
  it("opens a new shell in a pane on the side of the split, which takes the focus", async () => {
    renderTabs();
    const first = input(1);
    await choose(1, "Split right");

    expect(mockCreateMutate.mock.calls[0][0]).toEqual({
      projectId: "proj",
      benchId: 1,
      command: undefined,
      jigId: undefined,
    });
    expect(panes()).toEqual(["Terminal 1", "Terminal 2"]);
    expect(pane(2)).toHaveStyle({ left: "50%", width: "50%", height: "100%" });
    expect(input(2)).toHaveFocus();

    await choose(2, "Split down");
    expect(pane(2)).toHaveStyle({ left: "50%", top: "0%", height: "50%" });
    expect(pane(3)).toHaveStyle({ left: "50%", top: "50%", height: "50%" });
    expect(input(3)).toHaveFocus();
    // The terminal of the first pane is the same one, with its scrollback.
    expect(input(1)).toBe(first);
  });

  it("gives the focus to a new pane when its session comes into the list", async () => {
    const { rerender } = renderTabs();
    mockCreateMutate.mockImplementation(
      (_vars, options: { onSuccess: (response: { sessionId: string }) => void }) =>
        options.onSuccess({ sessionId: "session-2" }),
    );
    await choose(1, "Split left");
    expect(pane(1)).toHaveStyle({ left: "50%" });

    sessions = [session(1), session(2)];
    rerender(tabs());
    expect(panes()).toEqual(["Terminal 2", "Terminal 1"]);
    expect(input(2)).toHaveFocus();
  });

  it("closes a pane, gives its space to the pane beside it, and keeps its session as a tab (MBI-TC-024)", async () => {
    renderTabs();
    await choose(1, "Split right");
    await choose(2, "Split down");
    const closed = input(2);
    await choose(2, "To tab");

    expect(panes()).toEqual(["Terminal 1", "Terminal 3"]);
    expect(pane(3)).toHaveStyle({ left: "50%", top: "0%", width: "50%", height: "100%" });
    expect(destroy).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Close Terminal 2" })).toBeInTheDocument();
    expect(input(2)).toBe(closed);
    expect(input(3)).toHaveFocus();
  });

  it("closes the pane of a session that ends, and goes to the pane beside it", async () => {
    renderTabs(2);
    await choose(1, "Split right");
    expect(panes()).toEqual(["Terminal 1", "Terminal 3"]);
    await userEvent.click(screen.getByRole("button", { name: "Close Terminal 3" }));
    expect(panes()).toEqual(["Terminal 1"]);
    expect(pane(1)).toHaveStyle({ width: "100%" });
  });

  it("moves a tab into a pane beside the focused one, and back to a tab (MBI-TC-022)", async () => {
    renderTabs(2);
    await choose(1, "Split right");
    expect(markedTabs()).toEqual(["Terminal 1", "Terminal 3"]);
    const moved = input(2);
    await userEvent.click(input(1));
    await userEvent.click(tab(2));

    expect(panes()).toEqual(["Terminal 1", "Terminal 2", "Terminal 3"]);
    expect(pane(2)).toHaveStyle({ left: "25%", width: "25%" });
    expect(markedTabs()).toEqual(["Terminal 1", "Terminal 2", "Terminal 3"]);
    expect(input(2)).toHaveFocus();

    await choose(2, "To tab");
    expect(panes()).toEqual(["Terminal 1", "Terminal 3"]);
    expect(markedTabs()).toEqual(["Terminal 1", "Terminal 3"]);
    expect(tab(2)).toBeInTheDocument();
    // The session goes on, in the same terminal.
    expect(destroy).not.toHaveBeenCalled();
    expect(input(2)).toBe(moved);
  });

  it("swaps the session on a click on a tab when there is no split", async () => {
    renderTabs(2);
    await userEvent.click(tab(2));
    expect(panes()).toEqual(["Terminal 2"]);
    expect(markedTabs()).toEqual([]);
  });

  it("gives the focus to the pane of a tab that is in the split", async () => {
    renderTabs();
    await choose(1, "Split right");
    await userEvent.click(tab(1));
    expect(input(1)).toHaveFocus();
    expect(panes()).toEqual(["Terminal 1", "Terminal 2"]);

    // Also when that pane is the active one, and the focus is on another control.
    act(() => screen.getByRole("button", { name: "New terminal" }).focus());
    await userEvent.click(tab(1));
    expect(input(1)).toHaveFocus();
  });

  describe("with the keyboard only", () => {
    const selected = () =>
      screen
        .getAllByRole("tab")
        .filter((element) => element.getAttribute("aria-selected") === "true")
        .map((element) => element.textContent);
    const sessionTab = (n: number) => screen.getByRole("tab", { name: `Terminal ${n}` });

    const LEAVE = "{Control>}{Shift>}G{/Shift}{/Control}";
    const splitMenu = (n: number) =>
      screen.getByRole("button", { name: `Pane menu for Terminal ${n}` });

    it("goes from a terminal to its tab, on to the controls of the split, and back", async () => {
      renderTabs();
      await choose(1, "Split right");
      expect(input(2)).toHaveFocus();
      await userEvent.tab();
      await userEvent.tab({ shift: true });
      expect(input(2)).toHaveFocus();

      await userEvent.keyboard(LEAVE);
      expect(screen.getByRole("tab", { name: /^Terminal 2/ })).toHaveFocus();
      expect(selected()).toEqual(["Terminal 2"]);

      const stops: Array<Element | null> = [];
      while (stops.length < 20 && document.activeElement !== splitMenu(2)) {
        await userEvent.tab();
        stops.push(document.activeElement);
      }
      expect(stops.slice(-3)).toEqual([
        splitMenu(1),
        screen.getByRole("separator", { name: "Resize panes" }),
        splitMenu(2),
      ]);

      // Enter on the tab goes back into the terminal.
      while (document.activeElement?.getAttribute("role") !== "tab") {
        await userEvent.tab({ shift: true });
      }
      await userEvent.keyboard("{Enter}");
      expect(input(2)).toHaveFocus();
    });

    it("keeps the key that leaves a terminal from the browser while the user holds it", async () => {
      renderTabs();
      await userEvent.click(input(1));
      await userEvent.keyboard(LEAVE);
      expect(screen.getByRole("tab", { name: "Terminal 1" })).toHaveFocus();
      const prevented: boolean[] = [];
      const record = (event: KeyboardEvent) => {
        if (event.code === "KeyG") prevented.push(event.defaultPrevented);
      };
      window.addEventListener("keydown", record);
      await userEvent.keyboard("{Control>}{Shift>}{G>2/}{/Shift}{/Control}");
      window.removeEventListener("keydown", record);
      expect(prevented).toEqual([true, true]);
    });

    it("gives each tab and its Close button a Tab stop, and has no axe finding", async () => {
      const { container } = renderTabs(2);
      expect(screen.getByRole("tablist", { name: "Terminal sessions" })).toBeInTheDocument();
      expect(selected()).toEqual(["Terminal 1"]);
      const close = (n: number) => screen.getByRole("button", { name: `Close Terminal ${n}` });
      for (const stop of [sessionTab(1), close(1), sessionTab(2), close(2)]) {
        await userEvent.tab();
        expect(stop).toHaveFocus();
      }
      expectNoAxeFindings(await axe(container));

      await userEvent.keyboard("{Enter}");
      expect(destroy).toHaveBeenCalledExactlyOnceWith({
        projectId: "proj",
        benchId: 1,
        sessionId: "session-2",
      });
      expect(selected()).toEqual(["Terminal 1"]);
    });

    it("moves only the focus with the arrow keys, Home and End", async () => {
      renderTabs(3);
      await userEvent.tab();
      for (const [key, n] of [
        ["ArrowRight", 2],
        ["End", 3],
        ["ArrowRight", 1],
        ["ArrowLeft", 3],
        ["ArrowLeft", 2],
        ["Home", 1],
      ] as const) {
        await userEvent.keyboard(`{${key}}`);
        expect(sessionTab(n)).toHaveFocus();
      }
      expect(selected()).toEqual(["Terminal 1"]);
      expect(panes()).toEqual(["Terminal 1"]);
    });

    it.each([
      ["Enter", "{Enter}"],
      ["Space", " "],
    ])("puts a running session into the split with %s", async (_name, key) => {
      renderTabs(2);
      const menu = screen.getByRole("button", { name: "Pane menu for Terminal 1" });
      for (let i = 0; i < 20 && document.activeElement !== menu; i++) await userEvent.tab();
      expect(menu).toHaveFocus();
      // Split right is the second item.
      await userEvent.keyboard("{Enter}{ArrowDown}{Enter}");
      expect(input(3)).toHaveFocus();
      await userEvent.keyboard(LEAVE);
      await userEvent.keyboard("{ArrowLeft}");
      expect(panes()).toEqual(["Terminal 1", "Terminal 3"]);

      await userEvent.keyboard(key);
      expect(panes()).toEqual(["Terminal 1", "Terminal 3", "Terminal 2"]);
      expect(selected()).toEqual(["Terminal 2"]);
      expect(input(2)).toHaveFocus();
      // The program in the terminal does not get the key.
      expect(input(2)).toHaveValue("");
    });
  });

  it("shows a new session alone, and the split again on a click on a tab", async () => {
    renderTabs(2);
    await choose(1, "Split right");
    const add = screen.getByRole("button", { name: "New terminal" });
    await userEvent.click(add);
    expect(panes()).toEqual(["Terminal 4"]);
    expect(markedTabs()).toEqual(["Terminal 1", "Terminal 3"]);
    await userEvent.click(tab(3));
    expect(panes()).toEqual(["Terminal 1", "Terminal 3"]);
    expect(input(3)).toHaveFocus();

    // A session with no pane goes beside the pane that was in use before the new one.
    await userEvent.click(add);
    await userEvent.click(tab(2));
    expect(panes()).toEqual(["Terminal 1", "Terminal 3", "Terminal 2"]);
  });

  it("keeps the split when the user splits a session that shows alone beside it", async () => {
    renderTabs();
    await choose(1, "Split right");
    await userEvent.click(input(1));
    await userEvent.click(screen.getByRole("button", { name: "New terminal" }));
    expect(panes()).toEqual(["Terminal 3"]);

    // The session goes beside the pane that was in use last, and its own split is there.
    await choose(3, "Split down");
    expect(panes()).toEqual(["Terminal 1", "Terminal 3", "Terminal 4", "Terminal 2"]);
    expect(pane(3)).toHaveStyle({ left: "25%", width: "25%", height: "50%" });
    expect(input(4)).toHaveFocus();
  });

  it("does not bring back a pane that the user closed before its split was ready", async () => {
    renderTabs();
    await choose(1, "Split right");
    await choose(2, "Split right");
    // The server answers the launch only after the pane is closed.
    let answer = () => {};
    mockCreateMutate.mockImplementation(
      (_vars, options: { onSuccess: (response: { sessionId: string }) => void }) => {
        answer = () => {
          sessions = [...sessions, session(4)];
          options.onSuccess({ sessionId: "session-4" });
        };
      },
    );
    await choose(1, "Split down");
    await choose(1, "To tab");
    await act(async () => answer());
    expect(panes()).toEqual(["Terminal 2", "Terminal 3", "Terminal 4"]);
  });

  it("keeps the split when the user closes a tab that is not in it", async () => {
    renderTabs(2);
    await choose(1, "Split right");
    // The session is in the list until the server removes it.
    destroy.mockImplementation(() => {});
    await userEvent.click(screen.getByRole("button", { name: "Close Terminal 2" }));
    expect(destroy).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "session-2" }));
    expect(panes()).toEqual(["Terminal 1", "Terminal 3"]);
  });

  it("puts the new session of a retry in the pane of the failed one", async () => {
    renderTabs();
    await choose(1, "Split right");
    await userEvent.click(screen.getByRole("button", { name: "Retry session-1" }));
    expect(panes()).toEqual(["Terminal 3", "Terminal 2"]);
  });

  it("keeps the place of a retry while another pane goes to a tab", async () => {
    renderTabs();
    await choose(1, "Split right");
    await choose(2, "Split right");
    let finish = () => {};
    mockCreateMutate.mockImplementation(
      (_vars, options: { onSuccess: (response: { sessionId: string }) => void }) => {
        finish = () => {
          sessions = [...sessions, session(4)];
          options.onSuccess({ sessionId: "session-4" });
        };
      },
    );
    await userEvent.click(screen.getByRole("button", { name: "Retry session-1" }));
    expect(panes()).toEqual(["Terminal 2", "Terminal 3"]);
    await choose(2, "To tab");
    await act(async () => finish());
    expect(panes()).toEqual(["Terminal 4", "Terminal 3"]);
  });

  it("makes the session of a pane the active one when the pane gets the focus", async () => {
    renderTabs();
    await choose(1, "Split right");
    await userEvent.click(input(1));
    await userEvent.click(screen.getByRole("button", { name: "Inject jig" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Feature Dev" }));
    expect(mockInjectMutate).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId: "session-1" }),
    );
  });

  /** Load the page again: the tabs start from what is saved. */
  function reload(unmount: () => void) {
    unmount();
    return renderWithProviders(tabs());
  }

  it("shows the same panes at the same sizes after a reload", async () => {
    const { unmount } = renderTabs();
    await choose(1, "Split right");
    await choose(2, "Split down");
    const [separator] = screen.getAllByRole("separator", { name: "Resize panes" });
    act(() => separator.focus());
    await userEvent.keyboard("{ArrowLeft}");
    expect(pane(1)).toHaveStyle({ width: "48%" });

    reload(unmount);
    expect(panes()).toEqual(["Terminal 1", "Terminal 2", "Terminal 3"]);
    expect(pane(1)).toHaveStyle({ width: "48%" });
    expect(pane(3)).toHaveStyle({ left: "48%", top: "50%", height: "50%" });
  });

  it("falls back to one pane for an unknown version, and drops the pane of a session that is gone (MBI-TC-025)", () => {
    const { unmount } = renderTabs(2);
    const leaf = (n: number) => ({ type: "pane", sessionId: `session-${n}` });
    const saved = (version: number) => ({
      version,
      root: { type: "split", dir: "row", sizes: [0.5, 0.3, 0.2], children: [1, 9, 2].map(leaf) },
    });
    const save = (version: number) =>
      localStorage.setItem("roubo-split-layout:proj:1", JSON.stringify(saved(version)));

    save(2);
    const second = reload(unmount);
    expect(panes()).toEqual(["Terminal 1"]);
    expect(pane(1)).toHaveStyle({ width: "100%" });
    for (const n of [1, 2]) {
      expect(screen.getByRole("button", { name: `Close Terminal ${n}` })).toBeInTheDocument();
    }

    save(1);
    reload(second.unmount);
    expect(panes()).toEqual(["Terminal 1", "Terminal 2"]);
    expect(Number.parseFloat(pane(2).style.width)).toBeCloseTo((0.2 / 0.7) * 100);
  });

  /** The desktop app, with a saved split of these sessions side by side. */
  function stubSavedSplit(...numbers: number[]) {
    const root = {
      type: "split",
      dir: "row",
      sizes: numbers.map(() => 1 / numbers.length),
      children: numbers.map((n) => ({ type: "pane", sessionId: `session-${n}` })),
    };
    vi.stubGlobal("roubo", {
      layout: { get: () => Promise.resolve({ "proj:1": { version: 1, root } }) },
      onLayoutChanged: () => () => {},
      listWindows: () => Promise.resolve({ keys: ["main"] }),
      onWindowsChanged: () => () => {},
    });
  }

  it("shows the saved split to a window that has no chosen tab, also when the first session is in no pane", async () => {
    // The first view of the window has no split, and the user chooses no tab in it.
    renderTabs(3).unmount();
    stubSavedSplit(2, 3);
    renderWithProviders(tabs());

    expect(await screen.findByRole("separator", { name: "Resize panes" })).toBeInTheDocument();
    expect(panes()).toEqual(["Terminal 2", "Terminal 3"]);
  });

  it("marks no wait of the first session as seen before the split is known", async () => {
    renderTabs(3).unmount();
    const markSeen = vi.fn();
    vi.mocked(useMarkWaitSeen).mockReturnValue({
      mutate: markSeen,
    } as unknown as ReturnType<typeof useMarkWaitSeen>);
    const waiting = (n: number) => ({
      id: `n${n}`,
      type: "agent-waiting" as const,
      priority: "action-needed" as const,
      sourceSessionId: `session-${n}`,
      createdAt: "2024-01-01T00:00:00Z",
    });
    stubSavedSplit(2, 3);
    renderWithProviders(tabs([waiting(1), waiting(2)]));

    await screen.findByRole("separator", { name: "Resize panes" });
    // An effect sends the mark, and it can run after the separator shows. A mark of
    // n1 stays in the list, so it fails the test also when n2 follows it.
    await waitFor(() =>
      expect(markSeen.mock.calls.map(([{ notificationId }]) => notificationId)).toEqual(["n2"]),
    );
  });

  it("shows a split of the main window in the window of the bench (MBI-TC-028)", async () => {
    // The desktop app has one store, and tells each window but the one that sent a tree.
    let splits: Record<string, unknown> = {};
    const listeners = new Map<string, (change: { benchKey: string }) => void>();
    function renderWindow(key: string) {
      vi.stubGlobal("roubo", {
        windowKey: key,
        layout: {
          get: () => Promise.resolve(splits),
          setSplit: (benchKey: string, tree: unknown) => {
            splits = { ...splits, [benchKey]: tree };
            for (const [other, tell] of listeners) if (other !== key) tell({ benchKey });
            return Promise.resolve();
          },
        },
        onLayoutChanged: (tell: (change: { benchKey: string }) => void) => {
          listeners.set(key, tell);
          return () => listeners.delete(key);
        },
        listWindows: () => Promise.resolve({ keys: ["main", "bench:proj:1"] }),
        onWindowsChanged: () => () => {},
      });
      renderWithProviders(<section aria-label={key}>{tabs()}</section>);
      return within(screen.getByRole("region", { name: key }));
    }
    renderTabs().unmount();
    const popped = renderWindow("bench:proj:1");
    const main = renderWindow("main");

    await userEvent.click(await main.findByRole("button", { name: "Pane menu for Terminal 1" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Split right" }));

    expect(await popped.findByRole("separator", { name: "Resize panes" })).toBeInTheDocument();
    for (const view of [popped, main]) {
      expect(view.getByRole("group", { name: "Terminal 2" })).toHaveStyle({
        left: "50%",
        width: "50%",
      });
    }
  });

  describe("with a terminal in its own window", () => {
    const FACET = "facet:proj:1:session-1";
    const addToast = vi.fn();
    const closeWindow = vi.fn();
    const tearOffTerminal = vi.fn();
    let keys: string[];
    let tell: (windows: { keys: string[] }) => void;

    /** The desktop app opened or closed a window. */
    const showWindows = (...open: string[]) => {
      keys = ["main", ...open];
      tell({ keys });
    };
    const returnButton = () => screen.queryByRole("button", { name: "Return" });

    /** The tabs of the main window, while the windows `open` are open too. */
    async function renderInDesktopApp(count: number, ...open: string[]) {
      renderTabs(count).unmount();
      vi.mocked(useToast).mockReturnValue({ addToast, removeToast: vi.fn() });
      keys = ["main", ...open];
      let tree: unknown = null;
      vi.stubGlobal("roubo", {
        windowKey: "main",
        layout: {
          get: async () => ({ "proj:1": tree }),
          setSplit: async (_benchKey: string, next: unknown) => void (tree = next),
        },
        onLayoutChanged: () => () => {},
        listWindows: async () => ({ keys }),
        onWindowsChanged: (callback: typeof tell) => {
          tell = callback;
          return () => {};
        },
        closeWindow,
        tearOffTerminal,
      });
      const view = renderWithProviders(
        <>
          {tabs()}
          <WindowCapNotice />
        </>,
      );
      await screen.findByRole("button", { name: "Pane menu for Terminal 1" });
      return view;
    }

    beforeEach(() => {
      addToast.mockReset();
      closeWindow.mockReset().mockImplementation(async () => act(() => showWindows()));
      tearOffTerminal.mockReset().mockImplementation(async () => {
        act(() => showWindows(FACET));
        return { status: "opened", open: 1, cap: 8 };
      });
    });

    it("shows a placeholder until the user returns the terminal, which then takes the focus", async () => {
      await renderInDesktopApp(1);
      await choose(1, "Tear off");
      expect(tearOffTerminal.mock.calls).toEqual([["proj", 1, "session-1"]]);
      expect(screen.getByText("Terminal 1 is in its own window")).toBeInTheDocument();
      expect(screen.queryByLabelText("Input of session-1")).not.toBeInTheDocument();

      await userEvent.click(screen.getByRole("button", { name: "Return" }));
      expect(closeWindow.mock.calls).toEqual([[FACET]]);
      expect(returnButton()).not.toBeInTheDocument();
      expect(input(1)).toHaveFocus();
      expect(destroy).not.toHaveBeenCalled();
    });

    it("puts the terminal back when the user closes its window", async () => {
      await renderInDesktopApp(1, FACET);
      expect(returnButton()).toBeInTheDocument();
      act(() => showWindows());
      expect(returnButton()).not.toBeInTheDocument();
      expect(input(1)).toBeInTheDocument();
      expect(destroy).not.toHaveBeenCalled();
    });

    it("keeps the pane of the terminal in the split, and the focus where it is", async () => {
      await renderInDesktopApp(1);
      await choose(1, "Split right");
      act(() => showWindows(FACET));
      expect(within(pane(1)).getByRole("button", { name: "Return" })).toBeInTheDocument();
      expect(pane(1)).toHaveStyle({ width: "50%" });

      await userEvent.click(input(2));
      act(() => showWindows());
      expect(input(2)).toHaveFocus();
      expect(panes()).toEqual(["Terminal 1", "Terminal 2"]);
    });

    it("gives the focus to Return when the pane beside a torn-off terminal goes to a tab", async () => {
      await renderInDesktopApp(1);
      await choose(1, "Split right");
      act(() => showWindows(FACET));
      await choose(2, "To tab");
      await waitFor(() => expect(returnButton()).toHaveFocus());
      // The placeholder goes, and its terminal takes the focus over.
      act(() => showWindows());
      expect(input(1)).toHaveFocus();
    });

    it("refuses Tear off with eight windows open, and names the cap", async () => {
      tearOffTerminal.mockReset().mockResolvedValue({ status: "refused", open: 8, cap: 8 });
      await renderInDesktopApp(1);
      await choose(1, "Tear off");
      expect(await screen.findByText(/Roubo allows up to 8 windows/)).toBeInTheDocument();
      expect(returnButton()).not.toBeInTheDocument();
      expect(input(1)).toBeInTheDocument();
    });

    it("says that a window could not be opened or closed, and offers Return again", async () => {
      tearOffTerminal.mockReset().mockRejectedValue(new Error("Roubo quits"));
      closeWindow.mockReset().mockRejectedValue(new Error("Roubo quits"));
      await renderInDesktopApp(1);
      await choose(1, "Tear off");
      act(() => showWindows(FACET));
      for (let press = 0; press < 2; press++) {
        const button = screen.getByRole("button", { name: "Return" });
        await waitFor(() => expect(button).not.toHaveAttribute("aria-disabled"));
        await userEvent.click(button);
      }
      await waitFor(() =>
        expect(addToast.mock.calls.flat()).toEqual([
          "The window could not be opened",
          "The window could not be closed",
          "The window could not be closed",
        ]),
      );
    });

    it("closes the window of a terminal that the user closes", async () => {
      await renderInDesktopApp(2, FACET);
      await userEvent.click(screen.getByRole("button", { name: "Close Terminal 2" }));
      expect(closeWindow).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole("button", { name: "Close Terminal 1" }));
      expect(closeWindow.mock.calls).toEqual([[FACET]]);
    });

    it("marks no wait of a terminal as seen that only its own window shows", async () => {
      const markSeen = vi.fn();
      const { rerender } = await renderInDesktopApp(1, FACET);
      vi.mocked(useMarkWaitSeen).mockReturnValue({
        mutate: markSeen,
      } as unknown as ReturnType<typeof useMarkWaitSeen>);
      const waiting = {
        id: "n1",
        type: "agent-waiting" as const,
        priority: "action-needed" as const,
        sourceSessionId: "session-1",
        createdAt: "2024-01-01T00:00:00Z",
      };
      rerender(tabs([waiting]));
      const mark = await screen.findByLabelText("Action needed");
      expect(markSeen).not.toHaveBeenCalled();

      act(() => showWindows());
      expect(mark).not.toBeInTheDocument();
      expect(markSeen).toHaveBeenCalledOnce();
    });
  });

  // The session list, and the requests that start and end a session, are the real ones here:
  // a callback of `mutate` runs only for the latest request, and a stand-in hides that.
  describe("with launches that wait for the server", () => {
    const TERMINALS = "/projects/:projectId/benches/:benchId/terminals" as const;
    const addToast = vi.fn();
    // The app keeps its client when the user leaves the bench.
    let queryClient: ReturnType<typeof makeQueryClient>;
    let answers: Array<(answer: { sessionId: string } | ReturnType<typeof refusal>) => void>;

    /** A saved split of these sessions, side by side, also of one that is in no list yet. */
    const saveSplit = (...numbers: number[]) =>
      localStorage.setItem(
        "roubo-split-layout:proj:1",
        JSON.stringify({
          version: 1,
          root: {
            type: "split",
            dir: "row",
            sizes: numbers.map(() => 1 / numbers.length),
            children: numbers.map((n) => ({ type: "pane", sessionId: `session-${n}` })),
          },
        }),
      );
    const savedPanes = () =>
      localStorage.getItem("roubo-split-layout:proj:1")?.match(/session-\d/g) ?? [];

    async function renderLive(count: number, ...split: number[]) {
      const real =
        await vi.importActual<typeof import("../hooks/useTerminal")>("../hooks/useTerminal");
      localStorage.clear();
      if (split.length > 0) saveSplit(...split);
      setupMocks({ autoInject: false });
      vi.mocked(useTerminalSessions).mockImplementation(real.useTerminalSessions);
      vi.mocked(useCreateTerminal).mockImplementation(real.useCreateTerminal);
      vi.mocked(useDestroyTerminal).mockImplementation(real.useDestroyTerminal);
      addToast.mockReset();
      vi.mocked(useToast).mockReturnValue({ addToast, removeToast: vi.fn() });
      sessions = Array.from({ length: count }, (_, i) => session(i + 1));
      answers = [];
      server.answer(`GET ${TERMINALS}`, () => sessions as never);
      server.answer(
        `POST ${TERMINALS}`,
        () => new Promise((resolve) => answers.push(resolve as (answer: unknown) => void)),
      );
      server.answer(`DELETE ${TERMINALS}/:sessionId`, ({ params }) => {
        sessions = sessions.filter(({ id }) => id !== params.sessionId);
      });
      queryClient = makeQueryClient();
      const view = renderWithProviders(tabs(), { queryClient });
      await screen.findByRole("button", { name: "Close Terminal 1" });
      return view;
    }

    async function comeBack() {
      renderWithProviders(tabs(), { queryClient });
      await screen.findByRole("button", { name: "Close Terminal 1" });
    }

    /** The server answers a launch, by its number from 0, with a new session. */
    async function accept(launch: number, n: number) {
      sessions = [...sessions, session(n)];
      await act(async () => answers[launch]({ sessionId: `session-${n}` }));
      await screen.findByRole("button", { name: `Close Terminal ${n}` });
    }

    const refuse = (launch: number, message: string, launchFailure?: AgentLaunchFailure) =>
      act(async () => answers[launch](refusal(409, { error: message, launchFailure })));

    const failure = (message: string): AgentLaunchFailure => ({
      class: "missing-binary",
      message,
      actions: ["retry"],
    });

    const retry = (n: number) =>
      userEvent.click(screen.getByRole("button", { name: `Retry session-${n}` }));

    async function moveFirstSeparator() {
      const [separator] = screen.getAllByRole("separator", { name: "Resize panes" });
      act(() => separator.focus());
      await userEvent.keyboard("{ArrowLeft}");
    }

    it.each([
      { order: "in order", first: 0, second: 1, expected: [1, 3, 2] },
      { order: "in the other order", first: 1, second: 0, expected: [1, 2, 3] },
    ])(
      "gives each of two splits its pane, and the later one the focus, with answers $order",
      async ({ first, second, expected }) => {
        await renderLive(1);
        await choose(1, "Split right");
        await choose(1, "Split down");
        // The launch 0 gets session 2, and the launch 1 gets session 3.
        await accept(first, first + 2);
        await accept(second, second + 2);

        expect(panes()).toEqual(expected.map((n) => `Terminal ${n}`));
        expect(pane(2).style.left).toBe("50%");
        expect(pane(3).style.top).toBe("50%");
        await waitFor(() => expect(input(3)).toHaveFocus());
      },
    );

    it("keeps the pane of a split when the user starts a new terminal before the answer", async () => {
      await renderLive(1);
      await choose(1, "Split right");
      await userEvent.click(screen.getByRole("button", { name: "New terminal" }));
      await accept(0, 2);
      await accept(1, 3);
      expect(panes()).toEqual(["Terminal 3"]);
      expect(markedTabs()).toEqual(["Terminal 1", "Terminal 2"]);
    });

    it("does not bring back a pane that the user closed while a second split of it waited", async () => {
      await renderLive(1);
      await choose(1, "Split right");
      await choose(1, "Split right");
      await accept(0, 2);
      await choose(1, "To tab");
      await accept(1, 3);
      expect(panes()).toEqual(["Terminal 3"]);
      expect(savedPanes()).toEqual(["session-2"]);
    });

    it("keeps the failure of the first launch when the second one starts a session", async () => {
      await renderLive(1);
      await choose(1, "Split right");
      await userEvent.click(screen.getByRole("button", { name: "New terminal" }));
      await refuse(0, "refused", failure("The shell is missing."));
      await accept(1, 2);
      expect(screen.getByRole("alert")).toHaveTextContent("The shell is missing.");

      // Retry repeats the launch of the failure, and not the latest one.
      await userEvent.click(screen.getByRole("button", { name: "Retry" }));
      await accept(2, 3);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(panes()).toEqual(["Terminal 1", "Terminal 3"]);
    });

    it("shows each of two refused launches", async () => {
      await renderLive(1);
      const add = screen.getByRole("button", { name: "New terminal" });
      for (let launch = 0; launch < 3; launch += 1) await userEvent.click(add);
      await refuse(0, "The server is busy");
      await refuse(1, "refused", failure("The shell is missing."));
      await refuse(2, "refused", failure("The shell is too old."));
      expect(screen.getByRole("alert")).toHaveTextContent("The shell is missing.");
      expect(addToast.mock.calls).toEqual([["The server is busy"], ["The shell is too old."]]);
    });

    it("puts the new session of a Retry in its place after the user moved a separator", async () => {
      await renderLive(3, 1, 2, 3);
      await retry(1);
      await waitFor(() => expect(panes()).toEqual(["Terminal 2", "Terminal 3"]));
      await moveFirstSeparator();
      expect(pane(2)).toHaveStyle({ width: "48%" });
      await accept(0, 4);
      expect(panes()).toEqual(["Terminal 4", "Terminal 2", "Terminal 3"]);
      expect(Number.parseFloat(pane(2).style.width)).toBeCloseTo(32);
      expect(savedPanes()).toEqual(["session-4", "session-2", "session-3"]);
    });

    it("drops the place of a refused Retry that the user cannot repeat, on the next move", async () => {
      await renderLive(3, 1, 2, 3);
      await retry(1);
      await waitFor(() => expect(panes()).toEqual(["Terminal 2", "Terminal 3"]));
      await refuse(0, "The server is busy");
      await moveFirstSeparator();
      expect(savedPanes()).toEqual(["session-2", "session-3"]);
    });

    it.each([
      { order: "in order", first: 0, second: 1 },
      { order: "in the other order", first: 1, second: 0 },
    ])(
      "keeps the split over a Retry in each of its two panes, with answers $order",
      async ({ first, second }) => {
        await renderLive(2, 1, 2);
        await retry(1);
        await retry(2);
        await waitFor(() => expect(screen.getByText("No terminal sessions")).toBeInTheDocument());
        await accept(first, first + 3);
        await accept(second, second + 3);
        expect(panes()).toEqual(["Terminal 3", "Terminal 4"]);
      },
    );

    it("puts a split beside the new session when a Retry replaced the one that was split", async () => {
      await renderLive(1);
      await choose(1, "Split right");
      await retry(1);
      await accept(1, 3);
      await accept(0, 2);
      expect(panes()).toEqual(["Terminal 3", "Terminal 2"]);
    });

    it.each([
      { back: "after", expected: "before the user is back" },
      { back: "before", expected: "after the user is back" },
    ])("gives a new session its pane when the answer comes $expected", async ({ back }) => {
      const { unmount } = await renderLive(1);
      await choose(1, "Split right");
      unmount();
      if (back === "before") await comeBack();
      sessions = [...sessions, session(2)];
      await act(async () => answers[0]({ sessionId: "session-2" }));
      await waitFor(() => expect(savedPanes()).toEqual(["session-1", "session-2"]));
      if (back === "after") await comeBack();
      await screen.findByRole("button", { name: "Close Terminal 2" });
      expect(panes()).toEqual(["Terminal 1", "Terminal 2"]);
    });

    it("keeps a split that the user made after coming back, before a late answer", async () => {
      const { unmount } = await renderLive(1);
      await choose(1, "Split right");
      unmount();
      await comeBack();
      await userEvent.click(screen.getByRole("button", { name: "New terminal" }));
      await accept(1, 2);
      await choose(2, "Split right");
      await accept(2, 3);
      await accept(0, 4);
      expect(savedPanes().sort()).toEqual(["session-1", "session-2", "session-3", "session-4"]);
    });

    it.each(["away", "back, with the old list"])(
      "keeps a split of another window when the answer comes while the user is %s",
      async (where) => {
        const { unmount } = await renderLive(1);
        await choose(1, "Split right");
        unmount();
        saveSplit(2, 3);
        server.hold(`GET ${TERMINALS}`);
        if (where !== "away") await comeBack();
        await act(async () => answers[0]({ sessionId: "session-4" }));
        await waitFor(() => expect(savedPanes()).toHaveLength(4));
        expect(savedPanes().sort()).toEqual(["session-1", "session-2", "session-3", "session-4"]);
      },
    );

    it("keeps the Retry of the panel when a launch from before the user left gets its answer", async () => {
      const { unmount } = await renderLive(3, 1, 2, 3);
      const start = () => userEvent.click(screen.getByRole("button", { name: "New terminal" }));
      await start();
      await refuse(0, "refused", failure("The shell is missing."));
      await start();
      unmount();
      await comeBack();
      await retry(1);
      await refuse(2, "refused", failure("The shell is missing."));
      await accept(1, 4);
      await userEvent.click(tab(3));
      await moveFirstSeparator();
      expect(savedPanes()).toEqual(["session-1", "session-2", "session-3"]);
    });

    it("keeps the place of a Retry that runs in another window when a separator moves", async () => {
      await renderLive(3, 1, 2, 3);
      sessions = sessions.filter(({ id }) => id !== "session-1");
      act(() => void window.dispatchEvent(new Event("visibilitychange")));
      await waitFor(() => expect(panes()).toEqual(["Terminal 2", "Terminal 3"]));
      await moveFirstSeparator();
      expect(savedPanes()).toEqual(["session-1", "session-2", "session-3"]);
    });

    it.each(["To tab", "Close"])(
      "does not bring back a pane after %s when the user was away during the launch",
      async (action) => {
        const { unmount } = await renderLive(1);
        await choose(1, "Split right");
        await choose(1, "Split right");
        await accept(0, 2);
        unmount();
        await comeBack();
        if (action === "To tab") await choose(1, action);
        else await userEvent.click(screen.getByRole("button", { name: "Close Terminal 1" }));
        await accept(1, 3);
        expect(savedPanes()).toEqual(["session-2"]);
      },
    );

    it.each([
      { dead: "of a refused Retry", split: [2, 3] },
      { dead: "from an earlier visit", split: [9, 3] },
    ])(
      "starts a new split when a place $dead leaves one pane of the old one",
      async ({ split }) => {
        await renderLive(3, ...split);
        let launch = 0;
        if (split[0] === 2) {
          await retry(2);
          await refuse(launch++, "The server is busy");
        }
        await userEvent.click(tab(1));
        await choose(1, "Split right");
        await accept(launch, 4);
        expect(panes()).toEqual(["Terminal 1", "Terminal 4"]);
        expect(savedPanes()).toEqual(["session-1", "session-4"]);
      },
    );

    it("keeps the places of two pending Retries when the user splits another session", async () => {
      await renderLive(3, 2, 3);
      await retry(2);
      await retry(3);
      await choose(1, "Split right");
      await accept(2, 4);
      await accept(0, 5);
      await accept(1, 6);
      expect(panes()).toEqual(["Terminal 5", "Terminal 1", "Terminal 4", "Terminal 6"]);
    });

    it("keeps the place of a Retry that the failure panel can repeat when a separator moves", async () => {
      await renderLive(3, 1, 2, 3);
      await retry(1);
      await refuse(0, "refused", failure("The shell is missing."));
      await waitFor(() => expect(panes()).toEqual(["Terminal 2", "Terminal 3"]));
      await moveFirstSeparator();
      await userEvent.click(screen.getByRole("button", { name: "Retry" }));
      await accept(1, 4);
      expect(panes()).toEqual(["Terminal 4", "Terminal 2", "Terminal 3"]);
    });

    it("gives a new session one pane when the user opened its tab before the answer", async () => {
      await renderLive(2, 1, 2);
      await choose(1, "Split right");
      sessions = [...sessions, session(3)];
      act(() => void window.dispatchEvent(new Event("visibilitychange")));
      await screen.findByRole("button", { name: "Close Terminal 3" });
      await userEvent.click(tab(3));
      await act(async () => answers[0]({ sessionId: "session-3" }));
      expect(savedPanes().sort()).toEqual(["session-1", "session-2", "session-3"]);
    });

    it("says in a toast that a launch was refused after the user left the bench", async () => {
      const { unmount } = await renderLive(1);
      await userEvent.click(screen.getByRole("button", { name: "New terminal" }));
      unmount();
      await refuse(0, "refused", failure("The shell is missing."));
      await waitFor(() => expect(addToast.mock.calls).toEqual([["The shell is missing."]]));
    });

    it("keeps the pane of a session that is not in the list yet when a separator moves", async () => {
      // Another window has just opened session 9.
      await renderLive(2, 1, 9, 2);
      await waitFor(() => expect(panes()).toEqual(["Terminal 1", "Terminal 2"]));
      await moveFirstSeparator();
      expect(savedPanes()).toEqual(["session-1", "session-9", "session-2"]);
    });

    it("leaves no place in the saved split for a session that the user closes", async () => {
      await renderLive(3, 1, 2, 3);
      await userEvent.click(screen.getByRole("button", { name: "Close Terminal 2" }));
      expect(savedPanes()).toEqual(["session-1", "session-3"]);
    });

    it.each(["here", "in another window"])(
      "goes back to the pane in use last when the session that shows alone is closed %s",
      async (where) => {
        await renderLive(3, 2, 3);
        await userEvent.click(input(3));
        await userEvent.click(screen.getByRole("button", { name: "New terminal" }));
        await accept(0, 4);
        expect(panes()).toEqual(["Terminal 4"]);

        if (where === "here") {
          await userEvent.click(screen.getByRole("button", { name: "Close Terminal 4" }));
        } else {
          sessions = sessions.filter(({ id }) => id !== "session-4");
          // The list is read again when the page gets the focus.
          act(() => void window.dispatchEvent(new Event("visibilitychange")));
        }
        await waitFor(() => expect(panes()).toEqual(["Terminal 2", "Terminal 3"]));
        await userEvent.click(screen.getByRole("button", { name: "Inject jig" }));
        await userEvent.click(screen.getByRole("menuitem", { name: "Feature Dev" }));
        expect(mockInjectMutate).toHaveBeenLastCalledWith(
          expect.objectContaining({ sessionId: "session-3" }),
        );
      },
    );
  });
});
