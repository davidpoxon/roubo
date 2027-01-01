import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";
import type { UpdatesState } from "@roubo/shared/update-contracts";
import { expectNoAxeFindings } from "../../test/axe";
import { server } from "../../test/fake-server";
import {
  answerApp,
  LATER_BUILD,
  openDialog,
  READY,
  renderApp,
  row,
  target,
  UP_TO_DATE,
} from "../../test/updates";

// The app with a fake updater. What the updater keeps in `updates.json` between two starts is
// in electron/src/updater-controller.test.ts.

/** The first start of 0.6.2 after an update from 0.6.1. */
const UPDATED: UpdatesState = {
  ...UP_TO_DATE,
  running: { version: "0.6.2", kind: "stable", buildDate: LATER_BUILD.buildDate },
  notesShownFor: "0.6.1",
  targets: [target("0.6.1", "2026-12-21T09:00:00Z"), target("0.6.0", "2026-12-07T09:00:00Z")],
};
const LATER_START: UpdatesState = { ...UPDATED, notesShownFor: "0.6.2" };
const NEXT = { ...LATER_BUILD, version: "0.6.3", buildDate: "2026-12-30T09:00:00Z" };

const button = (name: string) => screen.findByRole("button", { name });
const findNotice = () => screen.findByRole("region", { name: "What is new" });
const queryNotice = () => screen.queryByRole("region", { name: "What is new" });
const details = (version: string) => screen.findByRole("region", { name: version });

describe("WhatsNewNotice", () => {
  beforeEach(() => {
    localStorage.clear();
    answerApp();
  });
  afterEach(() => void vi.unstubAllGlobals());

  it("PU-TC-067 shows one time after an update what is new", async () => {
    const first = renderApp(UPDATED);
    expect(await findNotice()).toHaveTextContent("Roubo is now 0.6.2");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await userEvent.click(await button("See what is new"));
    expect(await screen.findByRole("heading", { name: "Updates" })).toBeInTheDocument();
    expect(within(await details("0.6.2")).getByText("you run this")).toBeInTheDocument();
    expect(within(await details("0.6.2")).getByText("new")).toBeInTheDocument();
    expect(row("0.6.2")).toHaveAttribute("aria-current", "true");
    expect(row("0.6.2")).toHaveAccessibleName(/you run this.*new/);
    expect(first.markNotesShown.mock.calls).toEqual([["0.6.2"]]);
    expect(queryNotice()).not.toBeInTheDocument();
    first.unmount();

    const { getNotes } = renderApp(LATER_START);
    getNotes.mockImplementation(async (version) => ({
      version,
      reviewed: true,
      body: `## New\n- A note of ${version}.`,
    }));
    await userEvent.click(await button("Updates"));
    expect(within(await details("0.6.2")).queryByText("new")).not.toBeInTheDocument();
    expect(queryNotice()).not.toBeInTheDocument();
    await userEvent.click(row("0.6.1"));
    expect(await within(await details("0.6.1")).findByText("A note of 0.6.1.")).toBeInTheDocument();
  });

  it("opens the running release from the update page, and keeps its mark after the answer", async () => {
    const { push } = renderApp({ ...UPDATED, targets: [target("0.6.3", NEXT.buildDate)] });
    await userEvent.click(await button("Updates"));
    await details("0.6.3");
    await userEvent.click(await button("See what is new"));
    // The updater pushes the answer to each window.
    push({ ...LATER_START, targets: [target("0.6.3", NEXT.buildDate)] });
    expect(within(await details("0.6.2")).getByText("new")).toBeInTheDocument();
    expect(row("0.6.2")).toHaveFocus();
  });

  it("leaves a dialog of the update page open when the menu opens that page again", async () => {
    const { openFromMenu } = renderApp(UPDATED);
    await userEvent.click(await button("See what is new"));
    await details("0.6.2");
    await userEvent.click(row("0.6.1"));
    await openDialog("button", "Return to 0.6.1", "Return to 0.6.1?");
    openFromMenu("/updates");
    expect(screen.getByRole("dialog", { name: "Return to 0.6.1?" })).toBeInTheDocument();
  });

  it("shows on its screen of the update page, and tells the updater nothing there", async () => {
    server.answer("GET /projects/demo/benches/fixture/delivery/screens/:screen", {
      screen: "whats-new",
      found: false,
    });
    const { markNotesShown } = renderApp(UP_TO_DATE, "/updates?update-state=whats-new");
    const notice = within(await findNotice());
    expect(within(await details("0.6.2")).getByText("new")).toBeInTheDocument();
    await userEvent.click(notice.getByRole("button", { name: "Close" }));
    expect(queryNotice()).not.toBeInTheDocument();
    expect(markNotesShown).not.toHaveBeenCalled();
  });

  it("goes for good when the user closes it, here or in another window", async () => {
    const { markNotesShown, unmount } = renderApp(UPDATED);
    const field = screen.getByRole("textbox", { name: "A name" });
    await userEvent.click(field);
    await userEvent.click(within(await findNotice()).getByRole("button", { name: "Close" }));
    expect(markNotesShown.mock.calls).toEqual([["0.6.2"]]);
    expect(queryNotice()).not.toBeInTheDocument();
    expect(field).toHaveFocus();
    unmount();

    const { push } = renderApp(UPDATED);
    await findNotice();
    push(LATER_START);
    expect(queryNotice()).not.toBeInTheDocument();
  });

  it("does not show on a new install, after a return, and with no updater", async () => {
    const { push } = renderApp({ ...UPDATED, notesShownFor: undefined });
    await userEvent.click(await button("Updates"));
    await details("0.6.2");
    expect(queryNotice()).not.toBeInTheDocument();
    push({ ...UPDATED, returnedFrom: { version: "0.6.3" } });
    expect(queryNotice()).not.toBeInTheDocument();
    push({ ...UPDATED, support: "none", reason: "platform" });
    expect(queryNotice()).not.toBeInTheDocument();
    push(UPDATED);
    expect(queryNotice()).toBeInTheDocument();
  });

  it("is announced, and has no axe violation beside the notice of a ready build", async () => {
    renderApp({ ...UPDATED, phase: READY.phase, ready: NEXT });
    await findNotice();
    expect(screen.getByRole("region", { name: "Update notice" })).toBeInTheDocument();
    expect(
      screen.getByText("Roubo is now 0.6.2. The update is applied, and your state is updated."),
    ).toHaveAttribute("aria-live", "polite");
    expectNoAxeFindings(await axe(document.body));
  });
});
