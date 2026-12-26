// The host session of the v3 Delivery tab and its relaunch (DCB-WU-011): the
// stopped host in the line and in the strip, the host outside Roubo, the
// dialog of a relaunch with a live session, and the dialog that changes the
// model and the effort before the start.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentPluginState, DeliveryAgentParams } from "@roubo/shared";
import type { DeliveryV3SessionView, DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { renderWithProviders } from "../../test/renderWithProviders";
import V3DeliveryTab from "./V3DeliveryTab";
import { RelaunchLiveDialog, RelaunchModelDialog } from "./RelaunchDialog";
import { deliveryV3Record } from "../../../../shared/test/delivery";
import { v3Tab, v3View } from "../../test/delivery-v3";
import { region } from "../../test/regions";
import { refusal, server } from "../../test/fake-server";
import { makeSettings } from "../../test/settings";

const SET_DELIVERY_AGENT_PARAMS = "PUT /projects/:projectId/benches/:benchId/delivery/agent-params";
const RESUME_DELIVERY = "POST /projects/:projectId/benches/:benchId/delivery/resume";
const SEND_DELIVERY_V3_CONTROL = "POST /projects/:projectId/benches/:benchId/delivery/v3/controls";

// The delivery agent of the bench, which declares the models A and B and the
// efforts medium and high.
const AGENT: AgentPluginState = {
  id: "agent-x",
  name: "Agent X",
  unavailable: null,
  config: {},
  configSchema: {
    type: "object",
    properties: {
      model: {
        type: "string",
        oneOf: [
          { const: "model-a", title: "Model A" },
          { const: "model-b", title: "Model B" },
        ],
      },
      effort: { type: "string", enum: ["medium", "high"] },
    },
  },
};

const NOW = "2026-12-15T09:40:00.000Z";

// The view of the running record with its last beat `seconds` before `now`.
function viewOf(seconds: number, session: DeliveryV3SessionView): DeliveryV3View {
  const record = deliveryV3Record();
  record.host.run_seen_at = new Date(Date.parse(NOW) - seconds * 1000).toISOString();
  return v3View(record, { now: NOW, session });
}

const ENDED: DeliveryV3SessionView = { id: "session-1", state: "ended", attention: null };
const LIVE: DeliveryV3SessionView = { id: "session-1", state: "live", attention: null };
const NONE: DeliveryV3SessionView = { id: null, state: "none", attention: null };

function renderTab(
  view: DeliveryV3View,
  options: { agentParams?: DeliveryAgentParams; onOpenTerminal?: () => void } = {},
) {
  return renderWithProviders(
    <V3DeliveryTab
      view={view}
      projectId="demo"
      benchId={4}
      agentPluginId="agent-x"
      agentParams={options.agentParams}
      onOpenTerminal={options.onOpenTerminal ?? vi.fn()}
    />,
  );
}

const line = () => region("main-session");
const strip = () => region("needs-you");

/** The model dialog of agent X, and the start that it calls. */
function renderModelDialog(props: Partial<Parameters<typeof RelaunchModelDialog>[0]> = {}) {
  const onStart = vi.fn();
  renderWithProviders(
    <RelaunchModelDialog
      projectId="demo"
      agentPluginId="agent-x"
      savedParams={undefined}
      pluginError={null}
      error={null}
      isStarting={false}
      onClose={vi.fn()}
      onStart={onStart}
      {...props}
    />,
  );
  return onStart;
}

beforeEach(() => {
  server.answer("GET /projects/:projectId/agents", { agents: [], orphanedOverrides: [] });
  server.answer("GET /settings", makeSettings());
  // Not under test here: each of these two reads stays open.
  server.hold("GET /projects/:projectId/benches/:benchId/delivery/v3/digest");
  server.hold("GET /projects/:projectId/benches/:benchId/testbench/plan");
  server.answer(RESUME_DELIVERY, { resume: "delivery-1", sessionId: "s-2" });
  server.answer(SET_DELIVERY_AGENT_PARAMS, ({ body }) => ({
    agentParams: body as Record<string, string>,
  }));
  server.answer("GET /agents", { agents: [AGENT] });
});

describe("DCB-TC-097: start a stopped host again from the bench", () => {
  it("dcb_tc_097 the line and the strip show the stopped host with the age of its last beat, and the relaunch starts the host once", async () => {
    renderTab(viewOf(121, ENDED));

    expect(within(line()).getByTestId("session-state")).toHaveTextContent("Stopped");
    expect(within(line()).getByTestId("session-seen")).toHaveTextContent(
      "last sign of life 2 min ago",
    );
    const item = within(strip()).getAllByTestId("needs-you-item")[0];
    expect(item).toHaveAttribute("data-kind", "stopped");
    expect(item).toHaveTextContent("The host session stopped");
    expect(item).toHaveTextContent("No sign of life for 2 minutes.");

    await userEvent
      .setup()
      .click(within(strip()).getByRole("button", { name: "Start the host again" }));

    await waitFor(() => expect(server.requests(RESUME_DELIVERY)).toHaveLength(1));
    expect(server.requests(RESUME_DELIVERY)).toEqual([
      { path: "/projects/demo/benches/4/delivery/resume", body: {} },
    ]);
    // A relaunch with no change keeps the model of the bench: it writes nothing.
    expect(server.requests(SET_DELIVERY_AGENT_PARAMS)).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("dcb_tc_097 the line offers the relaunch in place of the terminal", async () => {
    renderTab(viewOf(121, ENDED));
    expect(
      within(line()).getByRole("button", { name: "Start the host again" }),
    ).toBeInTheDocument();
    expect(within(line()).queryByRole("button", { name: "Open the terminal" })).toBeNull();
    await userEvent
      .setup()
      .click(within(line()).getByRole("button", { name: "Start the host again" }));
    await waitFor(() => expect(server.requests(RESUME_DELIVERY)).toHaveLength(1));
  });

  it("dcb_tc_097 once the new host beats, the line shows a live session and the strip has no stopped host", () => {
    renderTab(viewOf(3, LIVE));
    expect(line()).toHaveAttribute("data-state", "running");
    expect(line()).toHaveAttribute("data-host", "live");
    expect(within(line()).getByRole("button", { name: "Open the terminal" })).toBeInTheDocument();
    expect(
      within(strip())
        .queryAllByTestId("needs-you-item")
        .map((item) => item.getAttribute("data-kind")),
    ).not.toContain("stopped");
  });
});

describe("an error of a relaunch", () => {
  it("goes once the host beats again, so a later stop does not show it", async () => {
    server.answer(RESUME_DELIVERY, refusal(500, { error: "No terminal is free" }));
    const { rerender } = renderWithProviders(v3Tab(viewOf(121, ENDED)));
    await userEvent
      .setup()
      .click(within(strip()).getByRole("button", { name: "Start the host again" }));
    expect(await within(strip()).findByText(/No terminal is free/)).toBeInTheDocument();
    rerender(v3Tab(viewOf(8, NONE)));
    rerender(v3Tab(viewOf(130, NONE)));
    expect(within(strip()).getByText("The host session stopped")).toBeInTheDocument();
    expect(within(strip()).queryByText(/No terminal is free/)).toBeNull();
  });
});

it("closes the dialog of a relaunch once the host beats again", async () => {
  const { rerender } = renderWithProviders(v3Tab(viewOf(130, LIVE)));
  await userEvent
    .setup()
    .click(within(strip()).getByRole("button", { name: "Start the host again" }));
  expect(await screen.findByRole("dialog")).toBeInTheDocument();
  rerender(v3Tab(viewOf(3, LIVE)));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

describe("DCB-TC-103: run one host session for each bench", () => {
  it("dcb_tc_103 the relaunch with a live session offers its terminal first and starts no second session", async () => {
    const onOpenTerminal = vi.fn();
    renderTab(viewOf(130, LIVE), { onOpenTerminal });
    const user = userEvent.setup();

    await user.click(within(strip()).getByRole("button", { name: "Start the host again" }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveAttribute("data-region", "dialog");
    expect(dialog).toHaveTextContent("A session of this delivery is still open");
    expect(dialog).toHaveTextContent("It shows no sign of life for 2 minutes.");
    expect(dialog).toHaveTextContent("A second host session is not possible on this bench.");
    // What the operator must do before a new start.
    expect(dialog).toHaveTextContent("To start again, end that session in the terminal.");
    expect(server.requests(RESUME_DELIVERY)).toEqual([]);

    await user.click(within(dialog).getByRole("button", { name: "Open the terminal" }));
    expect(onOpenTerminal).toHaveBeenCalledTimes(1);
    expect(server.requests(RESUME_DELIVERY)).toEqual([]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("dcb_tc_103 a refusal of the API for a live session opens the same dialog", async () => {
    server.answer(
      RESUME_DELIVERY,
      refusal(409, {
        error: "The delivery is running and the delivery session of this bench is still running",
        code: "DELIVERY_SESSION_LIVE",
        state: "running",
      }),
    );
    renderTab(viewOf(130, ENDED));

    await userEvent
      .setup()
      .click(within(strip()).getByRole("button", { name: "Start the host again" }));

    expect(await screen.findByRole("dialog")).toHaveTextContent(
      "A session of this delivery is still open",
    );
    expect(server.requests(RESUME_DELIVERY)).toHaveLength(1);
  });
});

describe("DCB-TC-104: show a host that runs outside Roubo", () => {
  it("dcb_tc_104 fresh beats with no session in Roubo show the host outside Roubo, with no terminal and no relaunch", () => {
    renderTab(viewOf(8, NONE));
    expect(within(line()).getByTestId("session-outside")).toHaveTextContent("runs outside Roubo");
    expect(line()).toHaveAttribute("data-host", "outside");
    expect(within(line()).queryByRole("button")).toBeNull();
    expect(within(strip()).queryByRole("button", { name: "Start the host again" })).toBeNull();
  });

  it("dcb_tc_104 fresh beats after the session of the bench ended show no host outside Roubo, and no terminal and no relaunch", () => {
    renderTab(viewOf(8, ENDED));
    expect(within(line()).getByTestId("session-ended")).toHaveTextContent(
      "the session in Roubo ended",
    );
    expect(within(line()).queryByTestId("session-outside")).toBeNull();
    expect(within(line()).queryByRole("button")).toBeNull();
    expect(within(strip()).queryByRole("button", { name: "Start the host again" })).toBeNull();
  });

  it("dcb_tc_104 150 seconds after that host stops, the bench shows the stopped host and offers a relaunch", () => {
    renderTab(viewOf(150, NONE));
    expect(within(line()).getByTestId("session-state")).toHaveTextContent("Stopped");
    expect(within(line()).queryByTestId("session-outside")).toBeNull();
    expect(
      within(strip()).getByRole("button", { name: "Start the host again" }),
    ).toBeInTheDocument();
  });
});

describe("DCB-TC-106: change the model and the effort before a relaunch", () => {
  it("dcb_tc_106 the dialog shows the kept model A and the kept effort, offers no kernel, and writes the model B and the effort high before the start", async () => {
    renderTab(viewOf(121, ENDED), { agentParams: { model: "model-a", effort: "medium" } });
    const user = userEvent.setup();

    await user.click(within(strip()).getByRole("button", { name: "Change model" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Start the host again");
    expect(await within(dialog).findByTestId("relaunch-agent")).toHaveTextContent(
      "Delivery agent: Agent X",
    );
    const model = await within(dialog).findByRole("button", { name: /Model$/ });
    expect(model).toHaveTextContent("Model A");
    expect(within(dialog).getByRole("button", { name: /Effort$/ })).toHaveTextContent("medium");
    expect(within(dialog).queryByRole("button", { name: /kernel/i })).toBeNull();

    await user.click(model);
    await user.click(await screen.findByRole("option", { name: "Model B" }));
    await user.click(within(dialog).getByRole("button", { name: /Effort$/ }));
    await user.click(await screen.findByRole("option", { name: "high" }));
    await user.click(within(dialog).getByRole("button", { name: "Start the host" }));

    await waitFor(() => expect(server.requests(RESUME_DELIVERY)).toHaveLength(1));
    expect(server.requests(SET_DELIVERY_AGENT_PARAMS)).toEqual([
      {
        path: "/projects/demo/benches/4/delivery/agent-params",
        body: { model: "model-b", effort: "high" },
      },
    ]);
    // PUT /agent-params first, then the launch.
    expect(server.order(SET_DELIVERY_AGENT_PARAMS, RESUME_DELIVERY)).toEqual([
      SET_DELIVERY_AGENT_PARAMS,
      RESUME_DELIVERY,
    ]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("dcb_wu_048 the start with Enter keeps the focus while it waits, sends one request, and Escape closes the dialog", async () => {
    server.hold(RESUME_DELIVERY);
    renderTab(viewOf(121, ENDED), { agentParams: { model: "model-a" } });
    const user = userEvent.setup();

    await user.click(within(strip()).getByRole("button", { name: "Change model" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("button", { name: /Model$/ });
    const start = within(dialog).getByRole("button", { name: "Start the host" });
    act(() => start.focus());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(start).toHaveTextContent("Starting..."));
    // A browser takes the focus from a disabled button, and jsdom does not: so
    // the test reads that the button is not disabled.
    expect(start).toHaveAttribute("aria-disabled", "true");
    expect(start).not.toBeDisabled();
    expect(start).toHaveFocus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(server.requests(RESUME_DELIVERY)).toHaveLength(1));
    expect(server.requests(SET_DELIVERY_AGENT_PARAMS)).toHaveLength(1);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("dcb_tc_106 a failed write of the choice starts no session", async () => {
    server.answer(
      SET_DELIVERY_AGENT_PARAMS,
      refusal(400, {
        error: "The delivery agent does not declare the model 'model-a': choose one of model-b",
        code: "INVALID_AGENT_PARAMS",
        field: "model",
      }),
    );
    renderTab(viewOf(121, ENDED), { agentParams: { model: "model-a" } });
    const user = userEvent.setup();

    await user.click(within(strip()).getByRole("button", { name: "Change model" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("button", { name: /Model$/ });
    await user.click(within(dialog).getByRole("button", { name: "Start the host" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "The delivery agent does not declare the model 'model-a': choose one of model-b",
    );
    expect(server.requests(RESUME_DELIVERY)).toEqual([]);
  });
});

const UNDECLARED_ERROR =
  "The agent plugin Agent X no longer declares the model 'model-gone'. Choose one of model-a, model-b.";
const UNDECLARED = refusal(409, {
  error: UNDECLARED_ERROR,
  code: "AGENT_PARAM_UNDECLARED",
  agentPluginId: "agent-x",
  field: "model",
  value: "model-gone",
  declared: ["model-a", "model-b"],
});

describe("DCB-TC-107: a kept model that the agent plugin no longer declares", () => {
  it("dcb_tc_107 the relaunch shows the error of the plugin, starts no session with another model, and opens the choice of the model", async () => {
    server.answer(RESUME_DELIVERY, UNDECLARED);
    renderTab(viewOf(121, ENDED), { agentParams: { model: "model-gone" } });

    await userEvent
      .setup()
      .click(within(strip()).getByRole("button", { name: "Start the host again" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByTestId("relaunch-plugin-error")).toHaveTextContent(UNDECLARED_ERROR);
    expect(server.requests(RESUME_DELIVERY)).toHaveLength(1);
    expect(server.requests(SET_DELIVERY_AGENT_PARAMS)).toEqual([]);
    // The menu does not offer the model that the plugin no longer declares.
    const model = await within(dialog).findByRole("button", { name: /Model$/ });
    expect(model).toHaveTextContent("Agent default");
    expect(model).not.toHaveTextContent("model-gone");
  });
});

describe("a wound-down resume that the plugin refuses", () => {
  it("dcb_wu_012 the refused resume opens the model dialog, which writes the choice and then sends the resume again", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, UNDECLARED, { control_seq: 2 });
    const view = viewOf(0, NONE);
    view.record.phase = "wound_down";
    renderTab(view, { agentParams: { model: "model-gone" } });
    const user = userEvent.setup();
    // The strip offers the resume of a wound-down delivery.
    await user.click(within(strip()).getByRole("button", { name: "Resume and start the host" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByTestId("relaunch-plugin-error")).toHaveTextContent(UNDECLARED_ERROR);
    // The dialog shows the error, so the strip does not.
    expect(within(strip()).queryByTestId("needs-you-resume-error")).toBeNull();

    await user.click(await within(dialog).findByRole("button", { name: /Model$/ }));
    await user.click(await screen.findByRole("option", { name: "Model B" }));
    await user.click(within(dialog).getByRole("button", { name: "Start the host" }));

    await waitFor(() => expect(server.requests(SEND_DELIVERY_V3_CONTROL)).toHaveLength(2));
    const resume = { kind: "resume", target: null, data: {} };
    expect(server.requests(SEND_DELIVERY_V3_CONTROL)[1]).toEqual({
      path: "/projects/demo/benches/4/delivery/v3/controls",
      body: resume,
    });
    expect(server.requests(SET_DELIVERY_AGENT_PARAMS)).toEqual([
      {
        path: "/projects/demo/benches/4/delivery/agent-params",
        body: expect.objectContaining({ model: "model-b" }),
      },
    ]);
    // PUT /agent-params first, then the resume; POST /delivery/resume never.
    expect(server.order(SEND_DELIVERY_V3_CONTROL, SET_DELIVERY_AGENT_PARAMS)).toEqual([
      SEND_DELIVERY_V3_CONTROL,
      SET_DELIVERY_AGENT_PARAMS,
      SEND_DELIVERY_V3_CONTROL,
    ]);
    expect(server.requests(RESUME_DELIVERY)).toEqual([]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("the dialogs of the relaunch", () => {
  it("dcb_wu_011 the live dialog closes with no start", async () => {
    const onClose = vi.fn();
    renderWithProviders(<RelaunchLiveDialog silence="4 minutes" onClose={onClose} />);
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("It shows no sign of life for 4 minutes.");
    await userEvent.setup().click(within(dialog).getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("dcb_wu_011 the model dialog of an agent that declares no choice says so, and starts with no choice", async () => {
    server.answer("GET /agents", {
      agents: [{ ...AGENT, configSchema: { type: "object", properties: {} } }],
    });
    const onStart = renderModelDialog();
    const dialog = screen.getByRole("dialog");
    expect(
      await within(dialog).findByText(
        "The delivery agent declares no model and no effort to choose.",
      ),
    ).toBeInTheDocument();
    const start = within(dialog).getByRole("button", { name: "Start the host" });
    await waitFor(() => expect(start).not.toHaveAttribute("aria-disabled"));
    await userEvent.setup().click(start);
    expect(onStart).toHaveBeenCalledWith({});
  });
});

describe("the agent and the setting that a relaunch starts with", () => {
  it("names the one agent that can run when the bench chose none", async () => {
    server.answer("GET /agents", {
      agents: [
        {
          ...AGENT,
          id: "agent-off",
          name: "Agent off",
          unavailable: { reason: "not-consented", message: "Acknowledge its permissions first." },
        },
        AGENT,
      ],
    });
    renderModelDialog({ agentPluginId: undefined });
    expect(await screen.findByRole("button", { name: /Model$/ })).toBeInTheDocument();
    expect(screen.getByTestId("relaunch-agent")).toHaveTextContent("Delivery agent: Agent X");
  });

  it("drops the kept model once the operator goes back to the setting of the project", async () => {
    server.answer("GET /projects/:projectId/agents", {
      agents: [
        {
          id: "agent-x",
          name: "Agent X",
          appDefaults: {},
          overrides: { model: "model-b" },
          effective: { model: "model-b" },
          unavailable: null,
          misconfigured: null,
        },
      ],
      orphanedOverrides: [],
    });
    const onStart = renderModelDialog({ savedParams: { model: "model-a", effort: "high" } });
    const user = userEvent.setup();
    const model = await screen.findByRole("button", { name: /Model$/ });
    expect(model).toHaveTextContent("Model A");
    await user.click(model);
    await user.click(await screen.findByRole("option", { name: "From the project: model-b" }));
    await user.click(screen.getByRole("button", { name: "Start the host" }));
    expect(onStart.mock.calls).toEqual([[{ effort: "high" }]]);
  });
});

describe("the choice of the model while a choice probe has no answer", () => {
  // The agent X whose model comes from a choice probe in `state`: its schema
  // declares the efforts only.
  function probedAgent(state: "loading" | "failed"): AgentPluginState {
    return {
      ...AGENT,
      configSchema: {
        type: "object",
        properties: { effort: { type: "string", enum: ["medium", "high"] } },
      },
      choiceProbes: { model: { state } },
    };
  }

  it("dcb_tc_106 the start keeps the kept model of a field whose probe failed", async () => {
    server.answer("GET /agents", { agents: [probedAgent("failed")] });
    const onStart = renderModelDialog({ savedParams: { model: "model-probed", effort: "medium" } });
    const dialog = screen.getByRole("dialog");
    await within(dialog).findByRole("button", { name: /Effort$/ });
    const start = within(dialog).getByRole("button", { name: "Start the host" });
    await waitFor(() => expect(start).not.toHaveAttribute("aria-disabled"));
    await userEvent.setup().click(start);
    expect(onStart).toHaveBeenCalledWith({ model: "model-probed", effort: "medium" });
  });

  it("dcb_tc_106 the start waits while a probe of the model still runs", async () => {
    server.answer("GET /agents", { agents: [probedAgent("loading")] });
    const onStart = renderModelDialog({ savedParams: { model: "model-probed", effort: "medium" } });
    const dialog = screen.getByRole("dialog");
    await within(dialog).findByRole("button", { name: /Effort$/ });
    const start = within(dialog).getByRole("button", { name: "Start the host" });
    expect(start).toHaveAttribute("aria-disabled", "true");
    await userEvent.setup().click(start);
    expect(onStart).not.toHaveBeenCalled();
  });
});

describe("the error of a relaunch while the strip is not on the tab", () => {
  const LAUNCH_FAILED = refusal(502, {
    error: "The delivery session did not start: spawn ENOENT",
    code: "DELIVERY_LAUNCH_FAILED",
  });

  it("dcb_tc_097 the line shows the error of a relaunch while the plan waits for its confirmation", async () => {
    server.answer(RESUME_DELIVERY, LAUNCH_FAILED);
    const view = viewOf(121, ENDED);
    view.record.phase = "awaiting_confirmation";
    renderTab(view);
    expect(document.querySelector('[data-region="needs-you"]')).toBeNull();

    await userEvent
      .setup()
      .click(within(line()).getByRole("button", { name: "Start the host again" }));

    expect(await within(line()).findByRole("alert")).toHaveTextContent(
      "The delivery session did not start: spawn ENOENT",
    );
  });

  it("dcb_tc_097 the line shows the error of a relaunch while the digest takes the place of the board", async () => {
    server.answer(RESUME_DELIVERY, LAUNCH_FAILED);
    renderWithProviders(
      <V3DeliveryTab
        view={viewOf(121, ENDED)}
        projectId="demo"
        benchId={4}
        agentPluginId="agent-x"
        initialView={{ name: "digest" }}
        onOpenTerminal={vi.fn()}
      />,
    );
    expect(document.querySelector('[data-region="needs-you"]')).toBeNull();

    await userEvent
      .setup()
      .click(within(line()).getByRole("button", { name: "Start the host again" }));

    expect(await within(line()).findByRole("alert")).toHaveTextContent(
      "The delivery session did not start: spawn ENOENT",
    );
  });

  it("dcb_tc_097 the line shows no error of a relaunch while the strip shows it", async () => {
    server.answer(RESUME_DELIVERY, LAUNCH_FAILED);
    renderTab(viewOf(121, ENDED));

    await userEvent
      .setup()
      .click(within(line()).getByRole("button", { name: "Start the host again" }));

    expect(await within(strip()).findByRole("alert")).toHaveTextContent(
      "The delivery session did not start: spawn ENOENT",
    );
    expect(within(line()).queryByRole("alert")).toBeNull();
  });

  it("dcb_wu_012 a resume from the panel Delivery control of the steer screen opens the model dialog too", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, UNDECLARED);
    const view = viewOf(0, NONE);
    view.record.phase = "wound_down";
    renderTab(view, { agentParams: { model: "model-gone" } });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Steer and control" }));
    const panel = screen.getByTestId("lifecycle-bar");
    await user.click(within(panel).getByRole("button", { name: "Resume" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByTestId("relaunch-plugin-error")).toHaveTextContent(UNDECLARED_ERROR);
    // The dialog shows the error, so the panel does not.
    expect(screen.queryByTestId("lifecycle-error")).toBeNull();
    expect(server.requests(SEND_DELIVERY_V3_CONTROL)).toEqual([
      {
        path: "/projects/demo/benches/4/delivery/v3/controls",
        body: { kind: "resume", target: null, data: {} },
      },
    ]);
  });
});
