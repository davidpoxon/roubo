import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import type { AgentPluginState } from "@roubo/shared";
import userEvent from "@testing-library/user-event";
import { axe } from "vitest-axe";
import { expectNoAxeFindings } from "../../../test/axe";

vi.mock("../../../hooks/useAgentPlugins");
// AgentsTab mounts the one-time upgrade notice, which reads settings. Stub the
// hook so these tests need no QueryClientProvider; the notice has its own suite.
vi.mock("../../../hooks/useSettings", () => ({
  useSettings: () => ({ settings: undefined, isLoading: false, updateSettings: vi.fn() }),
}));

import {
  useAgentPlugins as _useAgentPlugins,
  useSaveAgentConfig as _useSaveAgentConfig,
} from "../../../hooks/useAgentPlugins";
import AgentsTab from "./AgentsTab";

const mockedList = vi.mocked(_useAgentPlugins);
const mockedSave = vi.mocked(_useSaveAgentConfig);

const CLAUDE: AgentPluginState = {
  id: "claude-code",
  name: "Claude Code",
  version: "1.2.0",
  configSchema: {
    type: "object",
    properties: {
      model: { type: "string", title: "Model", enum: ["sonnet", "opus"] },
      permissionMode: { type: "string", title: "Mode", enum: ["default", "plan"] },
    },
  },
  config: {},
  unavailable: null,
};

const CODEX: AgentPluginState = {
  id: "codex-cli",
  name: "Codex CLI",
  version: "0.9.0",
  configSchema: {
    type: "object",
    properties: {
      reasoningEffort: { type: "string", title: "Reasoning effort", enum: ["low", "high"] },
      sandbox: { type: "string", title: "Sandbox", enum: ["read-only", "workspace-write"] },
    },
  },
  config: {},
  unavailable: null,
};

function listResult(agents: AgentPluginState[]) {
  return {
    data: { agents },
    isLoading: false,
    error: null,
  } as unknown as ReturnType<typeof _useAgentPlugins>;
}

beforeEach(() => {
  mockedSave.mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
  } as unknown as ReturnType<typeof _useSaveAgentConfig>);
});

describe("AgentsTab", () => {
  it("renders a usable empty state pointing at the marketplace with zero agents (AP-TC-012)", () => {
    mockedList.mockReturnValue(listResult([]));
    render(<AgentsTab />);

    expect(screen.getByTestId("agents-empty-state")).toBeInTheDocument();
    expect(screen.getByText("No agent plugins installed yet.")).toBeInTheDocument();
    expect(screen.getByText("Marketplace")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("renders one card per installed agent plugin", () => {
    mockedList.mockReturnValue(listResult([CLAUDE, CODEX]));
    render(<AgentsTab />);

    expect(screen.getByTestId("agent-plugin-card-claude-code")).toBeInTheDocument();
    expect(screen.getByTestId("agent-plugin-card-codex-cli")).toBeInTheDocument();
    expect(screen.queryByTestId("agents-empty-state")).not.toBeInTheDocument();
  });

  it("drives each card's form from that plugin's own schema (AP-TC-004)", () => {
    mockedList.mockReturnValue(listResult([CLAUDE, CODEX]));
    render(<AgentsTab />);

    const claude = within(screen.getByTestId("agent-plugin-card-claude-code"));
    expect(claude.getByText("Model")).toBeInTheDocument();
    expect(claude.getByText("Mode")).toBeInTheDocument();
    expect(claude.queryByText("Reasoning effort")).not.toBeInTheDocument();

    const codex = within(screen.getByTestId("agent-plugin-card-codex-cli"));
    expect(codex.getByText("Reasoning effort")).toBeInTheDocument();
    expect(codex.getByText("Sandbox")).toBeInTheDocument();
    expect(codex.queryByText("Model")).not.toBeInTheDocument();
  });

  it("gives every plugin its own independent form, at six installed agents (AP-TC-015)", () => {
    const many = Array.from({ length: 6 }, (_, i) => ({
      ...CLAUDE,
      id: `agent-${i}`,
      name: `Agent ${i}`,
      configSchema: {
        type: "object",
        properties: { [`field${i}`]: { type: "string", title: `Field ${i}` } },
      },
    }));
    mockedList.mockReturnValue(listResult(many));
    render(<AgentsTab />);

    for (let i = 0; i < 6; i++) {
      const card = within(screen.getByTestId(`agent-plugin-card-agent-${i}`));
      expect(card.getByText(`Field ${i}`)).toBeInTheDocument();
      expect(card.getByTestId(`agent-config-form-agent-${i}`)).toBeInTheDocument();
    }
    expect(screen.getAllByTestId(/^agent-config-form-/)).toHaveLength(6);
  });

  it("keeps an unavailable agent visible with its blocker named", () => {
    mockedList.mockReturnValue(
      listResult([
        {
          ...CLAUDE,
          unavailable: { reason: "not-consented", message: "Acknowledge its permissions first." },
        },
      ]),
    );
    render(<AgentsTab />);

    expect(screen.getByTestId("agent-unavailable-claude-code")).toHaveTextContent(
      "Acknowledge its permissions first.",
    );
  });

  it("surfaces a load failure as an alert", () => {
    mockedList.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new Error("boom"),
    } as unknown as ReturnType<typeof _useAgentPlugins>);
    render(<AgentsTab />);

    expect(screen.getByRole("alert")).toHaveTextContent("Failed to load agents: boom");
  });
});

// AP-NFR-004: zero serious axe violations on the AI Agents settings screen,
// in both of its states (the zero-plugin empty state and a populated list of
// schema-driven config forms).
describe("AgentsTab: axe-core", () => {
  const AGENTS: AgentPluginState[] = [
    {
      id: "claude-code",
      name: "Claude Code",
      version: "1.2.0",
      description: "Anthropic's terminal coding agent.",
      configSchema: {
        type: "object",
        properties: {
          model: { type: "string", title: "Model", enum: ["sonnet", "opus"] },
          maxTurns: { type: "integer", title: "Max turns" },
          verbose: { type: "boolean", title: "Verbose" },
          note: { type: "string", title: "Note" },
        },
      },
      config: { model: "opus" },
      unavailable: null,
    },
    {
      id: "codex-cli",
      name: "Codex CLI",
      version: "0.9.0",
      configSchema: {
        type: "object",
        properties: { sandbox: { type: "string", title: "Sandbox", enum: ["read-only", "write"] } },
      },
      config: {},
      unavailable: { reason: "not-consented", message: "Acknowledge its permissions first." },
    },
  ];

  beforeEach(() => {
    mockedSave.mockReturnValue({ mutate: vi.fn(), isPending: false } as unknown as ReturnType<
      typeof _useSaveAgentConfig
    >);
  });

  it("has no axe violations with agents installed", async () => {
    mockedList.mockReturnValue(listResult(AGENTS));
    const { container } = render(<AgentsTab />);
    expectNoAxeFindings(await axe(container));
  });

  it("has no axe violations in the zero-plugin empty state", async () => {
    mockedList.mockReturnValue(listResult([]));
    const { container } = render(<AgentsTab />);
    expectNoAxeFindings(await axe(container));
  });

  // AP-TC-127 S001-O01: the card's Configure/Hide control is a disclosure, so
  // its state and its target have to be programmatic. Drawn as a chevron alone,
  // a screen reader hears "Hide" with no notion that anything collapses
  // (WCAG 4.1.2).
  it("exposes the config disclosure's state and the panel it controls", async () => {
    const user = userEvent.setup();
    mockedList.mockReturnValue(listResult(AGENTS));
    render(<AgentsTab />);

    const toggle = screen.getByTestId("agent-configure-claude-code");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const panelId = toggle.getAttribute("aria-controls");
    expect(panelId).toBe("agent-config-panel-claude-code");
    expect(document.getElementById(panelId ?? "")).not.toBeNull();

    await user.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(panelId ?? "")).toBeNull();
  });

  it("has no axe violations with every card's config form collapsed", async () => {
    const user = userEvent.setup();
    mockedList.mockReturnValue(listResult(AGENTS));
    const { container } = render(<AgentsTab />);

    for (const agent of AGENTS) {
      await user.click(screen.getByTestId(`agent-configure-${agent.id}`));
    }

    expectNoAxeFindings(await axe(container));
  });

  it("reaches each card's disclosure by keyboard and toggles it with Enter", async () => {
    const user = userEvent.setup();
    mockedList.mockReturnValue(listResult(AGENTS));
    render(<AgentsTab />);

    const toggle = screen.getByTestId("agent-configure-claude-code");
    await user.tab();
    expect(document.activeElement).toBe(toggle);

    await user.keyboard("{Enter}");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    await user.keyboard("{Enter}");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });
});
