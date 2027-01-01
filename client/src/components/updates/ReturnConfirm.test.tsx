import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";
import type { UpdatesState } from "@roubo/shared/update-contracts";
import { expectNoAxeFindings } from "../../test/axe";
import {
  installUpdater,
  openDialog,
  renderUpdatesPage,
  target,
  UP_TO_DATE,
} from "../../test/updates";

afterEach(() => vi.unstubAllGlobals());

const CLEAN = { ...target("0.6.0", "2026-12-07T09:00:00Z"), size: 142_000_000 };
const LOSING = {
  ...target("0.5.2", "2026-09-22T09:00:00Z"),
  size: 142_000_000,
  drops: ["the saved layout of each bench window", "the order of the pinned projects"],
};
const STATE: UpdatesState = { ...UP_TO_DATE, targets: [CLEAN, LOSING] };

const row = (version: string) =>
  screen.findByRole("button", { name: (name) => name.startsWith(version) });

/** Selects a release in the list, and opens the confirm of a return to it. */
async function openConfirm(version: string) {
  await userEvent.click(await row(version));
  return openDialog("button", `Return to ${version}`, `Return to ${version}?`);
}

describe("ReturnConfirm", () => {
  it("PU-TC-044 says that a return loses nothing, and lets the user step back", async () => {
    const { chooseTarget } = installUpdater(STATE);
    renderUpdatesPage();
    const dialog = await openConfirm("0.6.0");
    expect(dialog.getByText(/Nothing is lost\.$/)).toHaveTextContent(
      "Roubo downloads 0.6.0 first (142 MB). Nothing is lost.",
    );
    expect(dialog.getAllByRole("button").at(-1)).toHaveTextContent(/^Return to 0\.6\.0$/);
    expect(dialog.queryByRole("button", { name: "Return and lose these" })).not.toBeInTheDocument();

    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(chooseTarget).not.toHaveBeenCalled();
  });

  it("names each loss, and downloads the release after the confirm", async () => {
    const { push, chooseTarget } = installUpdater(STATE);
    renderUpdatesPage();
    const dialog = await openConfirm("0.5.2");
    expect(dialog.getByText(/This return loses:$/)).toBeInTheDocument();
    expect(dialog.getAllByRole("listitem").map(({ textContent }) => textContent)).toEqual([
      "The saved layout of each bench window.",
      "The order of the pinned projects.",
    ]);
    for (const line of [
      "A return changes only the state of Roubo. It changes no repository, no plugin and no secret.",
      "An open terminal session may not come back.",
      "Nothing restarts until you select Apply now or quit.",
    ]) {
      expect(dialog.getByText(line)).toBeInTheDocument();
    }
    await userEvent.click(dialog.getByRole("button", { name: "Return and lose these" }));
    expect(chooseTarget.mock.calls).toEqual([["0.5.2"]]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    push({ ...STATE, phase: "downloading", wanted: LOSING });
    expect(await row("0.5.2")).toHaveTextContent("downloading");
    expect(screen.getByRole("status")).toHaveTextContent(
      /^downloading Roubo downloads 0\.5\.2 for the return \(142 MB\)\.$/,
    );
    const button = screen.getByRole("button", { name: "Return to 0.5.2" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    // One return at a time.
    await userEvent.click(await row("0.6.0"));
    await userEvent.click(screen.getByRole("button", { name: "Return to 0.6.0" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("holds the button while a check runs or fails, and frees it when the download fails", async () => {
    const { push } = installUpdater(STATE);
    renderUpdatesPage();
    await userEvent.click(await row("0.6.0"));
    const button = screen.getByRole("button", { name: "Return to 0.6.0" });
    push({ ...STATE, phase: "checking", wanted: LOSING });
    expect(button).toHaveAttribute("aria-disabled", "true");
    const unreachable = { reason: "unreachable", message: "No answer." } as const;
    push({ ...STATE, phase: "failed", wanted: LOSING, error: unreachable });
    expect(button).toHaveAttribute("aria-disabled", "true");
    const notDownloaded = { reason: "download-failed", message: "No download." } as const;
    push({ ...STATE, phase: "failed", wanted: LOSING, error: notDownloaded });
    expect(button).not.toHaveAttribute("aria-disabled", "true");
  });

  it("lets the user return while an update downloads", async () => {
    const wanted = { ...target("0.6.2", "2026-12-29T09:00:00Z"), size: 142_000_000 };
    installUpdater({ ...STATE, phase: "downloading", wanted });
    renderUpdatesPage();
    const dialog = await openConfirm("0.6.0");
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("status")).toHaveTextContent(/Roubo downloads 0\.6\.2 \(142 MB\)\.$/);
  });

  it("starts with the focus on Cancel, closes on Escape, and has no axe violation", async () => {
    installUpdater(STATE);
    renderUpdatesPage();
    const dialog = await openConfirm("0.5.2");
    expect(dialog.getByRole("button", { name: "Cancel" })).toHaveFocus();
    expectNoAxeFindings(await axe(document.body));
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Return to 0.5.2" })).toHaveFocus(),
    );
  });
});
