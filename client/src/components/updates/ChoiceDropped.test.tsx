import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";
import { expectNoAxeFindings } from "../../test/axe";
import { installUpdater, renderUpdatesPage, UP_TO_DATE } from "../../test/updates";

afterEach(() => vi.unstubAllGlobals());

describe("ChoiceDropped", () => {
  it("names the build that Roubo no longer installs, and says if the user can choose it again", async () => {
    const { push } = installUpdater({ ...UP_TO_DATE, droppedChoice: { version: "0.5.2" } });
    const { container } = renderUpdatesPage();
    expect(await screen.findByText("Roubo no longer installs 0.5.2")).toBeInTheDocument();
    expect(screen.getByText(/You can choose it again below\.$/)).toBeInTheDocument();
    expectNoAxeFindings(await axe(container));
    push({ ...UP_TO_DATE, targets: [], droppedChoice: { version: "0.5.2" } });
    expect(screen.getByText(/This release channel does not offer it now\.$/)).toBeInTheDocument();
    push({ ...UP_TO_DATE, droppedChoice: { version: "0.6.2-rc.1", kind: "draft" } });
    expect(screen.getByText(/^You chose this build, /)).toBeInTheDocument();
    push(UP_TO_DATE);
    expect(screen.queryByText("Roubo no longer installs 0.5.2")).not.toBeInTheDocument();
  });
});
