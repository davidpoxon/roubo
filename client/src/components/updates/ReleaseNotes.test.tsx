import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UpdatesState } from "@roubo/shared/update-contracts";
import { axe } from "vitest-axe";
import { expectNoAxeFindings } from "../../test/axe";
import { renderWithProviders } from "../../test/renderWithProviders";
import { installUpdater, renderUpdatesPage, UP_TO_DATE } from "../../test/updates";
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

  it("says that a release has no notes when the feed does not have them", async () => {
    await openPage({});
    expect(await detailOf("0.6.2").findByText(/are not on this Mac yet/)).toBeInTheDocument();
    getNotes.mockResolvedValue("none");
    await select("0.6.1");
    expect(await detailOf("0.6.1").findByText("This release has no notes.")).toBeInTheDocument();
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

  it("PU-TC-068 says that Roubo does not have the notes of a release, and gets them after a check", async () => {
    const { push, getNotes: read } = installUpdater(UP_TO_DATE);
    renderUpdatesPage();
    await screen.findByRole("list", { name: "Releases" });
    await select("0.5.2");
    const detail = detailOf("0.5.2");
    const missing =
      "The notes of this release are not on this Mac yet. Roubo gets them at the next check with a network.";
    expect(await detail.findByText(missing)).toBeInTheDocument();

    // A check that fails leaves the time of the last good one, and so asks for nothing.
    read.mockClear();
    const error = { reason: "unreachable", message: "The feed host is out of reach." } as const;
    push({ ...UP_TO_DATE, phase: "failed", error });
    expect(detail.getByText(missing)).toBeInTheDocument();
    expect(read).not.toHaveBeenCalled();
    read.mockResolvedValue({ version: "0.5.2", reviewed: true, body: "## New\n- At last." });
    push({ ...UP_TO_DATE, checkedAt: new Date(2026, 11, 31, 15, 2).toISOString() });
    expect(await detail.findByText("At last.")).toBeInTheDocument();
    expect(read.mock.calls).toEqual([["0.5.2"]]);
  });

  it("asks again for the notes when a check ends during a request that gives none", async () => {
    const { push, getNotes: read } = installUpdater(UP_TO_DATE);
    renderUpdatesPage();
    await screen.findByRole("list", { name: "Releases" });
    let end: (notes: null) => void = () => undefined;
    const answers = [
      new Promise<null>((resolve) => (end = resolve)),
      Promise.resolve({ version: "0.5.2", reviewed: true, body: "## New\n- At last." }),
    ];
    // The page can still ask for the notes of the newest release, which must take no answer.
    read.mockImplementation(async (version) =>
      version === "0.5.2" ? ((await answers.shift()) ?? null) : null,
    );
    await select("0.5.2");
    const detail = detailOf("0.5.2");
    expect(detail.getByText("loading")).toBeInTheDocument();
    push({ ...UP_TO_DATE, checkedAt: new Date(2026, 11, 31, 15, 2).toISOString() });
    end(null);
    expect(await detail.findByText("At last.")).toBeInTheDocument();
  });

  it("PU-TC-072 says that a release has no notes, only titles, or notes that load", async () => {
    await openPage({
      "0.6.1": "",
      "0.6.2": "- feat: add the jig picker\n- fix: free the ports",
    });
    const latest = detailOf("0.6.2");
    const titles = await latest.findByRole("list", {
      name: "Roubo has no drafted notes for this release. These are the titles of its pull requests.",
    });
    const items = within(titles).getAllByRole("listitem");
    expect(items.map(({ textContent }) => textContent)).toEqual([
      "feat: add the jig picker",
      "fix: free the ports",
    ]);
    // A band has a heading of this level.
    expect(latest.queryAllByRole("heading", { level: 4 })).toEqual([]);

    await select("0.6.1");
    expect(await detailOf("0.6.1").findByText("This release has no notes.")).toBeInTheDocument();

    getNotes.mockReturnValue(new Promise(() => undefined));
    await select("0.6.0");
    const loading = detailOf("0.6.0");
    expect(loading.getByText("loading")).toBeInTheDocument();
    expect(loading.getByText("Roubo gets the notes of 0.6.0.")).toBeInTheDocument();
  });

  it("shows a text that is no list as it is", async () => {
    await openPage({ "0.6.2": `Only a new certificate. ${links(1)}` });
    const latest = detailOf("0.6.2");
    expect(await latest.findByText("Only a new certificate.")).toBeInTheDocument();
    expect(latest.getByRole("link", { name: "#1" })).toHaveAttribute("href", pullUrl(1));
    expect(latest.queryByText(/has no/)).not.toBeInTheDocument();
  });

  it("does not say that a release which only needs action has no notes", async () => {
    await openPage({ "0.6.2": "## Needs action\n- Act." });
    expect(await detailOf("0.6.2").findByText("Act.")).toBeInTheDocument();
    expect(screen.queryByText(/has no/)).not.toBeInTheDocument();
  });

  it("promises no notes in an install with no updater", async () => {
    await openPage({}, { state: { ...READY, support: "none", reason: "platform" } });
    await vi.waitFor(() => expect(getNotes).toHaveBeenCalled());
    expect(screen.queryByText(/notes of/)).not.toBeInTheDocument();
  });

  it("has no axe violation", async () => {
    const { container } = await openPage({
      "0.6.2": `## Needs action\n- Act. ${links(1)}\n## New\n- Six. ${links(1, 2, 3, 4, 5, 6)}`,
    });
    await screen.findByText("Needs action");
    expectNoAxeFindings(await axe(container));
  });
});
