// The panel "Delivery control" of the steer screen and the final approval of
// the strip (DCB-WU-012): the switch of the mode, the pause, the resume, the
// wind-down and the approval go to the kernel as one control each, show as
// sent, and the header shows the phase and the mode once the kernel applied
// them.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import type { DeliveryV3SessionView, DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { renderWithProviders } from "../../test/renderWithProviders";
import LifecycleBar, { MODE_NOTE, PAUSE_NOTE } from "./LifecycleBar";
import { deliveryV3Record } from "../../../../shared/test/delivery";
import { v3View, v3Tab, sentV3Controls } from "../../test/delivery-v3";
import { v3Control } from "../../../../shared/test/delivery-v3";
import { refusal, server } from "../../test/fake-server";

const SEND_DELIVERY_V3_CONTROL = "POST /projects/:projectId/benches/:benchId/delivery/v3/controls";

beforeEach(() => {
  server.answer(
    "GET /projects/:projectId/benches/:benchId/testbench/plan",
    refusal(404, { error: "no plan" }),
  );
});

const LIVE: DeliveryV3SessionView = { id: "host-1", state: "live", attention: null };
const ENDED: DeliveryV3SessionView = { id: "host-1", state: "ended", attention: null };

// The tab open on the steer screen, which holds the panel of the controls.
const steerTab = (view: DeliveryV3View) => v3Tab(view, { initialView: { name: "steer" } });

const header = () => screen.getByTestId("v3-header");
const bar = () => screen.getByTestId("lifecycle-bar");

async function press(name: string) {
  await userEvent.click(within(bar()).getByRole("button", { name }));
  await waitFor(() =>
    expect(within(bar()).getByTestId("lifecycle-control")).toHaveAttribute(
      "data-control-status",
      "sent",
    ),
  );
}

describe("DCB-TC-087: switch the mode of a delivery", () => {
  it("test_dcb_tc_087_the_switch_sends_mode_switch_auto_shows_as_sent_then_applied_and_the_header_shows_auto", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 1 });
    const running = deliveryV3Record({ phase: "running", mode: "attended" });
    const { rerender } = renderWithProviders(steerTab(v3View(running, { session: LIVE })));
    expect(header()).toHaveTextContent("attended mode");
    await press("Switch to auto");
    expect(sentV3Controls()).toEqual([
      { kind: "mode.switch", target: null, data: { mode: "auto" } },
    ]);
    expect(within(bar()).getByTestId("lifecycle-control")).toHaveTextContent(
      "mode.switch to auto sent",
    );

    rerender(
      steerTab(
        v3View(
          deliveryV3Record({
            phase: "running",
            mode: "auto",
            controls: { handled_seq: 1, refused: [] },
          }),
          { history: [v3Control(1, "mode.switch", { mode: "auto" })], session: LIVE },
        ),
      ),
    );
    expect(within(bar()).getByTestId("lifecycle-control")).toHaveAttribute(
      "data-control-status",
      "applied",
    );
    expect(screen.getByTestId("v3-header-mode")).toHaveTextContent("auto mode");
    expect(header()).toHaveAttribute("data-mode", "auto");
    expect(within(bar()).getByRole("button", { name: "Switch to attended" })).toBeVisible();
  });
});

describe("DCB-TC-088: pause a delivery", () => {
  it("test_dcb_tc_088_the_pause_sends_one_pause_and_the_paused_header_offers_the_resume_and_no_pause", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 1 });
    const { rerender } = renderWithProviders(
      steerTab(v3View(deliveryV3Record({ phase: "running" }), { session: LIVE })),
    );
    await press("Pause");
    expect(sentV3Controls()).toEqual([{ kind: "pause", target: null, data: {} }]);
    // A second press waits for the kernel: the pause is sent once.
    expect(within(bar()).getByRole("button", { name: "Pause" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(within(bar()).getByRole("button", { name: "Wind down" })).not.toHaveAttribute(
      "aria-disabled",
    );

    rerender(
      steerTab(
        v3View(deliveryV3Record({ phase: "paused", controls: { handled_seq: 1, refused: [] } }), {
          history: [v3Control(1, "pause")],
          session: LIVE,
        }),
      ),
    );
    expect(screen.getByTestId("v3-header-phase")).toHaveTextContent("paused");
    expect(header()).toHaveAttribute("data-phase", "paused");
    expect(within(bar()).getByRole("button", { name: "Resume" })).toBeVisible();
    expect(within(bar()).queryByRole("button", { name: "Pause" })).toBeNull();
    expect(within(bar()).getByTestId("lifecycle-control")).toHaveTextContent("pause applied.");
  });
});

describe("DCB-TC-089: resume a paused delivery", () => {
  it("test_dcb_tc_089_the_resume_sends_one_resume_starts_no_second_host_and_the_header_shows_running", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 2 });
    const paused = deliveryV3Record({ phase: "paused", controls: { handled_seq: 1, refused: [] } });
    const { rerender } = renderWithProviders(
      steerTab(v3View(paused, { history: [v3Control(1, "pause")], session: LIVE })),
    );
    await press("Resume");
    expect(sentV3Controls()).toEqual([{ kind: "resume", target: null, data: {} }]);
    // The live host reads the resume: the bench starts no session of its own.
    expect(server.requests("POST /projects/:projectId/benches/:benchId/delivery/resume")).toEqual(
      [],
    );

    rerender(
      steerTab(
        v3View(deliveryV3Record({ phase: "running", controls: { handled_seq: 2, refused: [] } }), {
          history: [v3Control(1, "pause"), v3Control(2, "resume")],
          session: LIVE,
        }),
      ),
    );
    expect(screen.getByTestId("v3-header-phase")).toHaveTextContent("running");
    expect(within(bar()).getByTestId("lifecycle-control")).toHaveTextContent("resume applied.");
    expect(within(bar()).getByRole("button", { name: "Pause" })).toBeVisible();
  });
});

describe("DCB-TC-090: wind down a delivery", () => {
  it("test_dcb_tc_090_the_wind_down_sends_one_wind_down_and_the_bench_shows_each_phase_with_a_resume_at_wound_down", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 1 });
    const { rerender } = renderWithProviders(
      steerTab(v3View(deliveryV3Record({ phase: "running" }), { session: LIVE })),
    );
    await press("Wind down");
    expect(sentV3Controls()).toEqual([{ kind: "wind_down", target: null, data: {} }]);

    const handled = { handled_seq: 1, refused: [] };
    rerender(
      steerTab(
        v3View(deliveryV3Record({ phase: "winding_down", controls: handled }), {
          history: [v3Control(1, "wind_down")],
          session: LIVE,
        }),
      ),
    );
    expect(screen.getByTestId("v3-header-phase")).toHaveTextContent("winding down");
    expect(within(bar()).queryByRole("button", { name: "Resume" })).toBeNull();

    rerender(
      steerTab(
        v3View(deliveryV3Record({ phase: "wound_down", controls: handled }), {
          history: [v3Control(1, "wind_down")],
          session: ENDED,
        }),
      ),
    );
    expect(screen.getByTestId("v3-header-phase")).toHaveTextContent("wound down");
    expect(within(bar()).getByRole("button", { name: "Resume" })).toBeVisible();
    expect(within(bar()).queryByRole("button", { name: "Pause" })).toBeNull();
    expect(within(bar()).queryByRole("button", { name: "Wind down" })).toBeNull();
  });
});

describe("DCB-TC-105: resume a delivery after a wind-down", () => {
  it("test_dcb_tc_105_the_resume_of_a_wound_down_delivery_sends_one_resume_and_the_control_shows_applied", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 2 });
    const wound = deliveryV3Record({
      phase: "wound_down",
      controls: { handled_seq: 1, refused: [] },
    });
    const { rerender } = renderWithProviders(
      steerTab(v3View(wound, { history: [v3Control(1, "wind_down")], session: ENDED })),
    );
    expect(screen.getByTestId("v3-header-phase")).toHaveTextContent("wound down");
    await press("Resume");
    // One control; the server starts the host with it (routes/delivery-v3-controls.ts).
    expect(sentV3Controls()).toEqual([{ kind: "resume", target: null, data: {} }]);
    expect(server.requests("POST /projects/:projectId/benches/:benchId/delivery/resume")).toEqual(
      [],
    );

    rerender(
      steerTab(
        v3View(deliveryV3Record({ phase: "running", controls: { handled_seq: 2, refused: [] } }), {
          history: [v3Control(1, "wind_down"), v3Control(2, "resume")],
          session: LIVE,
        }),
      ),
    );
    expect(screen.getByTestId("v3-header-phase")).toHaveTextContent("running");
    expect(within(bar()).getByTestId("lifecycle-control")).toHaveAttribute(
      "data-control-status",
      "applied",
    );
  });

  it("dcb_wu_012_a_wound_down_resume_whose_host_stopped_before_it_read_can_be_sent_again", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 2 });
    const wound = deliveryV3Record({
      phase: "wound_down",
      controls: { handled_seq: 1, refused: [] },
    });
    renderWithProviders(
      steerTab(
        v3View(wound, {
          history: [v3Control(1, "wind_down"), v3Control(2, "resume")],
          session: ENDED,
        }),
      ),
    );
    // The resume is sent and the record stays wound_down: no stopped host
    // shows, so the resume is the only way on.
    expect(within(bar()).getByTestId("lifecycle-control")).toHaveAttribute(
      "data-control-status",
      "sent",
    );
    expect(within(bar()).getByRole("button", { name: "Resume" })).not.toHaveAttribute(
      "aria-disabled",
    );
  });

  it("dcb_wu_012_a_refused_start_of_the_host_shows_its_error", async () => {
    server.answer(
      SEND_DELIVERY_V3_CONTROL,
      refusal(409, {
        error: "The delivery is wound_down and the delivery session of this bench is still running",
        code: "DELIVERY_SESSION_LIVE",
        state: "wound_down",
      }),
    );
    renderWithProviders(
      steerTab(v3View(deliveryV3Record({ phase: "wound_down" }), { session: LIVE })),
    );
    await userEvent.click(within(bar()).getByRole("button", { name: "Resume" }));
    expect(await within(bar()).findByTestId("lifecycle-error")).toHaveTextContent(
      "the delivery session of this bench is still running",
    );
    // Only a refused model opens the model dialog.
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("DCB-TC-092: give the final approval only in its phase", () => {
  it("test_dcb_tc_092_the_approval_shows_only_in_awaiting_approval_sends_a_null_target_and_complete_offers_no_control", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 1 });
    const verifying = deliveryV3Record({
      phase: "verifying",
      gates: [{ unit: "WU-007", status: "running", passed: 2, failed: 0, undecided: 2 }],
    });
    const { rerender } = renderWithProviders(v3Tab(v3View(verifying, { session: LIVE })));
    // 1. No final approval while a gate has not passed.
    expect(screen.queryByTestId("needs-you-approve")).toBeNull();
    expect(screen.queryByRole("button", { name: /approval/i })).toBeNull();

    // 2. The kernel writes awaiting_approval: the strip has the approval.
    const passed = [
      { unit: "WU-007", status: "passed" as const, passed: 4, failed: 0, undecided: 0 },
    ];
    rerender(
      v3Tab(
        v3View(deliveryV3Record({ phase: "awaiting_approval", gates: passed }), { session: LIVE }),
      ),
    );
    const item = document.querySelector('[data-testid="needs-you-item"][data-kind="approval"]');
    expect(item).not.toBeNull();
    expect(document.querySelector('[data-region="summary"]')).toHaveAttribute(
      "data-phase",
      "awaiting_approval",
    );
    expect(document.querySelector('[data-region="stack-board"]')).toBeNull();
    // The operator approves what the delivery made: each fact has its value.
    const gate = screen.getByText("Gate WU-007");
    expect(gate.nextElementSibling).toHaveTextContent("4 of 4 cases met");
    await userEvent.click(screen.getByRole("button", { name: "Give the final approval" }));
    await waitFor(() =>
      expect(sentV3Controls()).toEqual([{ kind: "approval", target: null, data: {} }]),
    );
    expect(await screen.findByTestId("needs-you-approval-state")).toHaveAttribute(
      "data-control-status",
      "sent",
    );
    // A second press waits for the kernel: the approval is sent once.
    expect(screen.getByRole("button", { name: "Give the final approval" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    // 3. The kernel writes complete: the bench shows it and offers no control.
    rerender(
      v3Tab(
        v3View(
          deliveryV3Record({
            phase: "complete",
            gates: passed,
            controls: { handled_seq: 1, refused: [] },
          }),
          { history: [v3Control(1, "approval")], session: ENDED },
        ),
      ),
    );
    const summary = document.querySelector('[data-region="summary"]');
    expect(summary).toHaveAttribute("data-phase", "complete");
    expect(summary).toHaveTextContent("What the delivery made");
    // A complete delivery takes no message: the summary is beside the cost and
    // the time only.
    expect(screen.queryByTestId("v3-talk")).toBeNull();
    expect(screen.queryByTestId("v3-rail-decisions")).toBeNull();
    expect(screen.getByTestId("v3-cost-time")).toBeInTheDocument();
    expect(document.querySelector('[data-region="needs-you"]')).toBeNull();
    // The header links to no steer screen: it has nothing for the phase.
    expect(screen.queryByTestId("v3-open-steer")).toBeNull();
    expect(screen.queryByTestId("lifecycle-bar")).toBeNull();
    const names = screen.queryAllByRole("button").map((button) => button.textContent ?? "");
    for (const v3Control of ["Steer", "Pause", "Resume", "Wind down", "Switch", "approval"]) {
      expect(
        names.some((name) => name.includes(v3Control)),
        v3Control,
      ).toBe(false);
    }
    // The complete screen has no talk, so it has no message field.
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  });
});

describe("the controls of a new delivery on the bench", () => {
  it("dcb_wu_012_a_control_of_the_last_delivery_makes_no_button_of_the_new_one_wait", async () => {
    server.answer(SEND_DELIVERY_V3_CONTROL, { control_seq: 7 });
    const { rerender } = renderWithProviders(
      steerTab(v3View(deliveryV3Record({ phase: "running" }), { session: LIVE })),
    );
    await press("Pause");
    expect(within(bar()).getByRole("button", { name: "Pause" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    rerender(
      steerTab(
        v3View(deliveryV3Record({ phase: "running", delivery_id: "demo-delivery-4" }), {
          session: LIVE,
        }),
      ),
    );
    expect(within(bar()).getByRole("button", { name: "Pause" })).not.toHaveAttribute(
      "aria-disabled",
    );
    expect(within(bar()).queryByTestId("lifecycle-control")).toBeNull();
  });
});

describe("the final approval beside a stopped host", () => {
  it("dcb_wu_012_the_relaunch_keeps_the_one_primary_button_of_the_strip", () => {
    const base = deliveryV3Record();
    const waiting = deliveryV3Record({
      phase: "awaiting_approval",
      host: { ...base.host, run_seen_at: "2026-12-15T09:00:00Z" },
      updated_at: "2026-12-15T09:40:00Z",
    });
    renderWithProviders(v3Tab(v3View(waiting, { session: ENDED })));
    const kinds = screen
      .getAllByTestId("needs-you-item")
      .map((item) => item.getAttribute("data-kind"));
    expect(kinds).toEqual(expect.arrayContaining(["stopped", "approval"]));
    const strip = document.querySelector('[data-region="needs-you"]') as HTMLElement;
    const primaries = within(strip)
      .getAllByRole("button")
      .filter((button) => button.className.split(/\s+/).includes("bg-accent"));
    expect(primaries.map((button) => button.textContent)).not.toContain("Give the final approval");
    expect(screen.getByRole("button", { name: "Give the final approval" })).not.toHaveAttribute(
      "aria-disabled",
    );
  });
});

describe("the panel on its own", () => {
  it("dcb_wu_012_offers_in_each_phase_only_the_controls_that_it_permits", () => {
    const cases: Array<[DeliveryV3Record["phase"], string[]]> = [
      ["planning", ["Switch to auto"]],
      ["awaiting_confirmation", ["Switch to auto", "Wind down"]],
      ["running", ["Switch to auto", "Pause", "Wind down"]],
      ["paused", ["Switch to auto", "Resume", "Wind down"]],
      ["winding_down", ["Switch to auto"]],
      ["wound_down", ["Resume"]],
      ["verifying", ["Switch to auto", "Pause", "Wind down"]],
      ["awaiting_approval", ["Switch to auto"]],
      ["complete", []],
    ];
    for (const [phase, buttons] of cases) {
      const { unmount } = renderWithProviders(
        <LifecycleBar
          view={v3View(deliveryV3Record({ phase }), { session: LIVE })}
          projectId="demo"
          benchId={4}
        />,
      );
      const names = screen.queryAllByRole("button").map((button) => button.textContent);
      expect(names, phase).toEqual(buttons);
      // The panel names the mode beside its switch.
      expect(screen.getByTestId("lifecycle-mode")).toHaveTextContent("attended");
      unmount();
    }
  });

  it("says what the mode, the pause and the wind-down do", () => {
    renderWithProviders(
      <LifecycleBar
        view={v3View(deliveryV3Record({ phase: "running" }), { session: LIVE })}
        projectId="demo"
        benchId={4}
      />,
    );
    expect(bar()).toHaveTextContent(MODE_NOTE);
    expect(bar()).toHaveTextContent(PAUSE_NOTE);
    expect(within(bar()).getByRole("heading", { name: "Delivery control" })).toBeVisible();
  });

  it("says that a complete delivery takes no control", () => {
    renderWithProviders(
      <LifecycleBar
        view={v3View(deliveryV3Record({ phase: "complete" }), { session: LIVE })}
        projectId="demo"
        benchId={4}
      />,
    );
    expect(screen.getByTestId("lifecycle-none")).toHaveTextContent(
      "The phase complete takes no control of the delivery.",
    );
  });
});
