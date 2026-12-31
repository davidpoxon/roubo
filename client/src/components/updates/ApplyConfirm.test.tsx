import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RunningSession } from "@roubo/shared";
import { axe } from "vitest-axe";
import { expectNoAxeFindings } from "../../test/axe";
import { refusal, server } from "../../test/fake-server";
import { installUpdater, READY, renderUpdatesPage, UP_TO_DATE } from "../../test/updates";

afterEach(() => {
  vi.unstubAllGlobals();
});

const LANTERN = { projectId: "p1", projectName: "Lantern", benchId: 2, benchName: "Bench 2" };
const OTHER = { projectId: "p2", projectName: "Other", benchId: 2, benchName: "Bench 2" };
const SESSIONS: RunningSession[] = [
  { ...LANTERN, sessionId: "1", kind: "agent", label: "fix-port-collision" },
  { ...LANTERN, sessionId: "2", kind: "terminal", label: "npm run dev" },
  { ...OTHER, sessionId: "3", kind: "agent", label: "database-health-probe" },
  { ...OTHER, sessionId: "4", kind: "agent", label: "review of the plugin" },
  { ...OTHER, sessionId: "5", kind: "terminal", label: "npm test" },
];

/** Selects `Apply now`, and gives the dialog that opens. */
async function openConfirm() {
  await userEvent.click(await screen.findByRole("button", { name: "Apply now" }));
  return within(await screen.findByRole("dialog", { name: "Restart Roubo to apply 0.6.2?" }));
}

const labelsOf = (list: HTMLElement) =>
  within(list)
    .getAllByRole("listitem")
    .map(({ textContent }) => textContent);

describe("ApplyConfirm", () => {
  it("PU-TC-030 names each running agent session and terminal under its bench before an apply", async () => {
    server.answer("GET /running-sessions", SESSIONS);
    const { applyNow } = installUpdater(READY);
    renderUpdatesPage();
    const dialog = await openConfirm();
    expect(await dialog.findByText("The restart ends this work:")).toBeInTheDocument();
    expect(labelsOf(dialog.getByRole("list", { name: "Lantern / Bench 2" }))).toEqual([
      "agent sessionfix-port-collision",
      "terminalnpm run dev",
    ]);
    expect(labelsOf(dialog.getByRole("list", { name: "Other / Bench 2" }))).toEqual([
      "agent sessiondatabase-health-probe",
      "agent sessionreview of the plugin",
      "terminalnpm test",
    ]);
    expect(dialog.getByText("3 agent sessions and 2 terminals in 2 benches.")).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "End them and restart" })).toBeEnabled();

    await userEvent.click(dialog.getByRole("button", { name: "Not now" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(applyNow).not.toHaveBeenCalled();

    const again = await openConfirm();
    await userEvent.click(await again.findByRole("button", { name: "End them and restart" }));
    expect(applyNow).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("PU-TC-031 stays usable when no work runs and when the work cannot be read", async () => {
    server.answer("GET /running-sessions", [], refusal(500, "Internal Server Error"));
    const { applyNow } = installUpdater(READY);
    renderUpdatesPage();
    const idle = await openConfirm();
    expect(
      await idle.findByText(
        "No agent session and no terminal runs. Roubo restarts and opens again.",
      ),
    ).toBeInTheDocument();
    expect(idle.getByRole("button", { name: "Restart now" })).toBeInTheDocument();
    expect(idle.queryByRole("button", { name: "End them and restart" })).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    const unknown = await openConfirm();
    expect(await unknown.findByText("Roubo could not read the running work")).toBeInTheDocument();
    const restart = unknown.getByRole("button", { name: "Restart now" });
    expect(restart).not.toHaveAttribute("aria-disabled");
    await userEvent.click(restart);
    expect(applyNow).toHaveBeenCalledTimes(1);
  });

  it("holds the restart until it knows the running work", async () => {
    const { release } = server.hold("GET /running-sessions");
    const { applyNow } = installUpdater(READY);
    renderUpdatesPage();
    const dialog = await openConfirm();
    await userEvent.click(dialog.getByRole("button", { name: "Restart now" }));
    expect(applyNow).not.toHaveBeenCalled();
    release([SESSIONS[0]]);
    expect(await dialog.findByText("1 agent session in 1 bench.")).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "End them and restart" })).toBeEnabled();
  });

  it("closes when the build is no more ready", async () => {
    server.answer("GET /running-sessions", []);
    const { push } = installUpdater(READY);
    renderUpdatesPage();
    await openConfirm();
    push({ ...UP_TO_DATE, phase: "checking" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    push(READY);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("starts with the focus on Not now, lets the keyboard reach the list, and has no axe violation", async () => {
    server.answer("GET /running-sessions", SESSIONS);
    installUpdater(READY);
    renderUpdatesPage();
    const dialog = await openConfirm();
    await dialog.findByRole("button", { name: "End them and restart" });
    expect(dialog.getByRole("button", { name: "Not now" })).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(dialog.getByRole("list", { name: "The restart ends this work:" })).toHaveFocus();
    expectNoAxeFindings(await axe(document.body));
  });
});
