import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UpdatesState } from "@roubo/shared/update-contracts";
import { axe } from "vitest-axe";
import { expectNoAxeFindings } from "../../test/axe";
import { renderWithProviders } from "../../test/renderWithProviders";
import UpdatesPage from "../UpdatesPage";

// The notes in the details of a release, on the update page with a fake updater.

/** What the releases of the test have in common. */
const BUILD = {
  kind: "stable" as const,
  size: 142_000_000,
  drops: [],
  held: false,
  blocked: false,
};
const LATER = { ...BUILD, version: "0.6.2", buildDate: "2026-12-29T09:00:00Z" };

/** 0.6.0 runs, and 0.6.2 is ready. */
const READY: UpdatesState = {
  support: "full",
  running: { version: "0.6.0", kind: "stable", buildDate: "2026-12-07T09:00:00Z" },
  channel: "stable",
  phase: "ready",
  offered: LATER,
  wanted: LATER,
  ready: LATER,
  targets: [LATER, { ...BUILD, version: "0.6.1", buildDate: "2026-12-21T09:00:00Z" }],
};

const pullUrl = (pull: number) => `https://github.com/davidpoxon/roubo/pull/${pull}`;
const links = (...pulls: number[]) => pulls.map((pull) => `[#${pull}](${pullUrl(pull)})`).join(" ");

const getNotes = vi.fn();

/** Open the update page. `bodies` has the notes of each release that has some. */
async function openPage(
  bodies: Record<string, string>,
  { state = READY, reviewed = () => true }: OpenOptions = {},
) {
  getNotes.mockImplementation(async (version: string) =>
    version in bodies ? { version, reviewed: reviewed(version), body: bodies[version] } : null,
  );
  vi.stubGlobal("roubo", {
    updates: { getState: async () => state, onState: () => () => undefined, getNotes },
  });
  const page = renderWithProviders(
    <MemoryRouter initialEntries={["/updates"]}>
      <UpdatesPage />
    </MemoryRouter>,
  );
  await screen.findByRole("list", { name: "Releases" });
  return page;
}
interface OpenOptions {
  state?: UpdatesState;
  reviewed?: (version: string) => boolean;
}

const detailOf = (version: string) => within(screen.getByRole("region", { name: version }));
const select = (version: string) =>
  userEvent.click(within(screen.getByRole("list", { name: "Releases" })).getByText(version));

beforeEach(() => {
  getNotes.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the notes of the selected release", () => {
  it("PU-TC-065 shows the notes of the waiting build first, and those of each other release on a select", async () => {
    await openPage({
      "0.6.2": "## New\n- A note of 0.6.2.",
      "0.6.1": "## New\n- A note of 0.6.1.",
    });
    const waiting = detailOf("0.6.2");
    expect(waiting.getByText("Latest release")).toBeInTheDocument();
    expect(await waiting.findByText("A note of 0.6.2.")).toBeInTheDocument();
    expect(getNotes.mock.calls).toEqual([["0.6.2"]]);

    await select("0.6.1");
    expect(await detailOf("0.6.1").findByText("A note of 0.6.1.")).toBeInTheDocument();
    expect(getNotes.mock.calls).toEqual([["0.6.2"], ["0.6.1"]]);

    await select("0.6.2");
    expect(detailOf("0.6.2").getByText("A note of 0.6.2.")).toBeInTheDocument();
    expect(getNotes).toHaveBeenCalledTimes(2);
  });

  it("asks again for notes that Roubo did not get", async () => {
    await openPage({ "0.6.1": "" });
    await vi.waitFor(() => expect(getNotes).toHaveBeenCalledTimes(1));
    await select("0.6.1");
    getNotes.mockResolvedValue({ version: "0.6.2", reviewed: true, body: "## New\n- At last." });
    await select("0.6.2");
    expect(await detailOf("0.6.2").findByText("At last.")).toBeInTheDocument();
  });

  it("PU-TC-069 folds the links of a note that has more than five", async () => {
    await openPage({
      "0.6.2": `## Changed\n- Six. ${links(1, 2, 3, 4, 5, 6)}\n## Fixed\n- Five. ${links(11, 12, 13, 14, 15)}`,
    });
    const changed = within(await screen.findByRole("list", { name: "Changed 1" }));
    const fold = changed.getByRole("button", { name: "6 pull requests" });
    expect(fold).toHaveAttribute("aria-expanded", "false");
    expect(changed.queryAllByRole("link")).toEqual([]);
    const fixed = within(screen.getByRole("list", { name: "Fixed 1" }));
    const names = (part: typeof fixed) => part.getAllByRole("link").map((a) => a.textContent);
    expect(names(fixed)).toEqual(["#11", "#12", "#13", "#14", "#15"]);
    expect(fixed.queryByRole("button")).not.toBeInTheDocument();

    await userEvent.click(fold);
    expect(names(changed)).toEqual(["#1", "#2", "#3", "#4", "#5", "#6"]);
    expect(fold).toHaveAttribute("aria-expanded", "true");
  });

  it("PU-TC-070 shows a notes body as text and links only", async () => {
    await openPage({
      "0.6.2": [
        "## Fixed",
        "- <script>window.pwned = 1</script>",
        '- <img src=x onerror="window.pwned = 2">',
        `- A note. ${links(2190)}`,
      ].join("\n"),
    });
    const list = await screen.findByRole("list", { name: "Fixed 3" });
    const items = within(list).getAllByRole("listitem");
    expect(items.map(({ textContent }) => textContent)).toEqual([
      "<script>window.pwned = 1</script>",
      '<img src=x onerror="window.pwned = 2">',
      "A note.#2190",
    ]);
    expect(list.innerHTML).not.toMatch(/<(script|img)/);
    expect(window).not.toHaveProperty("pwned");

    // A link to a new window, which the desktop app gives to the browser (main.test.ts).
    const opened: string[] = [];
    const record = (event: MouseEvent) => {
      const anchor = (event.target as Element).closest("a");
      if (anchor?.target === "_blank" && !event.defaultPrevented) opened.push(anchor.href);
    };
    document.addEventListener("click", record);
    const address = window.location.href;
    await userEvent.click(within(list).getByRole("link", { name: "#2190" }));
    document.removeEventListener("click", record);
    expect(opened).toEqual([pullUrl(2190)]);
    expect(within(list).getAllByRole("link")).toHaveLength(1);
    expect(window.location.href).toBe(address);
  });

  it("PU-TC-071 marks the notes of a draft build that nobody reviewed", async () => {
    const draft = {
      ...BUILD,
      version: "0.7.0-rc.a1b2c3d",
      kind: "draft" as const,
      buildDate: "2026-12-30T09:00:00Z",
    };
    await openPage(
      { [draft.version]: "## New\n- A draft note.", "0.6.2": "## New\n- A reviewed note." },
      {
        state: { ...READY, targets: [draft, ...READY.targets] },
        reviewed: (version) => version !== draft.version,
      },
    );
    expect(await detailOf(draft.version).findByText("notes not reviewed")).toBeInTheDocument();
    await select("0.6.2");
    expect(await detailOf("0.6.2").findByText("A reviewed note.")).toBeInTheDocument();
    expect(screen.queryByText("notes not reviewed")).not.toBeInTheDocument();
  });

  it("has no axe violation", async () => {
    const { container } = await openPage({
      "0.6.2": `## Needs action\n- Act. ${links(1)}\n## New\n- Six. ${links(1, 2, 3, 4, 5, 6)}`,
    });
    await screen.findByText("Needs action");
    expectNoAxeFindings(await axe(container));
  });
});
