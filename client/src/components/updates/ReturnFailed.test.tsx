import { screen } from "@testing-library/react";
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

// The update page after a return that did not take place. What the updater keeps of it is in
// `electron/src/cancel-responder.int.test.ts`, which has the other steps of the two cases.

afterEach(() => vi.unstubAllGlobals());

const TITLE = "The return to 0.5.2 did not take place";
const TARGET = { ...target("0.5.2", "2026-09-22T09:00:00Z"), drops: ["the pinned projects"] };
const FAILED: UpdatesState = {
  ...UP_TO_DATE,
  targets: [TARGET],
  failedReturn: { version: "0.5.2" },
};
const tryAgain = () => screen.queryByRole("button", { name: "Try the return again" });

describe("ReturnFailed", () => {
  it("PU-TC-047 PU-TC-125 says that the return did not take place, on a page that is up to date", async () => {
    installUpdater(FAILED);
    const { container } = renderUpdatesPage();
    expect(await screen.findByText(TITLE)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/^up to date /);
    expect(screen.getByText(/^The install stopped/)).toHaveTextContent(
      "The install stopped before it replaced the app. Roubo put your state back as it was. You run 0.6.1.",
    );
    expectNoAxeFindings(await axe(container));
  });

  it("starts the return again only after its confirm, and goes when the updater takes it", async () => {
    const { push, chooseTarget } = installUpdater(FAILED);
    renderUpdatesPage();
    const dialog = await openDialog("button", "Try the return again", "Return to 0.5.2?");
    expect(dialog.getByText("The pinned projects.")).toBeInTheDocument();
    expect(chooseTarget).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole("button", { name: "Return and lose these" }));
    expect(chooseTarget.mock.calls).toEqual([["0.5.2"]]);
    push({ ...UP_TO_DATE, targets: [TARGET], phase: "downloading", wanted: TARGET });
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
  });

  it("offers no other try without the release, and holds it while another return downloads", async () => {
    const { push } = installUpdater({ ...FAILED, targets: [] });
    renderUpdatesPage();
    expect(await screen.findByText(TITLE)).toBeInTheDocument();
    expect(tryAgain()).not.toBeInTheDocument();
    push({ ...FAILED, targets: [{ ...TARGET, blocked: true }] });
    expect(tryAgain()).not.toBeInTheDocument();
    push({ ...FAILED, phase: "downloading", wanted: target("0.6.0", "2026-12-07T09:00:00Z") });
    expect(tryAgain()).toHaveAttribute("aria-disabled", "true");
  });
});
