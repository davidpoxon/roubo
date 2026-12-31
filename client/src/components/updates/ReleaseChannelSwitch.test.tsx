import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";
import type { UpdatesState } from "@roubo/shared/update-contracts";
import { expectNoAxeFindings } from "../../test/axe";
import { installUpdater, openDialog, renderUpdatesPage, UP_TO_DATE } from "../../test/updates";

afterEach(() => {
  vi.unstubAllGlobals();
});

const ON_EDGE: UpdatesState = { ...UP_TO_DATE, channel: "edge" };
const DRAFT = {
  version: "0.6.2-rc.a1b2c3d",
  kind: "draft",
  buildDate: "2026-12-27T09:00:00Z",
  size: 142_000_000,
} as const;

const radio = (name: "Stable" | "Edge") => screen.getByRole("radio", { name });

const openConfirm = () => openDialog("radio", "Edge", "Switch to the edge release channel?");

describe("ReleaseChannelSwitch", () => {
  it("PU-TC-036 shows the release channel switch with stable selected", async () => {
    installUpdater(UP_TO_DATE);
    renderUpdatesPage();
    const group = await screen.findByRole("radiogroup", { name: "Release channel" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map(({ textContent }) => textContent)).toEqual(["Stable", "Edge"]);
    expect(radio("Stable")).toBeChecked();
    expect(radio("Edge")).not.toBeChecked();
    expect(group).toHaveAccessibleDescription("You get each stable release.");
  });

  it("PU-TC-038 switches to the edge release channel only after a confirm", async () => {
    const { push, setChannel } = installUpdater(UP_TO_DATE);
    renderUpdatesPage();
    const dialog = await openConfirm();
    for (const line of [
      "A draft build is signed, the same as a stable release.",
      "Nobody reviewed the notes of a draft build.",
      "A draft build can have faults.",
    ]) {
      expect(dialog.getByText(line)).toBeInTheDocument();
    }
    expect(setChannel).not.toHaveBeenCalled();

    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(radio("Stable")).toBeChecked();
    expect(setChannel).not.toHaveBeenCalled();

    const again = await openConfirm();
    await userEvent.click(again.getByRole("button", { name: "Switch to edge" }));
    expect(setChannel.mock.calls).toEqual([["edge"]]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    push({ ...ON_EDGE, phase: "downloading", offered: DRAFT, wanted: DRAFT });
    expect(radio("Edge")).toBeChecked();
    expect(
      screen.getByText(/^You get each draft build before it becomes a stable release\./),
    ).toBeInTheDocument();
  });

  it("switches to stable with no dialog", async () => {
    const { setChannel } = installUpdater(ON_EDGE);
    renderUpdatesPage();
    await userEvent.click(await screen.findByRole("radio", { name: "Stable" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(setChannel.mock.calls).toEqual([["stable"]]);
    // The updater decides, and it has pushed no other channel.
    expect(radio("Edge")).toBeChecked();
  });

  it("does nothing on a press of the selected channel", async () => {
    const { push, setChannel } = installUpdater(UP_TO_DATE);
    renderUpdatesPage();
    await userEvent.click(await screen.findByRole("radio", { name: "Stable" }));
    push(ON_EDGE);
    await userEvent.click(radio("Edge"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(setChannel).not.toHaveBeenCalled();
  });

  it("starts with the focus on Cancel, closes on Escape, and has no axe violation", async () => {
    const { setChannel } = installUpdater(UP_TO_DATE);
    renderUpdatesPage();
    const dialog = await openConfirm();
    expect(dialog.getByRole("button", { name: "Cancel" })).toHaveFocus();
    expectNoAxeFindings(await axe(document.body));
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(radio("Edge")).toHaveFocus());
    expect(setChannel).not.toHaveBeenCalled();
  });
});
