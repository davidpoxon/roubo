// What the host session asks of the operator, in the line "Main session" and
// the strip of the v3 Delivery tab (DCB-FR-054; DCB-TC-101, DCB-TC-102).
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { DeliveryV3SessionView, DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { renderWithProviders } from "../../test/renderWithProviders";
import SessionLine from "./SessionLine";
import { v3Tab } from "../../test/delivery-v3";
import { screenView } from "../../../../shared/test/delivery-v3";

function withSession(session: DeliveryV3SessionView): DeliveryV3View {
  return { ...screenView("delivery"), session };
}

const SINCE = "2026-12-15T09:39:52Z";

function lineState(): string | null {
  return document.querySelector('[data-region="main-session"]')?.getAttribute("data-state") ?? null;
}

function stripKinds(): Array<string | null> {
  return screen.queryAllByTestId("needs-you-item").map((item) => item.getAttribute("data-kind"));
}

function pulses(): boolean {
  return screen.getByTestId("session-state").querySelector(".animate-status-pulse") !== null;
}

describe("DCB-TC-101 the line and the strip of a host that asks", () => {
  it("dcb_tc_101 the session-asks screen shows the line in the state asks and the permission request first", () => {
    renderWithProviders(v3Tab(screenView("session-asks")));
    expect(lineState()).toBe("asks");
    expect(screen.getByTestId("session-state").textContent).toBe(
      "Asks for a permission in the terminal",
    );
    expect(pulses()).toBe(true);
    expect(stripKinds()[0]).toBe("permission");
    const item = screen.getAllByTestId("needs-you-item")[0];
    expect(item).toHaveTextContent("The main session asks for a permission");
    // The operator cannot answer here, so the item says where.
    expect(item).toHaveTextContent("It can do no new work until you answer in the terminal.");
  });

  it("dcb_tc_101 an answer ends asks: the next view with no attention shows no asks", () => {
    const { rerender } = renderWithProviders(
      <SessionLine
        view={withSession({ id: "s-1", state: "live", attention: { kind: "asks", since: SINCE } })}
        countOn={false}
      />,
    );
    expect(lineState()).toBe("asks");
    rerender(
      <SessionLine
        view={withSession({ id: "s-1", state: "live", attention: null })}
        countOn={false}
      />,
    );
    expect(lineState()).not.toBe("asks");
    expect(pulses()).toBe(false);
  });

  it("dcb_tc_101 an idle host shows idle and no permission request", () => {
    renderWithProviders(
      v3Tab(withSession({ id: "s-1", state: "live", attention: { kind: "idle", since: SINCE } })),
    );
    expect(lineState()).toBe("idle");
    expect(screen.getByTestId("session-state").textContent).toBe("Waits at its prompt");
    expect(pulses()).toBe(false);
    expect(stripKinds()).not.toContain("permission");
  });
});

describe("DCB-TC-102 a host with no known attention", () => {
  it("dcb_tc_102 the line shows no state asks and the strip no permission request", () => {
    renderWithProviders(v3Tab(withSession({ id: "s-1", state: "live", attention: null })));
    expect(lineState()).not.toBe("asks");
    expect(stripKinds()).not.toContain("permission");
  });
});
