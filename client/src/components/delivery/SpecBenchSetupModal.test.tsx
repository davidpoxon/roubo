// The Set up Spec Bench dialog (#1625): Launch a delivery and Attach to a
// record tabs over the Specification menu. The delivery line and attach note
// (SB-FR-003, SB-TC-007 step 2): an attach names the progress and lifecycle
// state of the committed delivery record, or says there is none, and says no
// session will be launched; a launch shows neither. The Delivery agent menu
// (#1616): Launch lists the agent plugins that can run a delivery with the
// default selected, and Attach has none.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AgentPluginState } from "@roubo/shared";
import type { SpecBenchSpecSummary } from "@roubo/shared/delivery-bench";
import type { DiscoveredSpec } from "../../lib/api";

vi.mock("../../hooks/useTestbenchSpecs", () => ({ useTestbenchSpecs: vi.fn() }));
vi.mock("../../hooks/useSpecBenchSpecSummary", () => ({ useSpecBenchSpecSummary: vi.fn() }));
vi.mock("../../hooks/useAgentPlugins", () => ({ useAgentPlugins: vi.fn() }));
vi.mock("../../hooks/useDeliveryAgentSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useDeliveryAgentSettings")>()),
  useDeliveryAgentSettings: vi.fn(() => ({ defaultAgentPluginId: undefined, projectAgents: [] })),
}));

import { useTestbenchSpecs } from "../../hooks/useTestbenchSpecs";
import { useSpecBenchSpecSummary } from "../../hooks/useSpecBenchSpecSummary";
import { useAgentPlugins } from "../../hooks/useAgentPlugins";
import { useDeliveryAgentSettings } from "../../hooks/useDeliveryAgentSettings";
import SpecBenchSetupModal from "./SpecBenchSetupModal";

const SPEC = {
  slug: "fixture-spec",
  path: "/repos/demo/.specifications/fixture-spec/test-cases.json",
  caseCount: 12,
  lifecycle: { archived: false, reason: null, supersededBy: null, recordError: null },
} as unknown as DiscoveredSpec;

function agent(id: string, name: string, unavailable = false): AgentPluginState {
  return {
    id,
    name,
    unavailable: unavailable ? { reason: "not-installed", message: `${name} is gone` } : null,
  } as unknown as AgentPluginState;
}

// Two agent plugins that can run a delivery, and one the registry cannot launch.
const AGENTS = [
  agent("agent-one", "Agent One"),
  agent("agent-two", "Agent Two"),
  agent("agent-gone", "Agent Gone", true),
];

function useSummary(data: SpecBenchSpecSummary): void {
  vi.mocked(useSpecBenchSpecSummary).mockReturnValue({
    data,
    isLoading: false,
    isError: false,
    isSuccess: true,
    error: null,
  } as unknown as ReturnType<typeof useSpecBenchSpecSummary>);
}

async function pick(mode: RegExp, onConfirm = vi.fn()): Promise<HTMLElement> {
  const user = userEvent.setup();
  render(<SpecBenchSetupModal isOpen onClose={vi.fn()} projectId="demo" onConfirm={onConfirm} />);
  const dialog = screen.getByRole("dialog");
  await user.click(within(dialog).getByRole("tab", { name: mode }));
  await user.click(within(dialog).getByRole("button", { name: /specification/i }));
  await user.click(await screen.findByRole("option", { name: /^fixture-spec · 12 cases$/ }));
  return dialog;
}

beforeEach(() => {
  vi.mocked(useAgentPlugins).mockReturnValue({
    data: { agents: AGENTS },
  } as unknown as ReturnType<typeof useAgentPlugins>);
  vi.mocked(useTestbenchSpecs).mockReturnValue({
    data: { specs: [SPEC], invalid: [] },
    isLoading: false,
    isError: false,
    isSuccess: true,
    error: null,
  } as unknown as ReturnType<typeof useTestbenchSpecs>);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("SpecBenchSetupModal delivery line", () => {
  it("SB-TC-007: an attach names the committed record's progress and lifecycle state", async () => {
    useSummary({
      slug: SPEC.slug,
      units: 4,
      gates: 2,
      delivery: { deliveryId: "d-1", lifecycleState: "running", unitsDone: 2, units: 4 },
    });
    const dialog = await pick(/^attach/i);
    expect(within(dialog).getByTestId("specbench-setup-summary-progress")).toHaveTextContent(
      /^2 of 4 units done$/,
    );
    expect(within(dialog).getByTestId("specbench-setup-summary-lifecycle")).toHaveTextContent(
      /^running$/,
    );
    expect(within(dialog).getByTestId("specbench-setup-attach-note")).toHaveTextContent(
      /no session will be launched/i,
    );
  });

  it("SB-TC-007: an attach with no committed record says so", async () => {
    useSummary({ slug: SPEC.slug, units: 4, gates: 2 });
    const dialog = await pick(/^attach/i);
    expect(within(dialog).getByTestId("specbench-setup-summary-delivery")).toHaveTextContent(
      /no committed delivery record for the bench to join/,
    );
    expect(within(dialog).queryByTestId("specbench-setup-summary-progress")).toBeNull();
  });

  it("SB-TC-007: a launch shows no delivery line and no attach note", async () => {
    useSummary({
      slug: SPEC.slug,
      units: 4,
      gates: 2,
      delivery: { deliveryId: "d-1", lifecycleState: "running", unitsDone: 2, units: 4 },
    });
    const dialog = await pick(/^launch/i);
    expect(within(dialog).getByRole("tab", { name: "Launch a delivery" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(dialog).queryByTestId("specbench-setup-summary-delivery")).toBeNull();
    expect(within(dialog).queryByTestId("specbench-setup-attach-note")).toBeNull();
    // Launch names the committed record instead, beside the way to join it.
    expect(within(dialog).getByTestId("specbench-setup-launch-existing")).toHaveTextContent(
      "A delivery record is already committed for this spec: delivery d-1 · running. Attach to a record joins it.",
    );
  });

  it("a launch of a spec with no committed record names none", async () => {
    useSummary({ slug: SPEC.slug, units: 4, gates: 2 });
    const dialog = await pick(/^launch/i);
    expect(within(dialog).queryByTestId("specbench-setup-launch-existing")).toBeNull();
  });
});

describe("SpecBenchSetupModal tabs", () => {
  const summary: SpecBenchSpecSummary = {
    slug: SPEC.slug,
    units: 4,
    gates: 2,
    delivery: { deliveryId: "d-1", lifecycleState: "running", unitsDone: 2, units: 4 },
  };

  it("opens on Launch, with the Specification menu, the Decisions switch and the workspace line", () => {
    useSummary(summary);
    render(<SpecBenchSetupModal isOpen onClose={vi.fn()} projectId="demo" onConfirm={vi.fn()} />);
    const dialog = screen.getByRole("dialog");
    const tabs = within(dialog).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Launch a delivery", "Attach to a record"]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(within(dialog).getByRole("button", { name: /specification/i })).toBeInTheDocument();
    expect(within(dialog).getByRole("radiogroup", { name: "Decisions" })).toBeInTheDocument();
    expect(within(dialog).getByTestId("specbench-setup-workspace")).toHaveTextContent(
      /assigned when the bench is created/,
    );
    expect(within(dialog).getByRole("button", { name: "Confirm" })).toBeDisabled();
  });

  it("names the picked spec's folder and plan on Launch, and launches with the decision mode", async () => {
    useSummary(summary);
    const onConfirm = vi.fn();
    const dialog = await pick(/^launch/i, onConfirm);
    expect(dialog).toHaveTextContent("/repos/demo/.specifications/fixture-spec");
    expect(within(dialog).getByTestId("specbench-setup-summary")).toHaveTextContent(
      /^4 units · 2 gates$/,
    );
    const user = userEvent.setup();
    await user.click(within(dialog).getByRole("radio", { name: "Auto" }));
    await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
    expect(onConfirm).toHaveBeenCalledWith(
      "/repos/demo/.specifications/fixture-spec",
      "launch",
      "auto",
      null,
      { kernel: "current", agentParams: {} },
    );
  });

  it("shows the record path and the found delivery on Attach, with no Decisions switch, and attaches", async () => {
    useSummary(summary);
    const onConfirm = vi.fn();
    const dialog = await pick(/^attach/i, onConfirm);
    expect(within(dialog).getByTestId("specbench-setup-record")).toHaveTextContent(
      "/repos/demo/.specifications/fixture-spec/delivery-observation.json",
    );
    expect(within(dialog).getByTestId("specbench-setup-summary-delivery")).toHaveTextContent(
      "Found delivery d-1 · 2 of 4 units done · running",
    );
    expect(within(dialog).queryByRole("radiogroup", { name: "Decisions" })).toBeNull();
    expect(within(dialog).queryByTestId("specbench-setup-workspace")).toBeNull();
    await userEvent.setup().click(within(dialog).getByRole("button", { name: "Confirm" }));
    expect(onConfirm).toHaveBeenCalledWith(
      "/repos/demo/.specifications/fixture-spec",
      "attach",
      "attended",
      null,
      null,
    );
  });

  it("enables Confirm once a spec is picked, with no tab pressed, and launches attended", async () => {
    useSummary(summary);
    const onConfirm = vi.fn();
    const user = userEvent.setup();
    render(<SpecBenchSetupModal isOpen onClose={vi.fn()} projectId="demo" onConfirm={onConfirm} />);
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /specification/i }));
    await user.click(await screen.findByRole("option", { name: /^fixture-spec · 12 cases$/ }));
    const confirm = within(dialog).getByRole("button", { name: "Confirm" });
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    expect(onConfirm).toHaveBeenCalledWith(
      "/repos/demo/.specifications/fixture-spec",
      "launch",
      "attended",
      null,
      { kernel: "current", agentParams: {} },
    );
  });

  it("names the record path with the separator of the discovered spec path", async () => {
    vi.mocked(useTestbenchSpecs).mockReturnValue({
      data: {
        specs: [
          { ...SPEC, path: "C:\\repos\\demo\\.specifications\\fixture-spec\\test-cases.json" },
        ],
        invalid: [],
      },
      isLoading: false,
      isError: false,
      isSuccess: true,
      error: null,
    } as unknown as ReturnType<typeof useTestbenchSpecs>);
    useSummary(summary);
    const dialog = await pick(/^attach/i);
    expect(within(dialog).getByTestId("specbench-setup-record")).toHaveTextContent(
      "C:\\repos\\demo\\.specifications\\fixture-spec\\delivery-observation.json",
    );
  });

  it("keeps the picked spec and the decision mode across the tabs", async () => {
    useSummary(summary);
    const dialog = await pick(/^launch/i);
    const user = userEvent.setup();
    await user.click(within(dialog).getByRole("radio", { name: "Auto" }));
    await user.click(within(dialog).getByRole("tab", { name: /^attach/i }));
    expect(within(dialog).getByTestId("specbench-setup-record")).toHaveTextContent(
      "/repos/demo/.specifications/fixture-spec/delivery-observation.json",
    );
    await user.click(within(dialog).getByRole("tab", { name: /^launch/i }));
    expect(within(dialog).getByRole("button", { name: /specification/i })).toHaveTextContent(
      "fixture-spec · 12 cases",
    );
    expect(within(dialog).getByRole("radio", { name: "Auto" })).toBeChecked();
  });
});

describe("SpecBenchSetupModal Delivery agent menu", () => {
  const summary: SpecBenchSpecSummary = { slug: SPEC.slug, units: 4, gates: 2 };

  it("lists the agent plugins that can run a delivery on Launch, with the default selected", async () => {
    useSummary(summary);
    const dialog = await pick(/^launch/i);
    const menu = within(dialog).getByRole("button", { name: /delivery agent/i });
    expect(menu).toHaveTextContent("Default agent plugin");
    await userEvent.setup().click(menu);
    const options = (await screen.findAllByRole("option")).map((option) => option.textContent);
    expect(options).toEqual(["Default agent plugin", "Agent One", "Agent Two"]);
  });

  it("launches with the chosen agent plugin", async () => {
    useSummary(summary);
    const onConfirm = vi.fn();
    const dialog = await pick(/^launch/i, onConfirm);
    const user = userEvent.setup();
    await user.click(within(dialog).getByRole("button", { name: /delivery agent/i }));
    await user.click(await screen.findByRole("option", { name: "Agent Two" }));
    expect(within(dialog).getByRole("button", { name: /delivery agent/i })).toHaveTextContent(
      "Agent Two",
    );
    await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
    expect(onConfirm).toHaveBeenCalledWith(
      "/repos/demo/.specifications/fixture-spec",
      "launch",
      "attended",
      "agent-two",
      { kernel: "current", agentParams: {} },
    );
  });

  it("shows no agent menu on Attach, and an attach names no agent even after a choice on Launch", async () => {
    useSummary(summary);
    const onConfirm = vi.fn();
    const dialog = await pick(/^launch/i, onConfirm);
    const user = userEvent.setup();
    await user.click(within(dialog).getByRole("button", { name: /delivery agent/i }));
    await user.click(await screen.findByRole("option", { name: "Agent One" }));
    await user.click(within(dialog).getByRole("tab", { name: /^attach/i }));
    expect(within(dialog).queryByRole("button", { name: /delivery agent/i })).toBeNull();
    expect(dialog).not.toHaveTextContent("Delivery agent");
    await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
    expect(onConfirm).toHaveBeenCalledWith(
      "/repos/demo/.specifications/fixture-spec",
      "attach",
      "attended",
      null,
      null,
    );
  });

  it("offers only the default while the agent plugins are still loading", async () => {
    vi.mocked(useAgentPlugins).mockReturnValue({
      data: undefined,
    } as unknown as ReturnType<typeof useAgentPlugins>);
    useSummary(summary);
    const onConfirm = vi.fn();
    const dialog = await pick(/^launch/i, onConfirm);
    const user = userEvent.setup();
    await user.click(within(dialog).getByRole("button", { name: /delivery agent/i }));
    const options = (await screen.findAllByRole("option")).map((option) => option.textContent);
    expect(options).toEqual(["Default agent plugin"]);
  });
});

describe("SpecBenchSetupModal waits for what it reads", () => {
  function summaryState(state: "loading" | "error"): void {
    vi.mocked(useSpecBenchSpecSummary).mockReturnValue({
      data: undefined,
      isLoading: state === "loading",
      isError: state === "error",
      isSuccess: false,
      error: state === "error" ? new Error("The plan of fixture-spec could not be read") : null,
    } as unknown as ReturnType<typeof useSpecBenchSpecSummary>);
  }

  function specsState(state: "loading" | "error" | "empty"): void {
    vi.mocked(useTestbenchSpecs).mockReturnValue({
      data: state === "empty" ? { specs: [], invalid: [] } : undefined,
      isLoading: state === "loading",
      isError: state === "error",
      isSuccess: state === "empty",
      error: state === "error" ? new Error("The specs could not be discovered") : null,
    } as unknown as ReturnType<typeof useTestbenchSpecs>);
  }

  for (const state of ["loading", "error"] as const) {
    it(`keeps Confirm disabled on Launch after a pick while the summary is ${state === "loading" ? "loading" : "failed"}`, async () => {
      summaryState(state);
      const onConfirm = vi.fn();
      const user = userEvent.setup();
      render(
        <SpecBenchSetupModal isOpen onClose={vi.fn()} projectId="demo" onConfirm={onConfirm} />,
      );
      const dialog = screen.getByRole("dialog");
      // The spec is picked on the default Launch tab, with no tab pressed.
      await user.click(within(dialog).getByRole("button", { name: /specification/i }));
      await user.click(await screen.findByRole("option", { name: /^fixture-spec · 12 cases$/ }));
      const confirm = within(dialog).getByRole("button", { name: "Confirm" });
      expect(confirm).toBeDisabled();
      await user.click(confirm);
      expect(onConfirm).not.toHaveBeenCalled();
      expect(within(dialog).getByTestId("specbench-setup-summary")).toHaveTextContent(
        state === "loading" ? "Reading the plan..." : "The plan of fixture-spec could not be read",
      );
    });
  }

  const SPECS_TEXT = {
    loading: "Discovering specs...",
    error: "The specs could not be discovered",
    empty: "No specs found in this project's .specifications folder.",
  } as const;

  for (const state of ["loading", "error", "empty"] as const) {
    it(`shows the ${state} state of the Specification field on both tabs, with Confirm disabled`, async () => {
      specsState(state);
      useSummary({ slug: SPEC.slug, units: 4, gates: 2 });
      const user = userEvent.setup();
      render(<SpecBenchSetupModal isOpen onClose={vi.fn()} projectId="demo" onConfirm={vi.fn()} />);
      const dialog = screen.getByRole("dialog");
      for (const tab of [/^launch/i, /^attach/i]) {
        await user.click(within(dialog).getByRole("tab", { name: tab }));
        const panel = within(dialog).getByRole("tabpanel");
        expect(panel).toHaveTextContent(SPECS_TEXT[state]);
        expect(within(panel).queryByRole("button", { name: /specification/i })).toBeNull();
        expect(within(dialog).getByRole("button", { name: "Confirm" })).toBeDisabled();
      }
    });
  }
});

// DCB-WU-008: the kernel of the delivery, and the model and the effort of the
// main session that the delivery agent declares in its configSchema.
describe("SpecBenchSetupModal kernel, model and effort", () => {
  const summary: SpecBenchSpecSummary = { slug: SPEC.slug, units: 4, gates: 2 };

  function declaring(
    id: string,
    name: string,
    properties: Record<string, unknown>,
    config: Record<string, unknown> = {},
  ): AgentPluginState {
    return {
      id,
      name,
      unavailable: null,
      configSchema: { type: "object", properties },
      config,
    } as unknown as AgentPluginState;
  }

  // Three agent plugins: one declares a model and an effort, one declares
  // other values, and one declares neither.
  const BOTH = declaring(
    "agent-both",
    "Agent Both",
    {
      model: {
        type: "string",
        oneOf: [
          { const: "model-a", title: "Model A" },
          { const: "model-b", title: "Model B" },
        ],
      },
      effort: { type: "string", enum: ["low", "medium", "high"] },
    },
    { effort: "medium" },
  );
  const OTHER = declaring("agent-other", "Agent Other", {
    model: { type: "string", enum: ["model-x", "model-y"] },
    effort: { type: "string", enum: ["minimal", "maximal"] },
  });
  const NEITHER = declaring("agent-neither", "Agent Neither", {
    model: { type: "string" },
    extraArgs: { type: "string" },
  });

  beforeEach(() => {
    vi.mocked(useAgentPlugins).mockReturnValue({
      data: { agents: [BOTH, OTHER, NEITHER] },
    } as unknown as ReturnType<typeof useAgentPlugins>);
    // The project sets the model A for Agent Both, and Roubo sets the effort medium.
    vi.mocked(useDeliveryAgentSettings).mockReturnValue({
      defaultAgentPluginId: "agent-both",
      projectAgents: [
        {
          id: "agent-both",
          overrides: { model: "model-a" },
          appDefaults: { effort: "medium" },
        } as unknown as NonNullable<
          ReturnType<typeof useDeliveryAgentSettings>["projectAgents"]
        >[number],
      ],
    });
    useSummary(summary);
  });

  async function chooseAgent(dialog: HTMLElement, name: string): Promise<void> {
    const user = userEvent.setup();
    await user.click(within(dialog).getByRole("button", { name: /delivery agent/i }));
    await user.click(await screen.findByRole("option", { name }));
  }

  async function optionsOf(dialog: HTMLElement, field: "Model" | "Effort"): Promise<string[]> {
    const user = userEvent.setup();
    await user.click(within(dialog).getByRole("button", { name: new RegExp(`${field}$`) }));
    const options = (await screen.findAllByRole("option")).map((o) => o.textContent ?? "");
    await user.keyboard("{Escape}");
    return options;
  }

  it("dcb_wu_008 the demonstration: the kernel defaults to the current kernel, and the model and the effort show the setting of the project or of Roubo", async () => {
    const dialog = await pick(/^launch/i);
    expect(within(dialog).getByRole("button", { name: /delivery kernel/i })).toHaveTextContent(
      "Current kernel · /product-dev:deliver-spec",
    );
    expect(within(dialog).getByRole("button", { name: /Model$/ })).toHaveTextContent(
      "Project setting · model-a",
    );
    expect(within(dialog).getByRole("button", { name: /Effort$/ })).toHaveTextContent(
      "Roubo setting · medium",
    );
  });

  it("says that the model and the effort are for the main session, and on the new core where the models of the units come from", async () => {
    const dialog = await pick(/^launch/i);
    const note = within(dialog).getByTestId("specbench-setup-agent-params-note");
    expect(note.textContent).toBe(
      "For the main session only. This bench keeps the choice for each relaunch.",
    );
    const user = userEvent.setup();
    await user.click(within(dialog).getByRole("button", { name: /delivery kernel/i }));
    await user.click(
      await screen.findByRole("option", { name: "New delivery core · /product-dev:deliver-next" }),
    );
    expect(note.textContent).toBe(
      "For the main session only. This bench keeps the choice for each relaunch. The models of the units come from the plan, and you set them at the plan confirmation.",
    );
    // An agent that declares neither has no fields, and so no note.
    await chooseAgent(dialog, "Agent Neither");
    expect(within(dialog).queryByTestId("specbench-setup-agent-params-note")).toBeNull();
  });

  it("dcb_tc_110 launches on the new core when it is chosen", async () => {
    const onConfirm = vi.fn();
    const dialog = await pick(/^launch/i, onConfirm);
    const user = userEvent.setup();
    await user.click(within(dialog).getByRole("button", { name: /delivery kernel/i }));
    await user.click(
      await screen.findByRole("option", { name: "New delivery core · /product-dev:deliver-next" }),
    );
    await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
    expect(onConfirm).toHaveBeenCalledWith(
      "/repos/demo/.specifications/fixture-spec",
      "launch",
      "attended",
      null,
      { kernel: "next", agentParams: {} },
    );
  });

  it.each([
    {
      agent: "Agent Both",
      model: ["Project setting · model-a", "Model A", "Model B"],
      effort: ["Roubo setting · medium", "low", "medium", "high"],
    },
    {
      agent: "Agent Other",
      model: ["Agent default", "model-x", "model-y"],
      effort: ["Agent default", "minimal", "maximal"],
    },
  ])("dcb_tc_112 the lists show the values of $agent", async ({ agent, model, effort }) => {
    const dialog = await pick(/^launch/i);
    await chooseAgent(dialog, agent);
    expect(await optionsOf(dialog, "Model")).toEqual(model);
    expect(await optionsOf(dialog, "Effort")).toEqual(effort);
  });

  it("dcb_tc_112 an agent with no model and no effort shows no such field", async () => {
    const dialog = await pick(/^launch/i);
    await chooseAgent(dialog, "Agent Neither");
    expect(within(dialog).queryByRole("button", { name: /Model$/ })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: /Effort$/ })).toBeNull();
    expect(within(dialog).queryByTestId("specbench-setup-agent-params")).toBeNull();
  });

  it("dcb_tc_112 does not keep a model that the next agent does not declare", async () => {
    const onConfirm = vi.fn();
    const dialog = await pick(/^launch/i, onConfirm);
    const user = userEvent.setup();
    await chooseAgent(dialog, "Agent Both");
    await user.click(within(dialog).getByRole("button", { name: /Model$/ }));
    await user.click(await screen.findByRole("option", { name: "Model B" }));
    expect(within(dialog).getByRole("button", { name: /Model$/ })).toHaveTextContent("Model B");
    await chooseAgent(dialog, "Agent Other");
    expect(within(dialog).getByRole("button", { name: /Model$/ })).toHaveTextContent(
      "Agent default",
    );
    await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
    expect(onConfirm).toHaveBeenCalledWith(
      "/repos/demo/.specifications/fixture-spec",
      "launch",
      "attended",
      "agent-other",
      { kernel: "current", agentParams: {} },
    );
  });

  it("dcb_tc_113 with no choice, the launch names no model and no effort; a chosen model is the one key", async () => {
    const onConfirm = vi.fn();
    const dialog = await pick(/^launch/i, onConfirm);
    const user = userEvent.setup();
    await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
    expect(onConfirm).toHaveBeenLastCalledWith(
      "/repos/demo/.specifications/fixture-spec",
      "launch",
      "attended",
      null,
      { kernel: "current", agentParams: {} },
    );
    await user.click(within(dialog).getByRole("button", { name: /Model$/ }));
    await user.click(await screen.findByRole("option", { name: "Model B" }));
    await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
    expect(onConfirm).toHaveBeenLastCalledWith(
      "/repos/demo/.specifications/fixture-spec",
      "launch",
      "attended",
      null,
      { kernel: "current", agentParams: { model: "model-b" } },
    );
  });

  it("shows no kernel, model or effort on Attach", async () => {
    const dialog = await pick(/^attach/i);
    expect(within(dialog).queryByRole("button", { name: /delivery kernel/i })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: /Model$/ })).toBeNull();
  });
});
