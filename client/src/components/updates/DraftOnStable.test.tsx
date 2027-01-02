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

afterEach(() => vi.unstubAllGlobals());

const TITLE = "You run a draft build";
const ON_STABLE: UpdatesState = {
  ...UP_TO_DATE,
  running: { version: "0.6.2-rc.a1b2c3d", kind: "draft", buildDate: "2026-12-27T09:00:00Z" },
};
const callout = () => screen.queryByText(TITLE);
const textOf = () => screen.getByText(/^You run draft build/).textContent;

describe("DraftOnStable", () => {
  it("PU-TC-039 offers the return to the newest stable release after a switch to stable", async () => {
    const { push, setChannel, chooseTarget } = installUpdater({ ...ON_STABLE, channel: "edge" });
    const { container } = renderUpdatesPage();
    expect(await screen.findByRole("radio", { name: "Edge" })).toBeChecked();
    expect(callout()).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("radio", { name: "Stable" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(setChannel.mock.calls).toEqual([["stable"]]);

    push(ON_STABLE);
    expect(callout()).toBeInTheDocument();
    expect(textOf()).toBe(
      "You run draft build 0.6.2-rc.a1b2c3d. On the stable release channel, Roubo installs nothing by itself. To go back to a stable release, return to 0.6.1 below.",
    );
    // The stable release channel has no draft build, so its newest release is open.
    const details = within(screen.getByRole("region", { name: "0.6.1" }));
    expect(details.getByRole("button", { name: "Return to 0.6.1" })).toBeInTheDocument();
    expect(chooseTarget).not.toHaveBeenCalled();
    expectNoAxeFindings(await axe(container));
  });

  it("names the later stable release that Roubo holds back, and not an older one", async () => {
    installUpdater({
      ...ON_STABLE,
      returnedFrom: { version: "0.6.3-rc.b2c3d4e", kind: "draft" },
      targets: [...UP_TO_DATE.targets, { ...target("0.6.2", LATER_BUILD.buildDate), held: true }],
    });
    renderUpdatesPage();
    expect(await screen.findByText(TITLE)).toBeInTheDocument();
    expect(textOf()).toMatch(/ To go to a stable release, install 0\.6\.2 below\.$/);
  });

  it("names no release when no return is possible", async () => {
    const targets = [{ ...target("0.6.1", "2026-12-21T09:00:00Z"), blocked: true }];
    installUpdater({ ...ON_STABLE, targets });
    renderUpdatesPage();
    expect(await screen.findByText(TITLE)).toBeInTheDocument();
    expect(textOf()).toMatch(/Roubo installs nothing by itself\.$/);
  });

  it("goes while Roubo has a build to install, and is not there for a stable release", async () => {
    const { push } = installUpdater(ON_STABLE);
    renderUpdatesPage();
    expect(await screen.findByText(TITLE)).toBeInTheDocument();
    push({ ...ON_STABLE, phase: "downloading", offered: LATER_BUILD, wanted: LATER_BUILD });
    expect(callout()).not.toBeInTheDocument();
    push(ON_STABLE);
    expect(callout()).toBeInTheDocument();
    push(UP_TO_DATE);
    expect(callout()).not.toBeInTheDocument();
  });
});
