import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act, fireEvent } from "@testing-library/react";
import type { ProjectAgentState, ResolvedAgentPreset } from "@roubo/shared";
import LaunchOverridesDialog from "./LaunchOverridesDialog";
import { resolveLaunchTarget, type LaunchTarget } from "./settings/agents/agent-launchability";
import {
  PROBE_FAILED_PLACEHOLDER,
  PROBE_LOADING_PLACEHOLDER,
  PROBE_LOADING_TEXT,
  probeFailureCopy,
} from "./probe-state-copy";
import userEvent from "@testing-library/user-event";
import { axe } from "vitest-axe";
import { expectNoAxeFindings } from "../test/axe";

// The per-launch override dialog (AP-TC-029, AP-TC-034, AP-TC-046, #1072),
// including its preset picker (#1085).
//
// The preset targets are resolved through the real `resolveLaunchTarget`, the
// same function the launch menu is handed, so a case here cannot pass against a
// resolution the menu would disagree with.

const CLAUDE: ProjectAgentState = {
  id: "claude-code",
  name: "Claude Code",
  configSchema: {
    properties: {
      model: { enum: ["opus", "sonnet", "haiku"] },
      effort: { enum: ["high", "xhigh", "max"] },
      mode: { enum: ["plan", "auto"] },
    },
  },
  appDefaults: { model: "opus", effort: "high", mode: "plan" },
  overrides: { model: "sonnet" },
  effective: { model: "sonnet", effort: "high", mode: "plan" },
  unavailable: null,
  misconfigured: null,
};

const CODEX: ProjectAgentState = {
  id: "codex-cli",
  name: "Codex CLI",
  configSchema: { properties: { model: { enum: ["gpt-5.2-codex"] } } },
  appDefaults: { model: "gpt-5.2-codex" },
  overrides: {},
  effective: { model: "gpt-5.2-codex" },
  unavailable: null,
  misconfigured: null,
};

const UNCONFIGURED: ProjectAgentState = {
  ...CODEX,
  misconfigured: { message: "apiKey: must have required property 'apiKey'" },
};

/**
 * `CLAUDE`'s model choices, spelled the way the shipping claude-code manifest
 * spells them: a `oneOf` of `{ const, title }` branches, so each choice carries
 * its own display title. `agent-params.test.ts` covers the helper's reading of
 * both spellings; this fixture is what proves the DIALOG renders the titled one
 * and still launches the const.
 */
const CLAUDE_TITLED: ProjectAgentState = {
  ...CLAUDE,
  configSchema: {
    properties: {
      model: {
        oneOf: [
          { const: "opus", title: "Opus" },
          { const: "sonnet", title: "Sonnet" },
          { const: "haiku", title: "Haiku" },
        ],
      },
    },
  },
};

/** A preset bound to Claude Code that contributes the third layer. */
const MAX_EFFORT_PRESET: ResolvedAgentPreset = {
  id: "at-deep",
  name: "Deep work",
  icon: "bot",
  source: "app",
  agent: "claude-code",
  bindsDefaultAgent: false,
  agentPluginId: "claude-code",
  resolvedAgentName: "Claude Code",
  params: { effort: "max" },
};

/** A named preset bound to the other agent, so switching preset switches agent. */
const CODEX_PRESET: ResolvedAgentPreset = {
  id: "at-codex",
  name: "Codex sweep",
  icon: "bot",
  source: "app",
  agent: "codex-cli",
  bindsDefaultAgent: false,
  agentPluginId: "codex-cli",
  resolvedAgentName: "Codex CLI",
  params: { model: "gpt-5.2-codex" },
};

/** The built-in shape: binds the default agent, overrides nothing, so a jig's own binding may redirect it. */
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

const onCancel = vi.fn();
const onLaunch = vi.fn();

function open({
  agents = [CLAUDE, CODEX],
  presets = [],
  initialPresetId = null,
  jigAgent,
}: {
  agents?: ProjectAgentState[];
  presets?: ResolvedAgentPreset[];
  initialPresetId?: string | null;
  /** The agent bound by the jig this launch would carry, if any. */
  jigAgent?: ProjectAgentState;
} = {}) {
  const resolveTarget = (preset: ResolvedAgentPreset): LaunchTarget =>
    resolveLaunchTarget(preset, agents, jigAgent);
  return render(
    <LaunchOverridesDialog
      isOpen
      agents={agents}
      presets={presets}
      resolveTarget={resolveTarget}
      initialPresetId={initialPresetId}
      onCancel={onCancel}
      onLaunch={onLaunch}
    />,
  );
}

function presetOptions(): HTMLOptionElement[] {
  return Array.from(screen.getByLabelText("Preset").querySelectorAll("option"));
}

function setField(key: string, value: string) {
  act(() => {
    fireEvent.change(screen.getByLabelText(new RegExp(`^${key}$`, "i")), { target: { value } });
  });
}

function traceText(): string {
  return screen.getByTestId("launch-overrides-resolution").textContent ?? "";
}

describe("LaunchOverridesDialog", () => {
  beforeEach(() => {
    onCancel.mockClear();
    onLaunch.mockClear();
  });

  it("says the launch is one-off and saves nothing", () => {
    open();
    expect(screen.getByText("One session only. Nothing is saved.")).toBeTruthy();
  });

  it("offers only agents that can actually launch", () => {
    open({ agents: [CLAUDE, UNCONFIGURED] });

    const options = Array.from(screen.getByLabelText("Agent").querySelectorAll("option")).map(
      (option) => option.textContent,
    );
    expect(options).toEqual(["Claude Code"]);
  });

  // The whole of AP-TC-029 in one test, so the case maps to a single suite
  // entry that covers both of its observations. The narrower tests below walk
  // the same ground a step at a time and are deliberately not tagged with this
  // case's id: a case carrying more than one id-tagged test can never be
  // corroborated from a JUnit report (#1097).
  it("re-reads the selected agent's parameters, then traces this-launch edits over the layers beneath (AP-TC-029)", () => {
    open();

    // S001-O01: Claude Code declares three enums, so all three fields are
    // selects. Codex declares only `model`, so switching agent re-reads the
    // field set from the newly selected agent rather than keeping the old one.
    expect(screen.getByLabelText("Model").tagName).toBe("SELECT");
    expect(screen.getByLabelText("Effort").tagName).toBe("SELECT");

    setField("Agent", "codex-cli");

    expect(
      Array.from(screen.getByLabelText("Model").querySelectorAll("option")).map(
        (option) => option.textContent,
      ),
    ).toEqual(["inherit", "gpt-5.2-codex"]);
    expect(screen.getByLabelText("Effort").tagName).toBe("INPUT");
    expect(traceText()).toContain("model=gpt-5.2-codex");

    // S002-O01: back on Claude Code, adjusting Model, Effort and Mode puts each
    // value on the this-launch line and supersedes the layers beneath it.
    setField("Agent", "claude-code");
    setField("Model", "haiku");
    setField("Effort", "max");
    setField("Mode", "auto");

    const perLaunch = screen.getByTestId("resolution-layer-perLaunch");
    expect(perLaunch.textContent).toContain("this launch");
    expect(perLaunch.textContent).toContain("model=haiku");
    expect(perLaunch.textContent).toContain("effort=max");
    expect(perLaunch.textContent).toContain("mode=auto");
    expect(screen.getByTestId("resolution-app-model").dataset.superseded).toBe("true");
    expect(screen.getByTestId("resolution-project-model").dataset.superseded).toBe("true");
  });

  // AP-TC-029 S001-O01 broken out step-by-step; deliberately not id-tagged (#1097).
  it("re-reads the newly selected agent's parameters", () => {
    open();

    // Claude Code declares three enums, so all three fields are selects.
    expect(screen.getByLabelText("Model").tagName).toBe("SELECT");
    expect(screen.getByLabelText("Effort").tagName).toBe("SELECT");

    setField("Agent", "codex-cli");

    // Codex declares only `model`, so Effort and Mode fall back to free text and
    // Model offers Codex's values rather than Claude's.
    const model = screen.getByLabelText("Model");
    expect(Array.from(model.querySelectorAll("option")).map((o) => o.textContent)).toEqual([
      "inherit",
      "gpt-5.2-codex",
    ]);
    expect(screen.getByLabelText("Effort").tagName).toBe("INPUT");
    expect(traceText()).toContain("model=gpt-5.2-codex");
  });

  it("drops draft values the newly selected agent does not declare", () => {
    open();

    setField("Model", "haiku");
    setField("Effort", "max");

    // Codex declares no `haiku`, so carrying it over would render a Model
    // control showing a value absent from its own options while the launch
    // still shipped it. Effort is free text on Codex, so nothing invalidates it
    // and the user's choice survives the switch.
    setField("Agent", "codex-cli");

    expect((screen.getByLabelText("Model") as HTMLSelectElement).value).toBe("");
    expect((screen.getByLabelText("Effort") as HTMLInputElement).value).toBe("max");
    expect(screen.getByTestId("resolution-layer-perLaunch").textContent).not.toContain("haiku");

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: /Launch session/ }));
    });

    expect(onLaunch).toHaveBeenCalledWith({
      agentPluginId: "codex-cli",
      agentName: "Codex CLI",
      perLaunchOverrides: { effort: "max" },
    });
  });

  // The override surfaces read a `oneOf` schema as a closed set, so this dialog
  // offers the manifest's titles. What it LAUNCHES has to stay the const: a
  // payload carrying "Opus" would not match anything the agent's schema
  // declares.
  it("offers a oneOf schema's titles while launching its consts", () => {
    open({ agents: [CLAUDE_TITLED, CODEX] });

    const model = screen.getByLabelText("Model");
    expect(
      Array.from(model.querySelectorAll("option")).map((option) => [
        option.value,
        option.textContent,
      ]),
    ).toEqual([
      ["", "inherit"],
      ["opus", "Opus"],
      ["sonnet", "Sonnet"],
      ["haiku", "Haiku"],
    ]);

    setField("Model", "haiku");
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: /Launch session/ }));
    });

    expect(onLaunch).toHaveBeenCalledWith({
      agentPluginId: "claude-code",
      agentName: "Claude Code",
      perLaunchOverrides: { model: "haiku" },
    });
  });

  // AP-TC-029 S002 broken out step-by-step; deliberately not id-tagged (#1097).
  it("updates the trace live as fields change, emphasising this-launch values (AP-TC-046)", () => {
    open();

    // Before any edit the this-launch line contributes nothing.
    expect(screen.getByTestId("resolution-layer-perLaunch").textContent).toContain("nothing");

    setField("Model", "haiku");
    setField("Effort", "max");
    setField("Mode", "auto");

    const perLaunch = screen.getByTestId("resolution-layer-perLaunch");
    expect(perLaunch.textContent).toContain("model=haiku");
    expect(perLaunch.textContent).toContain("effort=max");
    expect(perLaunch.textContent).toContain("mode=auto");

    // The this-launch values are accent-emphasised; the layers they supersede
    // are dimmed and struck through (AP-TC-046 S001-O02).
    expect(screen.getByTestId("resolution-perLaunch-model").className).toContain(
      "text-accent-text",
    );
    expect(screen.getByTestId("resolution-app-model").dataset.superseded).toBe("true");
    expect(screen.getByTestId("resolution-project-model").dataset.superseded).toBe("true");
  });

  it("lists an app-default line, a project line and a this-launch line (AP-TC-046 S001-O01)", () => {
    open();

    expect(screen.getByTestId("resolution-layer-app").textContent).toContain("app default");
    expect(screen.getByTestId("resolution-layer-project").textContent).toContain("project");
    expect(screen.getByTestId("resolution-layer-perLaunch").textContent).toContain("this launch");
    // No preset contributes here, so the panel stays at three lines.
    expect(screen.queryByTestId("resolution-layer-preset")).toBeNull();
  });

  it("shows the preset layer only while the selected agent is the one it binds", () => {
    open({ presets: [MAX_EFFORT_PRESET], initialPresetId: MAX_EFFORT_PRESET.id });

    expect(screen.getByTestId("resolution-layer-preset").textContent).toContain("effort=max");

    setField("Agent", "codex-cli");
    expect(screen.queryByTestId("resolution-layer-preset")).toBeNull();
  });

  it("launches the draft as the top layer and leaves untouched fields out", () => {
    open({ presets: [MAX_EFFORT_PRESET], initialPresetId: MAX_EFFORT_PRESET.id });

    setField("Mode", "auto");
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: /Launch session/ }));
    });

    expect(onLaunch).toHaveBeenCalledWith({
      agentPluginId: "claude-code",
      agentName: "Claude Code",
      // Model and Effort were left on inherit, so they are absent rather than
      // sent as empty strings (AP-TC-036 S001-O03).
      perLaunchOverrides: { mode: "auto" },
      presetOverrides: { effort: "max" },
    });
  });

  // #1085: the dialog picks which preset feeds layer three, rather than
  // being pinned to the one preset the caller happened to pass.
  it("opens on the preset it was given and names it on the preset line", () => {
    open({ presets: [MAX_EFFORT_PRESET, CODEX_PRESET], initialPresetId: MAX_EFFORT_PRESET.id });

    expect((screen.getByLabelText("Preset") as HTMLSelectElement).value).toBe("at-deep");
    expect(screen.getByTestId("resolution-layer-preset").textContent).toContain(
      "preset: Deep work",
    );
  });

  it("switches the agent and re-bases the draft when the preset changes", () => {
    open({ presets: [MAX_EFFORT_PRESET, CODEX_PRESET], initialPresetId: MAX_EFFORT_PRESET.id });

    setField("Model", "haiku");
    setField("Effort", "max");

    setField("Preset", "at-codex");

    // The preset resolves to Codex, so the agent follows it and the fields are
    // re-based on Codex's schema exactly as an agent switch re-bases them:
    // `haiku` is not a Codex model, while Effort is free text there and survives.
    expect((screen.getByLabelText("Agent") as HTMLSelectElement).value).toBe("codex-cli");
    expect((screen.getByLabelText("Model") as HTMLSelectElement).value).toBe("");
    expect((screen.getByLabelText("Effort") as HTMLInputElement).value).toBe("max");

    const presetLayer = screen.getByTestId("resolution-layer-preset");
    expect(presetLayer.textContent).toContain("preset: Codex sweep");
    expect(presetLayer.textContent).toContain("model=gpt-5.2-codex");

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: /Launch session/ }));
    });

    expect(onLaunch).toHaveBeenCalledWith({
      agentPluginId: "codex-cli",
      agentName: "Codex CLI",
      perLaunchOverrides: { effort: "max" },
      presetOverrides: { model: "gpt-5.2-codex" },
    });
  });

  it("follows the agent a jig binding redirects the preset to", () => {
    // The bare built-in binds the default agent and overrides nothing, so the
    // jig's own binding wins, exactly as it does from the launch menu.
    open({ presets: [DEFAULT_PRESET], jigAgent: CODEX });

    setField("Preset", "__builtin_agent__");

    expect((screen.getByLabelText("Agent") as HTMLSelectElement).value).toBe("codex-cli");
    // It overrides nothing, so layer three still contributes no field.
    expect(screen.queryByTestId("resolution-layer-preset")).toBeNull();
  });

  it("leaves a preset whose agent cannot launch unselectable, carrying the reason", () => {
    open({
      agents: [CLAUDE, UNCONFIGURED],
      presets: [MAX_EFFORT_PRESET, CODEX_PRESET],
      initialPresetId: CODEX_PRESET.id,
    });

    const blocked = presetOptions().find((option) => option.value === "at-codex");
    expect(blocked?.disabled).toBe(true);
    // Disabled rather than dropped, so the fix stays discoverable (AP-TC-038).
    expect(blocked?.textContent).toContain("apiKey: must have required property 'apiKey'");
    expect(presetOptions().find((option) => option.value === "at-deep")?.disabled).toBe(false);

    // Opening on a blocked preset falls back to no preset rather than adopting
    // params the launch could never honour.
    expect((screen.getByLabelText("Preset") as HTMLSelectElement).value).toBe("");
    expect(screen.queryByTestId("resolution-layer-preset")).toBeNull();
  });

  it("keeps a no-preset launch reachable", () => {
    open({ presets: [MAX_EFFORT_PRESET], initialPresetId: MAX_EFFORT_PRESET.id });

    expect(presetOptions()[0].textContent).toBe("No preset");

    setField("Preset", "");

    expect(screen.queryByTestId("resolution-layer-preset")).toBeNull();

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: /Launch session/ }));
    });

    expect(onLaunch).toHaveBeenCalledWith({
      agentPluginId: "claude-code",
      agentName: "Claude Code",
      perLaunchOverrides: {},
    });
  });

  it("cancels without launching and without reporting a saved change (AP-TC-034 S001)", () => {
    open();

    setField("Model", "haiku");
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    });

    expect(onLaunch).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("never mutates the agent state it was handed (AP-TC-034 S003)", () => {
    const agents = [structuredClone(CLAUDE)];
    open({ agents });

    setField("Model", "haiku");
    setField("Effort", "max");
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: /Launch session/ }));
    });

    expect(agents[0].appDefaults).toEqual({ model: "opus", effort: "high", mode: "plan" });
    expect(agents[0].overrides).toEqual({ model: "sonnet" });
  });
});

// #1365: a probe-bound field whose choices are still loading, or could not be
// read, must not fall back to free text here. It shows the same state the AI
// Agents screen shows (APCC-FR-003, APCC-TC-016).
describe("LaunchOverridesDialog: choice-probe states (#1365)", () => {
  const CURSOR: ProjectAgentState = {
    id: "cursor-cli",
    name: "Cursor CLI",
    // A plain string on purpose, as the Cursor manifest declares it: the choices
    // only arrive through the probe.
    configSchema: { properties: { model: { type: "string" }, mode: { enum: ["plan", "ask"] } } },
    appDefaults: {},
    overrides: {},
    effective: {},
    unavailable: null,
    misconfigured: null,
    choiceProbes: { model: { state: "loading" } },
  };

  beforeEach(() => {
    onCancel.mockClear();
    onLaunch.mockClear();
  });

  it("shows a loading probe's status on a read-only control instead of a free-text box", () => {
    open({ agents: [CURSOR] });

    const model = screen.getByLabelText("Model") as HTMLInputElement;
    expect(model).toHaveAttribute("readonly");
    expect(model).toHaveAttribute("aria-disabled", "true");
    expect(model.value).toBe(PROBE_LOADING_PLACEHOLDER);
    const status = screen.getByTestId("launch-overrides-model-probe-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent(PROBE_LOADING_TEXT);
    expect(model.getAttribute("aria-describedby")).toBe(status.id);
    // The field the probe does not bind is untouched.
    expect((screen.getByLabelText("Mode") as HTMLSelectElement).tagName).toBe("SELECT");
  });

  it("shows a failed probe's cause and remedy, announced through the same status region", () => {
    const { rerender } = open({ agents: [CURSOR] });
    const status = screen.getByTestId("launch-overrides-model-probe-status");

    const failed: ProjectAgentState = {
      ...CURSOR,
      choiceProbes: {
        model: { state: "failed", cause: "command-not-found", reason: "agent not on PATH" },
      },
    };
    rerender(
      <LaunchOverridesDialog
        isOpen
        agents={[failed]}
        presets={[]}
        resolveTarget={(preset) => resolveLaunchTarget(preset, [failed], undefined)}
        initialPresetId={null}
        onCancel={onCancel}
        onLaunch={onLaunch}
      />,
    );

    const copy = probeFailureCopy("command-not-found", "agent not on PATH");
    const after = screen.getByTestId("launch-overrides-model-probe-status");
    expect(after).toBe(status);
    expect(after).toHaveTextContent(copy.cause);
    expect(after).toHaveTextContent(copy.remedy);
    expect((screen.getByLabelText("Model") as HTMLInputElement).value).toBe(
      PROBE_FAILED_PLACEHOLDER,
    );
  });

  it("drops a value the newly selected agent can only hold behind a pending probe", () => {
    open({ agents: [CODEX, CURSOR] });

    setField("Model", "gpt-5.2-codex");
    setField("Agent", "cursor-cli");

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: /Launch session/ }));
    });

    // The control can no longer show the value, so it must not launch either.
    expect(onLaunch).toHaveBeenCalledWith({
      agentPluginId: "cursor-cli",
      agentName: "Cursor CLI",
      perLaunchOverrides: {},
    });
  });

  it("does not launch a picked value once a re-read puts its probe back to pending", () => {
    const resolved: ProjectAgentState = {
      ...CURSOR,
      configSchema: {
        properties: { model: { type: "string", oneOf: [{ const: "gpt-5", title: "GPT-5" }] } },
      },
      choiceProbes: { model: { state: "resolved" } },
    };
    const { rerender } = open({ agents: [resolved] });
    setField("Model", "gpt-5");

    // The list is re-read while the dialog is open and the cached result has
    // expired, so the probe is loading again.
    rerender(
      <LaunchOverridesDialog
        isOpen
        agents={[CURSOR]}
        presets={[]}
        resolveTarget={(preset) => resolveLaunchTarget(preset, [CURSOR], undefined)}
        initialPresetId={null}
        onCancel={onCancel}
        onLaunch={onLaunch}
      />,
    );
    expect(screen.getByTestId("resolution-layer-perLaunch").textContent).not.toContain("gpt-5");
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: /Launch session/ }));
    });

    expect(onLaunch).toHaveBeenCalledWith({
      agentPluginId: "cursor-cli",
      agentName: "Cursor CLI",
      perLaunchOverrides: {},
    });
  });

  it("renders a resolved probe's choices through the ordinary select", () => {
    open({
      agents: [
        {
          ...CURSOR,
          configSchema: {
            properties: { model: { type: "string", oneOf: [{ const: "gpt-5", title: "GPT-5" }] } },
          },
          choiceProbes: { model: { state: "resolved" } },
        },
      ],
    });

    expect((screen.getByLabelText("Model") as HTMLSelectElement).tagName).toBe("SELECT");
    expect(screen.queryByTestId("launch-overrides-model-probe-status")).toBeNull();
  });
});

// AP-NFR-005: zero serious axe violations on the per-launch override dialog, in
// both the states the user can encounter (a fresh open, and after the draft has
// been filled in so the Resolution panel carries superseded and emphasised
// values). The modality semantics are asserted alongside, since React Aria omits
// `aria-modal` and the dialog stamps it through a ref (see lib/aria-modal.ts).
describe("LaunchOverridesDialog: accessibility", () => {
  /** Lists no choices for `effort`, so the dialog also holds a free-text field. */
  const CLAUDE_FREE_EFFORT: ProjectAgentState = {
    ...CLAUDE,
    configSchema: {
      properties: {
        model: { enum: ["opus", "sonnet", "haiku"] },
        mode: { enum: ["plan", "auto"] },
      },
    },
  };

  /** A selectable preset, so the preset picker (#1085) is part of the scan. */
  const PRESET: ResolvedAgentPreset = {
    id: "at-deep",
    name: "Deep work",
    icon: "bot",
    source: "app",
    agent: "claude-code",
    bindsDefaultAgent: false,
    agentPluginId: "claude-code",
    resolvedAgentName: "Claude Code",
    params: { mode: "plan" },
  };

  function openPreset(onLaunch: () => void = vi.fn()) {
    return render(
      <LaunchOverridesDialog
        isOpen
        agents={[CLAUDE_FREE_EFFORT]}
        presets={[PRESET]}
        resolveTarget={(preset) => resolveLaunchTarget(preset, [CLAUDE_FREE_EFFORT], undefined)}
        initialPresetId={PRESET.id}
        onCancel={vi.fn()}
        onLaunch={onLaunch}
      />,
    );
  }

  describe("LaunchOverridesDialog: axe-core (AP-NFR-005)", () => {
    it("has no axe violations on open", async () => {
      // React Aria's Modal portals outside the render container; scan the whole
      // document body so the dialog markup is included.
      const { baseElement } = openPreset();
      expectNoAxeFindings(await axe(baseElement));
    });

    it("has no axe violations with a filled-in draft", async () => {
      const { baseElement } = openPreset();

      act(() => {
        fireEvent.change(screen.getByLabelText("Model"), { target: { value: "haiku" } });
      });
      act(() => {
        fireEvent.change(screen.getByLabelText("Effort"), { target: { value: "max" } });
      });

      expectNoAxeFindings(await axe(baseElement));
    });

    // #1365: a probe-bound field shows a read-only control and a status line
    // instead of free text while its choices load or after they failed.
    it("has no axe violations with loading and failed choice probes", async () => {
      const probed: ProjectAgentState = {
        ...CLAUDE,
        configSchema: { properties: { model: { type: "string" }, effort: { type: "string" } } },
        choiceProbes: {
          model: { state: "failed", cause: "timeout" },
          effort: { state: "loading" },
        },
      };
      const { baseElement } = render(
        <LaunchOverridesDialog
          isOpen
          agents={[probed]}
          presets={[]}
          resolveTarget={(preset) => resolveLaunchTarget(preset, [probed], undefined)}
          initialPresetId={null}
          onCancel={vi.fn()}
          onLaunch={vi.fn()}
        />,
      );
      expectNoAxeFindings(await axe(baseElement));
    });

    it("keeps a pending probe-bound field in the tab order (APCC-TC-023)", async () => {
      const user = userEvent.setup();
      const probed: ProjectAgentState = {
        ...CLAUDE,
        configSchema: { properties: { model: { type: "string" } } },
        choiceProbes: { model: { state: "loading" } },
      };
      render(
        <LaunchOverridesDialog
          isOpen
          agents={[probed]}
          presets={[]}
          resolveTarget={(preset) => resolveLaunchTarget(preset, [probed], undefined)}
          initialPresetId={null}
          onCancel={vi.fn()}
          onLaunch={vi.fn()}
        />,
      );

      const model = screen.getByLabelText("Model");
      await user.tab();
      await user.tab();
      await user.tab();
      expect(document.activeElement).toBe(model);
      // Typing into it changes nothing: there is no free-text entry.
      await user.keyboard("gpt-5");
      expect((model as HTMLInputElement).value).not.toContain("gpt-5");
      expect(screen.getByRole("status")).toHaveAttribute(
        "id",
        model.getAttribute("aria-describedby"),
      );
    });

    it("carries modal semantics and a title, and traps focus inside the dialog", () => {
      // The dialog is rendered beside a focusable sibling on purpose. With the
      // dialog alone, "everything focusable is inside it" holds trivially and
      // would still pass with the modal wrapper removed, so the trap assertion
      // needs something outside the dialog that it could otherwise escape to.
      render(
        <>
          <button>Outside</button>
          <LaunchOverridesDialog
            isOpen
            agents={[CLAUDE_FREE_EFFORT]}
            presets={[PRESET]}
            resolveTarget={(preset) => resolveLaunchTarget(preset, [CLAUDE_FREE_EFFORT], undefined)}
            initialPresetId={PRESET.id}
            onCancel={vi.fn()}
            onLaunch={vi.fn()}
          />
        </>,
      );

      const dialog = screen.getByRole("dialog");
      expect(dialog.getAttribute("aria-modal")).toBe("true");
      // The title is the dialog's accessible name, via RAC's `slot="title"`.
      expect(screen.getByRole("dialog", { name: "Launch with overrides" })).toBe(dialog);

      // React Aria hides the rest of the document behind the modal, so the
      // sibling is both outside the dialog and unreachable while it is open.
      const outside = screen.getByText("Outside");
      expect(dialog.contains(outside)).toBe(false);
      expect(outside.closest("[aria-hidden='true'],[inert]")).not.toBeNull();
    });
  });

  describe("LaunchOverridesDialog: keyboard operation (AP-TC-053)", () => {
    it("tabs through every control and launches with the keyboard (S001-O01, S002-O01)", async () => {
      const user = userEvent.setup();
      const onLaunch = vi.fn();
      openPreset(onLaunch);

      // Preset, Agent, then the three param controls, then Cancel and Launch:
      // the whole dialog in tab order, each one named.
      const order = [
        screen.getByLabelText("Preset"),
        screen.getByLabelText("Agent"),
        screen.getByLabelText("Model"),
        screen.getByLabelText("Effort"),
        screen.getByLabelText("Mode"),
        screen.getByRole("button", { name: "Cancel" }),
        screen.getByRole("button", { name: "Launch session" }),
      ];

      for (const control of order) {
        await user.tab();
        expect(document.activeElement).toBe(control);
      }

      // Focus already sits on Launch session, so Enter finishes the flow without
      // a pointer ever being used.
      await user.keyboard("{Enter}");

      expect(onLaunch).toHaveBeenCalledWith(
        expect.objectContaining({ agentPluginId: "claude-code", agentName: "Claude Code" }),
      );
    });

    it("sets a param by keyboard alone and the trace follows (S001-O01)", async () => {
      const user = userEvent.setup();
      openPreset();

      await user.tab();
      await user.tab();
      await user.tab();
      expect(document.activeElement).toBe(screen.getByLabelText("Model"));
      await user.selectOptions(document.activeElement as HTMLSelectElement, "haiku");

      expect(screen.getByTestId("resolution-perLaunch-model").textContent).toBe("model=haiku");
    });

    it("exposes the Resolution trace as a named group (S001-O01)", () => {
      openPreset();

      // Anonymous divs would leave the trace lines unattributed; the caption has
      // to name the group that carries them.
      const panel = screen.getByRole("group", { name: "Resolution" });
      expect(panel).toBe(screen.getByTestId("launch-overrides-resolution"));
      expect(panel.textContent).toContain("app default");
      expect(panel.textContent).toContain("this launch");
    });
  });
});
