// The state of a control that the bench sent (DCB-WU-012, DCB-TC-093): sent
// until `controls.handled_seq` reaches it, then applied, or refused with the
// reason of `controls.refused`. The state comes from the record and the
// history of the view, so a reload shows the same state.
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { selectControlEntries } from "@roubo/shared/delivery-v3/selectors/lifecycle";
import { renderWithProviders } from "../../test/renderWithProviders";
import ControlState, { ControlList } from "./ControlState";
import V3DeliveryTab from "./V3DeliveryTab";
import { deliveryV3Record } from "../../../../shared/test/delivery";
import { v3View } from "../../test/delivery-v3";
import { v3Control, v3ControlsOf } from "../../../../shared/test/delivery-v3";

const AT = "2026-12-15T09:40:00Z";
const REASON = "the mode is auto already";

const CONTROLS = [
  v3Control(4, "pause"),
  v3Control(5, "mode.switch", { mode: "auto" }),
  v3Control(6, "steering.note", { note: "Keep it small", units: ["WU-003"] }),
];

const HANDLED_3 = deliveryV3Record(v3ControlsOf(3));
const HANDLED_6 = deliveryV3Record(
  v3ControlsOf(6, [{ source: "bench", seq: 5, kind: "mode.switch", reason: REASON, at: AT }]),
);

function states(): Record<string, string | null> {
  return Object.fromEntries(
    screen
      .getAllByTestId("v3-control-entry")
      .map((entry) => [
        entry.getAttribute("data-control-seq"),
        entry.getAttribute("data-control-status"),
      ]),
  );
}

function list(rec: DeliveryV3Record) {
  const view = v3View(rec, { history: CONTROLS });
  return (
    <ControlList
      entries={selectControlEntries(rec, { controls: view.controls, history: view.history })}
      handled={rec.controls.handled_seq}
    />
  );
}

describe("DCB-TC-093: show a control as sent, as applied and as refused", () => {
  it("test_dcb_tc_093_controls_4_5_and_6_show_as_sent_then_applied_or_refused_and_a_reload_keeps_each_state", () => {
    // 1. A record with handled_seq 3: the three controls are sent.
    const { rerender, unmount } = render(list(HANDLED_3));
    expect(states()).toEqual({ "4": "sent", "5": "sent", "6": "sent" });

    // 2. handled_seq 6, with 5 in refused: 4 and 6 are applied, 5 is refused.
    rerender(list(HANDLED_6));
    expect(states()).toEqual({ "4": "applied", "5": "refused", "6": "applied" });
    const refused = screen
      .getAllByTestId("v3-control-entry")
      .find((entry) => entry.getAttribute("data-control-seq") === "5");
    // The title of the control in words, the reason of the kernel, and the state.
    expect(refused).toHaveTextContent("Mode switch to auto");
    expect(within(refused as HTMLElement).getByTestId("v3-control-reason")).toHaveTextContent(
      REASON,
    );
    expect(refused).toHaveTextContent("refused");
    // The head of the panel names the last control that the kernel handled.
    expect(screen.getByTestId("v3-control-handled")).toHaveTextContent("the kernel has handled 6");

    // 3. A reload: a new page reads the same view, with nothing in its memory.
    unmount();
    render(list(HANDLED_6));
    expect(states()).toEqual({ "4": "applied", "5": "refused", "6": "applied" });
  });

  it("test_dcb_tc_093_the_steer_screen_of_a_reloaded_tab_lists_each_control_with_its_state", () => {
    renderWithProviders(
      <V3DeliveryTab
        view={v3View(HANDLED_6, { history: CONTROLS })}
        projectId="demo"
        benchId={4}
        countOn={false}
        initialView={{ name: "steer" }}
      />,
    );
    expect(states()).toEqual({ "4": "applied", "5": "refused", "6": "applied" });
    // The newest first.
    expect(
      screen
        .getAllByTestId("v3-control-entry")
        .map((entry) => entry.getAttribute("data-control-seq")),
    ).toEqual(["6", "5", "4"]);
    // The bar shows the state of its last control: the switch of the mode, refused.
    expect(screen.getByTestId("lifecycle-control")).toHaveAttribute(
      "data-control-status",
      "refused",
    );
    expect(screen.getByTestId("lifecycle-control")).toHaveTextContent(
      `The kernel refused mode.switch to auto: ${REASON}`,
    );
  });
});

describe("ControlState", () => {
  it("dcb_wu_012_names_the_state_in_text_beside_its_dot", () => {
    render(
      <ControlState
        entry={{
          seq: 7,
          kind: "wind_down",
          target: null,
          data: {},
          summary: "wind_down",
          title: "Wind-down",
          at: null,
          status: "sent",
          reason: null,
        }}
      />,
    );
    const state = screen.getByTestId("control-state");
    expect(state).toHaveAttribute("data-control-status", "sent");
    expect(state).toHaveTextContent("sent");
    expect(state).toHaveTextContent("wind_down sent. The kernel applies it at its next read.");
  });

  it("dcb_wu_012_a_list_with_no_control_says_so", () => {
    render(<ControlList entries={[]} handled={0} />);
    expect(screen.getByTestId("v3-control-list")).toHaveTextContent("You sent no control yet.");
  });
});
