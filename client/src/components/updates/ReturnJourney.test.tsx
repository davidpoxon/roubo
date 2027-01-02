import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";
import type { UpdatesState } from "@roubo/shared/update-contracts";
import { expectNoAxeFindings } from "../../test/axe";
import { server } from "../../test/fake-server";
import {
  installUpdater,
  LATER_BUILD,
  openDialog,
  renderUpdatesPage,
  target,
  UP_TO_DATE,
} from "../../test/updates";

// A return from the update page: its start, its apply and its cancel, with a fake updater.

beforeEach(() => server.answer("GET /running-sessions", []));

afterEach(() => vi.unstubAllGlobals());

const TARGET = {
  ...target("0.5.2", "2026-09-22T09:00:00Z"),
  size: 142_000_000,
  drops: ["the saved layout of each bench window"],
};
const STATE: UpdatesState = { ...UP_TO_DATE, targets: [TARGET] };
const RETURN_READY: UpdatesState = { ...STATE, phase: "ready", wanted: TARGET, ready: TARGET };
const APPLY_TITLE = "Restart Roubo to return to 0.5.2?";

const row = () =>
  within(screen.getByRole("list", { name: "Releases" })).getByRole("button", { name: /^0\.5\.2/ });
const button = (name: string) => screen.getByRole("button", { name });

describe("a return from the update page", () => {
  it("PU-TC-043 a tester returns to an earlier version from the update page", async () => {
    const { push, chooseTarget, applyNow, getNotes } = installUpdater(STATE);
    getNotes.mockResolvedValue({ version: "0.5.2", reviewed: true, body: "## Fixed\n- A note." });
    renderUpdatesPage();
    await screen.findByRole("status");
    await userEvent.click(row());
    const details = within(screen.getByRole("region", { name: "0.5.2" }));
    expect(await details.findByText("A note.")).toBeInTheDocument();

    const confirm = await openDialog("button", "Return to 0.5.2", "Return to 0.5.2?");
    expect(confirm.getByText(/This return loses:$/)).toBeInTheDocument();
    for (const line of [
      "The saved layout of each bench window.",
      "A return changes only the state of Roubo. It changes no repository, no plugin and no secret.",
      "An open terminal session may not come back.",
      "Nothing restarts until you select Apply now or quit.",
    ]) {
      expect(confirm.getByText(line)).toBeInTheDocument();
    }
    expect(chooseTarget).not.toHaveBeenCalled();
    await userEvent.click(confirm.getByRole("button", { name: "Return and lose these" }));
    expect(chooseTarget.mock.calls).toEqual([["0.5.2"]]);

    push({ ...STATE, phase: "downloading", wanted: TARGET });
    expect(row()).toHaveTextContent("downloading");
    expect(button("Return to 0.5.2")).toHaveAttribute("aria-disabled", "true");

    push(RETURN_READY);
    // Its button is gone, and the focus is not lost.
    expect(details.getByText("It applies at Apply now or when you quit.")).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent(
      /^ready The return to 0\.5\.2 is ready\. It applies at Apply now or when you quit\.$/,
    );
    expect(row()).toHaveTextContent("return ready");
    expect(button("Cancel return")).toBeInTheDocument();

    const apply = await openDialog("button", "Apply now", APPLY_TITLE);
    expect(
      apply.getByText("This return loses the saved layout of each bench window."),
    ).toBeInTheDocument();
    await apply.findByText(/^No agent session and no terminal runs\./);
    expect(applyNow).not.toHaveBeenCalled();
    await userEvent.click(apply.getByRole("button", { name: "Restart now" }));
    expect(applyNow).toHaveBeenCalledTimes(1);
  });

  it("cancels a ready return at once, and keeps the focus on the button of the next check", async () => {
    const { push, check, cancelReady } = installUpdater(RETURN_READY);
    const { container } = renderUpdatesPage();
    await screen.findByRole("status");
    await userEvent.click(row());
    expect(screen.queryByRole("button", { name: "Return to 0.5.2" })).not.toBeInTheDocument();
    expectNoAxeFindings(await axe(container));

    await userEvent.click(button("Cancel return"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(cancelReady).toHaveBeenCalledTimes(1);
    push(STATE);
    expect(button("Check now")).toHaveFocus();
    expect(button("Return to 0.5.2")).not.toHaveAttribute("aria-disabled", "true");
    expect(check).not.toHaveBeenCalled();
  });

  it("says that a cancel runs, and that a cancel failed", async () => {
    const { push, cancelReady } = installUpdater(RETURN_READY);
    const { container } = renderUpdatesPage();
    await userEvent.click(await screen.findByRole("button", { name: "Cancel return" }));
    push({ ...RETURN_READY, cancel: { version: "0.5.2", phase: "running" } });
    expect(screen.getByRole("status")).toHaveTextContent(
      /^cancelling Roubo cancels the return to 0\.5\.2\.$/,
    );
    expect(button("Cancel return")).toHaveFocus();
    await userEvent.click(button("Cancel return"));
    await userEvent.click(button("Apply now"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    push({ ...RETURN_READY, cancel: { version: "0.5.2", phase: "failed" } });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Roubo could not cancel the return to 0.5.2It still applies at Apply now or when you quit. Select Cancel return to try again.",
    );
    expect(cancelReady).toHaveBeenCalledTimes(1);
    expectNoAxeFindings(await axe(container));
  });

  it("lets the user cancel a ready return also while a check runs", async () => {
    const { cancelReady } = installUpdater({ ...RETURN_READY, phase: "checking" });
    renderUpdatesPage();
    await userEvent.click(await screen.findByRole("button", { name: "Cancel return" }));
    expect(cancelReady).toHaveBeenCalledTimes(1);
  });

  it("lets the user cancel a return that downloads, and one whose download failed", async () => {
    const { push, check, cancelReady } = installUpdater({
      ...STATE,
      phase: "downloading",
      wanted: TARGET,
    });
    renderUpdatesPage();
    await userEvent.click(await screen.findByRole("button", { name: "Cancel return" }));
    const error = { reason: "download-failed", message: "No space." } as const;
    push({ ...STATE, phase: "failed", wanted: TARGET, error });
    await userEvent.click(button("Cancel return"));
    expect(cancelReady).toHaveBeenCalledTimes(2);
    expect(check).not.toHaveBeenCalled();
  });

  it("lets the user cancel a choice that waits for a good check, and the install of a later build", async () => {
    const error = { reason: "unreachable", message: "No host." } as const;
    const { kind, buildDate } = target("0.5.2", "2026-09-22T09:00:00Z");
    const { push, cancelReady } = installUpdater({
      ...STATE,
      phase: "failed",
      error,
      chosen: { version: "0.5.2", kind, buildDate },
    });
    renderUpdatesPage();
    await userEvent.click(await screen.findByRole("button", { name: "Cancel return" }));
    expect(screen.getByRole("status")).toHaveTextContent(
      /Roubo downloads 0\.5\.2 after the next good check\.$/,
    );
    push({
      ...STATE,
      phase: "ready",
      chosen: LATER_BUILD,
      wanted: LATER_BUILD,
      ready: LATER_BUILD,
    });
    await userEvent.click(button("Cancel install"));
    expect(cancelReady).toHaveBeenCalledTimes(2);
  });

  it("asks before the apply of a return that the feed has dropped, and states no loss", async () => {
    installUpdater({ ...RETURN_READY, targets: [] });
    renderUpdatesPage();
    await screen.findByRole("status");
    const apply = await openDialog("button", "Apply now", APPLY_TITLE);
    expect(apply.queryByText(/This return loses/)).not.toBeInTheDocument();
  });
});
