import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UpdatesTarget } from "@roubo/shared/update-contracts";
import { axe } from "vitest-axe";
import { expectNoAxeFindings } from "../../test/axe";
import { installUpdater, renderUpdatesPage, target, UP_TO_DATE } from "../../test/updates";

// What the update page says of a return, with a fake updater behind it.

afterEach(() => vi.unstubAllGlobals());

const LAYOUT = "the saved layout of each bench window";
const ORDER = "the order of the pinned projects";

/** The update page on 0.6.1, with these other builds of the feed. */
function openPage(...targets: UpdatesTarget[]) {
  installUpdater({ ...UP_TO_DATE, targets });
  return renderUpdatesPage();
}

const earlier = (version: string, day: string, more: Partial<UpdatesTarget> = {}) => ({
  ...target(version, `${day}T09:00:00Z`),
  ...more,
});

const rows = async () =>
  within(await screen.findByRole("list", { name: "Releases" })).getAllByRole("button");

/** Selects a release in the list, and gives its details. */
async function select(version: string) {
  const row = (await rows()).find(({ textContent }) => textContent?.startsWith(version));
  if (!row) throw new Error(`no row of ${version}`);
  await userEvent.click(row);
  return { row, detail: screen.getByRole("region", { name: version }) };
}

const returnButton = (detail: HTMLElement) =>
  within(detail).queryByRole("button", { name: /^Return to/ });

describe("ReturnAction", () => {
  it("PU-TC-040 lists each build one time, the newest first, with a mark for a draft build", async () => {
    openPage(
      earlier("0.5.2", "2026-09-22"),
      earlier("0.6.1-rc.4c7b8a0", "2026-12-14", { kind: "draft" }),
      earlier("0.6.0", "2026-12-07"),
    );
    expect((await rows()).map(({ textContent }) => textContent)).toEqual([
      "0.6.121 December 2026you run this",
      "0.6.1-rc.4c7b8a014 December 2026draft build",
      "0.6.07 December 2026",
      "0.5.222 September 2026",
    ]);
  });

  it("PU-TC-041 offers no return to a release behind a one-way step", async () => {
    openPage(earlier("0.5.0", "2026-09-16", { blocked: true, drops: [ORDER] }));
    const { row, detail } = await select("0.5.0");
    expect(row).toHaveTextContent("no return");
    expect(detail).toHaveTextContent(
      "Roubo cannot return to this release. A one-way change of the state stands between.",
    );
    expect(returnButton(detail)).not.toBeInTheDocument();
  });

  it("PU-TC-042 names what a return loses, in the order of the steps", async () => {
    const { container } = openPage(
      earlier("0.6.0", "2026-12-07"),
      earlier("0.5.2", "2026-09-22", { drops: [LAYOUT] }),
      earlier("0.5.1", "2026-09-19", { drops: [LAYOUT, ORDER] }),
      // As step 2 of the state gives it, which shipped and cannot change.
      earlier("0.5.0", "2026-09-16", { drops: ["The data of an old tool."] }),
    );
    for (const [version, losses] of [
      ["0.6.0", "nothing"],
      ["0.5.2", LAYOUT],
      ["0.5.1", `${LAYOUT} and ${ORDER}`],
      ["0.5.0", "the data of an old tool"],
    ]) {
      const { detail } = await select(version);
      expect(detail).toHaveTextContent(`A return to ${version} loses ${losses}.`);
      expect(returnButton(detail)).toHaveTextContent(`Return to ${version}`);
    }
    expectNoAxeFindings(await axe(container));
  });

  it("offers no return to the running build and to a later one", async () => {
    openPage(earlier("0.6.2", "2026-12-29"));
    for (const version of ["0.6.2", "0.6.1"]) {
      const { detail } = await select(version);
      expect(detail).not.toHaveTextContent(/return/i);
      expect(returnButton(detail)).not.toBeInTheDocument();
    }
  });
});
