import fs from "node:fs";
import path from "node:path";
import { within } from "@testing-library/dom";
import { userEvent } from "@testing-library/user-event";
// @ts-expect-error jsdom has no types in this repository.
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import type { RecoveryBridge, RecoveryState } from "../recovery-window.js";
import { openRecoveryPage } from "./recovery-page.js";

// The usual texts of each problem are in main-start.test.ts, with their cases.

const HTML = fs.readFileSync(path.join(import.meta.dirname, "recovery.html"), "utf-8");
const FAILED: RecoveryState["problem"] = {
  kind: "failed-step",
  step: 2,
  reason: "state-format.json does not parse",
  isPutBack: false,
};

async function openPage(problem: RecoveryState["problem"], offered?: string) {
  const state: RecoveryState = { running: "0.6.1", problem, offered, logFile: "~/updates.log" };
  const bridge = {
    getState: vi.fn(async () => state),
    chooseTarget: vi.fn(async () => undefined),
    applyNow: vi.fn(async () => undefined),
    tryAgain: vi.fn(async () => undefined),
  } satisfies RecoveryBridge;
  const document = new JSDOM(HTML).window.document as Document;
  await openRecoveryPage(document, bridge);
  return {
    state,
    bridge,
    document,
    page: within(document.body),
    user: userEvent.setup({ document }),
  };
}

const button = (page: Awaited<ReturnType<typeof openPage>>["page"], name: string) =>
  page.getByRole("button", { name });

describe("the page of the recovery window", () => {
  it.each([
    ["Install 0.7.0", { kind: "newer", writtenBy: "0.7.0" }],
    ["Return to 0.7.0", FAILED],
  ] as const)("chooses the build of %s", async (name, problem) => {
    const { page, user, bridge } = await openPage(problem, "0.7.0");
    await user.click(button(page, name));
    expect(bridge.chooseTarget.mock.calls).toEqual([["0.7.0"]]);
  });

  it("offers no build when Roubo knows none", async () => {
    const { page } = await openPage(FAILED);
    expect(page.getAllByRole("button").map(({ textContent }) => textContent)).toEqual([
      "Quit",
      "Try again",
    ]);
  });

  it("does not say that the state is as it was when it is not", async () => {
    const { page } = await openPage(FAILED);
    expect(page.getByText("The update of the state failed")).toBeTruthy();
    expect(page.queryByText("Roubo put your state back as it was.")).toBeNull();
    const server = await openPage({ kind: "server", message: "Error", isStateChanged: true });
    expect(server.page.queryByText("Your state is not changed.")).toBeNull();
  });

  it("shows the text of an error as text", async () => {
    const message = "Error: <b>no port</b>";
    const { page } = await openPage({ kind: "server", message, isStateChanged: false });
    expect(page.getByText(message)).toBeTruthy();
  });

  it("holds its buttons during a try, and then shows the new problem", async () => {
    const { page, user, bridge, state, document } = await openPage(FAILED, "0.6.0");
    let end: () => void = () => undefined;
    bridge.tryAgain.mockReturnValue(new Promise((resolve) => (end = () => resolve(undefined))));
    await user.click(button(page, "Try again"));
    await user.click(button(page, "Try again"));
    await user.click(button(page, "Return to 0.6.0"));
    expect(bridge.tryAgain).toHaveBeenCalledTimes(1);
    expect(bridge.chooseTarget).not.toHaveBeenCalled();

    state.problem = { kind: "server", message: "Error: no port", isStateChanged: false };
    end();
    await vi.waitFor(() =>
      expect(document.activeElement?.textContent).toBe("Roubo could not start"),
    );
    await user.click(button(page, "Try again"));
    expect(bridge.tryAgain).toHaveBeenCalledTimes(2);
  });

  it("closes the window at Quit, which ends Roubo", async () => {
    const { page, user, document } = await openPage(FAILED);
    const close = vi.fn();
    Object.assign(document.defaultView as Window, { close });
    await user.click(button(page, "Quit"));
    expect(close).toHaveBeenCalledTimes(1);
  });
});
