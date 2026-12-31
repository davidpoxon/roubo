import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UpdatesState } from "@roubo/shared/update-contracts";
import { axe } from "vitest-axe";
import { expectNoAxeFindings } from "../test/axe";
import { refusal, server } from "../test/fake-server";
import {
  installUpdater,
  LATER_BUILD,
  READY,
  renderUpdatesPage,
  target,
  UP_TO_DATE,
} from "../test/updates";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 31, 15, 0) });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const status = () => screen.findByRole("status");
const releaseButtons = () => within(screen.getByRole("list", { name: "Releases" }));

describe("UpdatesPage", () => {
  it("PU-TC-025 shows the version, the build date and the release channel of the running build", async () => {
    installUpdater(UP_TO_DATE);
    renderUpdatesPage();
    const head = within(await screen.findByRole("region", { name: "Running build" }));
    expect(head.getByText("Roubo")).toBeInTheDocument();
    expect(head.getByText("0.6.1")).toBeInTheDocument();
    expect(head.getByText("Built 21 December 2026")).toBeInTheDocument();
    const channel = within(screen.getByRole("radiogroup", { name: "Release channel" }));
    expect(channel.getByRole("radio", { name: "Stable" })).toBeChecked();
    expect(channel.getByRole("radio", { name: "Edge" })).not.toBeChecked();
  });

  it("keeps the shown release channel, whatever the user presses", async () => {
    installUpdater(UP_TO_DATE);
    renderUpdatesPage();
    await userEvent.click(await screen.findByRole("radio", { name: "Edge" }));
    expect(screen.getByRole("radio", { name: "Stable" })).toBeChecked();
  });

  it("PU-TC-028 shows the kept time of the last check while a check never ends", async () => {
    const { check, push } = installUpdater(UP_TO_DATE);
    check.mockReturnValue(new Promise(() => undefined));
    renderUpdatesPage();
    expect(await screen.findByText("Checked today at 14:02.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Check now" }));
    expect(check).toHaveBeenCalledTimes(1);
    push({ ...UP_TO_DATE, phase: "checking" });
    expect(await status()).toHaveTextContent("Checked today at 14:02.");
  });

  it("PU-TC-034 announces each change of the state one time and keeps the focus", async () => {
    const { push } = installUpdater(UP_TO_DATE);
    renderUpdatesPage();
    const region = await status();
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(region).toHaveTextContent("up to date Checked today at 14:02.");
    const button = screen.getByRole("button", { name: "Check now" });
    act(() => button.focus());

    const announced: (string | null)[] = [];
    const observer = new MutationObserver(() => announced.push(region.textContent));
    observer.observe(region, { childList: true, characterData: true, subtree: true });
    const states: UpdatesState[] = [
      { ...UP_TO_DATE, phase: "checking" },
      { ...UP_TO_DATE, phase: "downloading", wanted: LATER_BUILD },
      { ...UP_TO_DATE, phase: "ready", ready: LATER_BUILD },
      { ...UP_TO_DATE, phase: "failed", error: { reason: "timeout", message: "No answer." } },
    ];
    for (const [index, state] of states.entries()) {
      push(state);
      await waitFor(() => expect(announced).toHaveLength(index + 1));
      expect(button).toHaveFocus();
    }
    observer.disconnect();
    expect(announced).toEqual([
      "checking Roubo reads the update feed. Checked today at 14:02.",
      "downloading Roubo downloads 0.6.2 (142 MB).",
      "ready 0.6.2 is downloaded. It applies at Apply now or when you quit.",
      "check failed Last good check: today at 14:02.",
    ]);
    // An alert beside the status would announce the failure a second time.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("starts no second check while one runs", async () => {
    const { check } = installUpdater({ ...UP_TO_DATE, phase: "checking" });
    renderUpdatesPage();
    const button = await screen.findByRole("button", { name: "Check now" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(button);
    expect(check).not.toHaveBeenCalled();
  });

  it("PU-TC-026 shows each state of the updater", async () => {
    const { push } = installUpdater(UP_TO_DATE);
    renderUpdatesPage();
    const region = await status();
    const checkNow = screen.getByRole("button", { name: "Check now" });
    expect(within(region).getByText("up to date")).toBeInTheDocument();
    expect(within(region).getByText("Checked today at 14:02.")).toBeInTheDocument();

    push({ ...UP_TO_DATE, phase: "checking" });
    expect(within(region).getByText("checking")).toBeInTheDocument();
    expect(checkNow).toHaveAttribute("aria-disabled", "true");

    push({ ...UP_TO_DATE, phase: "downloading", offered: LATER_BUILD, wanted: LATER_BUILD });
    expect(within(region).getByText("downloading")).toBeInTheDocument();
    expect(checkNow).toHaveAttribute("aria-disabled", "true");
    expect(screen.queryByRole("button", { name: "Apply now" })).not.toBeInTheDocument();

    push({ ...UP_TO_DATE, phase: "ready", ready: LATER_BUILD });
    expect(within(region).getByText("ready")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply now" })).toBeInTheDocument();

    const error = { reason: "timeout", message: "No answer." } as const;
    push({ ...UP_TO_DATE, phase: "failed", error });
    expect(within(region).getByText("check failed")).toBeInTheDocument();
    expect(within(region).getByText("Last good check: today at 14:02.")).toBeInTheDocument();
    expect(screen.getByText("Roubo could not reach the update feed")).toBeInTheDocument();
    expect(checkNow).toBeEnabled();
    expect(checkNow).not.toHaveAttribute("aria-disabled");
  });

  it("marks the release that Roubo downloads in the list and in its details", async () => {
    installUpdater({
      ...UP_TO_DATE,
      phase: "downloading",
      wanted: LATER_BUILD,
      targets: [target("0.6.2", LATER_BUILD.buildDate), ...UP_TO_DATE.targets],
    });
    renderUpdatesPage();
    await status();
    const marked = releaseButtons().getAllByRole("button", { name: /downloading/ });
    expect(marked.map(({ textContent }) => textContent)).toEqual([
      expect.stringContaining("0.6.2"),
    ]);
    const detail = screen.getByRole("region", { name: "0.6.2" });
    expect(within(detail).getByText("downloading")).toBeInTheDocument();
    expect(detail).toHaveTextContent("Roubo downloads this release (142 MB).");
  });

  it("marks the release that is ready in the list and in its details", async () => {
    installUpdater({
      ...READY,
      targets: [target("0.6.2", LATER_BUILD.buildDate), ...UP_TO_DATE.targets],
    });
    renderUpdatesPage();
    await status();
    const marked = releaseButtons().getAllByRole("button", { name: /ready/ });
    expect(marked.map(({ textContent }) => textContent)).toEqual([
      expect.stringContaining("0.6.2"),
    ]);
    const detail = screen.getByRole("region", { name: "0.6.2" });
    expect(within(detail).getByText("ready")).toBeInTheDocument();
    expect(detail).toHaveTextContent(
      "This release is downloaded. It applies at Apply now or when you quit.",
    );
  });

  it("does not call a build up to date before the first check", async () => {
    installUpdater({ ...UP_TO_DATE, checkedAt: undefined });
    renderUpdatesPage();
    expect(await status()).toHaveTextContent("not checked Not checked yet.");
  });

  it("lists each release one time, the newest first, and shows the details of the selected one", async () => {
    installUpdater(UP_TO_DATE);
    renderUpdatesPage();
    await status();
    const buttons = releaseButtons().getAllByRole("button");
    expect(buttons.map(({ textContent }) => textContent)).toEqual([
      expect.stringContaining("0.6.1"),
      expect.stringContaining("0.6.0"),
      expect.stringContaining("0.5.2"),
    ]);
    expect(buttons[0]).toHaveAttribute("aria-current", "true");
    const newest = screen.getByRole("region", { name: "0.6.1" });
    expect(within(newest).getByText("Latest release")).toBeInTheDocument();

    await userEvent.click(buttons[2]);
    const detail = screen.getByRole("region", { name: "0.5.2" });
    expect(within(detail).getByText("Built 22 September 2026")).toBeInTheDocument();
    expect(within(detail).queryByText("Latest release")).not.toBeInTheDocument();
    expect(buttons[2]).toHaveAttribute("aria-current", "true");
    expect(buttons[0]).not.toHaveAttribute("aria-current");
  });

  it("selects a new release when the user selected none, and keeps the one that the user selected", async () => {
    const { push } = installUpdater(UP_TO_DATE);
    renderUpdatesPage();
    await status();
    push({ ...UP_TO_DATE, targets: [target("0.6.2", LATER_BUILD.buildDate)] });
    expect(screen.getByRole("region", { name: "0.6.2" })).toBeInTheDocument();
    await userEvent.click(releaseButtons().getByRole("button", { name: /0\.6\.1/ }));
    push({ ...UP_TO_DATE, targets: [target("0.6.3", "2026-12-30T09:00:00Z")] });
    expect(screen.getByRole("region", { name: "0.6.1" })).toBeInTheDocument();
  });

  it("PU-TC-029 says that an install with no updater does not update itself, and how to update it", async () => {
    const expectNoUpdater = async () => {
      const region = await status();
      expect(within(region).getByText("no updater")).toBeInTheDocument();
      expect(within(region).getByText("This install does not update itself.")).toBeInTheDocument();
      expect(screen.getByText("Only the packaged app updates itself")).toBeInTheDocument();
      expect(screen.getByText(/get a newer build from the releases page/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Check now" })).not.toBeInTheDocument();
      expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
    };
    vi.stubGlobal("roubo", undefined);
    const { unmount } = renderUpdatesPage();
    await expectNoUpdater();
    unmount();

    installUpdater({ ...UP_TO_DATE, support: "none", reason: "development" });
    renderUpdatesPage();
    await expectNoUpdater();
    expect(screen.getByText("stable release channel")).toBeInTheDocument();
  });

  it("opens the releases page in the browser", async () => {
    vi.stubGlobal("roubo", undefined);
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    renderUpdatesPage();
    await userEvent.click(screen.getByRole("button", { name: "Open the releases page" }));
    expect(open.mock.calls[0][0]).toBe("https://github.com/davidpoxon/roubo/releases");
  });

  it("says that the state cannot be read, until the updater pushes one", async () => {
    const { push } = installUpdater(new Error("no handler"));
    renderUpdatesPage();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Roubo could not read the state of the updater",
    );
    push(UP_TO_DATE);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(await status()).toHaveTextContent("up to date");
  });

  it("shows the state of the updater for a screen that the address names, on a server with no fixtures", async () => {
    server.answer(
      "GET /projects/demo/benches/fixture/delivery/screens/:screen",
      refusal(404, { error: "Not Found" }),
    );
    installUpdater({ ...UP_TO_DATE, running: { version: "0.4.0" } });
    renderUpdatesPage("/updates?update-state=updates");
    expect(await status()).toHaveTextContent("up to date");
    expect(screen.getByRole("region", { name: "Running build" })).toHaveTextContent("0.4.0");
  });

  it("has no axe violation", async () => {
    installUpdater(UP_TO_DATE);
    const { container } = renderUpdatesPage();
    await status();
    expectNoAxeFindings(await axe(container));
  });
});
