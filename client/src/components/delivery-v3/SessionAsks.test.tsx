// @vitest-environment jsdom
// What the host session asks of the operator, in the line "Main session" and
// the strip of the v3 Delivery tab (DCB-FR-054; DCB-TC-101, DCB-TC-102), and
// the regions of the `session-asks` screen (DCB-WU-027).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { parseScreenFixture, screenFixtureView } from "@roubo/shared/delivery-v3/screen-fixture";
import type { DeliveryV3SessionView, DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { renderWithProviders } from "../../test/renderWithProviders";
import SessionLine from "./SessionLine";
import V3DeliveryTab from "./V3DeliveryTab";

const here = path.dirname(fileURLToPath(import.meta.url));
const SCREENS = path.resolve(here, "../../../../shared/delivery-v3/fixtures/screens");

function screenView(screenName: string): DeliveryV3View {
  const raw = JSON.parse(fs.readFileSync(path.join(SCREENS, `${screenName}.json`), "utf8"));
  const parsed = parseScreenFixture(raw);
  if (!parsed.ok) throw new Error(parsed.error);
  const view = screenFixtureView(parsed.fixture);
  if (view.contract !== "v3") throw new Error("not v3");
  return view;
}

function withSession(session: DeliveryV3SessionView): DeliveryV3View {
  return { ...screenView("delivery"), session };
}

const SINCE = "2026-12-15T09:39:52Z";

function tab(view: DeliveryV3View) {
  return renderWithProviders(
    <V3DeliveryTab view={view} projectId="demo" benchId={1} countOn={false} />,
  );
}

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
    tab(screenView("session-asks"));
    expect(lineState()).toBe("asks");
    expect(screen.getByTestId("session-state").textContent).toBe(
      "Asks for a permission in the terminal",
    );
    expect(pulses()).toBe(true);
    expect(stripKinds()[0]).toBe("permission");
    expect(screen.getAllByTestId("needs-you-item")[0]?.textContent).toContain(
      "The main session asks for a permission",
    );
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
    tab(withSession({ id: "s-1", state: "live", attention: { kind: "idle", since: SINCE } }));
    expect(lineState()).toBe("idle");
    expect(screen.getByTestId("session-state").textContent).toBe("Waits at its prompt");
    expect(pulses()).toBe(false);
    expect(stripKinds()).not.toContain("permission");
  });
});

describe("DCB-TC-102 a host with no known attention", () => {
  it("dcb_tc_102 the line shows no state asks and the strip no permission request", () => {
    tab(withSession({ id: "s-1", state: "live", attention: null }));
    expect(lineState()).not.toBe("asks");
    expect(stripKinds()).not.toContain("permission");
  });
});

describe("the session-asks screen", () => {
  it("dcb_wu_027 shows the header, the main session, the strip, the board and the rail, in this order", () => {
    const { container } = tab(screenView("session-asks"));
    expect(
      [...container.querySelectorAll("[data-region]")].map((element) =>
        element.getAttribute("data-region"),
      ),
    ).toEqual(["header", "main-session", "needs-you", "stack-board", "rail"]);
  });
});
