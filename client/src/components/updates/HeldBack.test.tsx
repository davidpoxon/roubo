import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";
import type { UpdatesState } from "@roubo/shared/update-contracts";
import { expectNoAxeFindings } from "../../test/axe";
import {
  installUpdater,
  LATER_BUILD,
  renderUpdatesPage,
  target,
  UP_TO_DATE,
} from "../../test/updates";

// The update page on 0.5.2 after a return from 0.6.1, with a fake updater behind it.

afterEach(() => vi.unstubAllGlobals());

const LEFT = { ...target("0.6.1", "2026-12-21T09:00:00Z"), held: true };
const BETWEEN = { ...target("0.6.0", "2026-12-07T09:00:00Z"), held: true };
const EARLIER = target("0.5.1", "2026-09-19T09:00:00Z");
const STATE: UpdatesState = {
  ...UP_TO_DATE,
  running: { version: "0.5.2", kind: "stable", buildDate: "2026-09-22T09:00:00Z" },
  returnedFrom: { version: "0.6.1", kind: "stable", buildDate: LEFT.buildDate },
  targets: [LEFT, BETWEEN, EARLIER],
};
const REASON = "Roubo does not install this release by itself, because you returned from 0.6.1.";

const row = (version: string) =>
  within(screen.getByRole("list", { name: "Releases" })).getByRole("button", {
    name: new RegExp(`^${version.replaceAll(".", "\\.")}`),
  });
const details = (version: string) => screen.getByRole("region", { name: version });
const install = () => screen.getByRole("button", { name: "Install 0.6.1" });

async function openPage(state: UpdatesState) {
  const updater = installUpdater(state);
  const { container } = renderUpdatesPage();
  await screen.findByRole("status");
  return { ...updater, container };
}

describe("the builds that Roubo holds back after a return", () => {
  it("PU-TC-050 have a mark, the reason and a button that installs them", async () => {
    const { chooseTarget, container } = await openPage(STATE);
    expect(screen.getByRole("status")).toHaveTextContent(/ 2 builds are held back\.$/);
    for (const version of ["0.6.1", "0.6.0"]) expect(row(version)).toHaveTextContent("held back");
    for (const version of ["0.5.2", "0.5.1"]) {
      expect(row(version)).not.toHaveTextContent("held back");
    }

    await userEvent.click(row("0.6.1"));
    expect(details("0.6.1")).toHaveTextContent(REASON);
    expectNoAxeFindings(await axe(container));
    await userEvent.click(install());
    expect(chooseTarget.mock.calls).toEqual([["0.6.1"]]);
  });

  it("are not held back any more once the user chose one, and the focus is not lost", async () => {
    const { push, chooseTarget } = await openPage(STATE);
    await userEvent.click(install());
    // A check that runs during the download changes nothing of it.
    for (const phase of ["downloading", "checking"] as const) {
      push({ ...STATE, phase, wanted: LEFT });
      expect(row("0.6.1")).not.toHaveTextContent("held back");
      expect(row("0.6.0")).toHaveTextContent("held back");
      expect(details("0.6.1")).not.toHaveTextContent(REASON);
      expect(install()).toHaveFocus();
      expect(install()).toHaveAttribute("aria-disabled", "true");
    }
    push({ ...STATE, phase: "ready", wanted: LEFT, ready: LEFT });
    expect(screen.queryByRole("button", { name: "Install 0.6.1" })).not.toBeInTheDocument();
    expect(
      screen.getByText("This release is downloaded. It applies at Apply now or when you quit."),
    ).toHaveFocus();
    expect(chooseTarget).toHaveBeenCalledTimes(1);
  });

  it("stay open with their button when a check finds a newer build to download", async () => {
    const { push } = await openPage(STATE);
    await userEvent.click(install());
    push({ ...STATE, phase: "downloading", wanted: LEFT });
    const targets = [target("0.6.2", LATER_BUILD.buildDate), ...STATE.targets];
    push({ ...STATE, phase: "downloading", targets, offered: LATER_BUILD, wanted: LATER_BUILD });
    expect(details("0.6.1")).toHaveTextContent(REASON);
    expect(install()).toHaveFocus();
    expect(install()).not.toHaveAttribute("aria-disabled", "true");
  });

  it("can be chosen again after the download failed, and not while a return downloads", async () => {
    const error = { reason: "download-failed", message: "No space." } as const;
    const { push } = await openPage({ ...STATE, phase: "failed", wanted: LEFT, error });
    // Roubo tries the download again within the hour, so it does not hold the build back.
    expect(details("0.6.1")).not.toHaveTextContent(REASON);
    expect(install()).not.toHaveAttribute("aria-disabled", "true");
    push({ ...STATE, phase: "downloading", wanted: EARLIER });
    expect(install()).toHaveAttribute("aria-disabled", "true");
  });

  it("are counted as one build when there is one", async () => {
    await openPage({ ...STATE, targets: [LEFT] });
    expect(screen.getByRole("status")).toHaveTextContent(/ 1 build is held back\.$/);
  });
});
