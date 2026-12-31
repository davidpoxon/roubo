import { expect, test, type Page } from "@playwright/test";
import type { NotesFile, UpdatesState } from "@roubo/shared/update-contracts";
import { UPDATE_STATE_PARAM } from "@roubo/shared/update-screen-fixture";
import { boxOf } from "./_support/box.js";

// The notes of a release in the built app, in a real layout. No reset is needed: the page
// has no state on the server.

/** Stand in for the desktop app, whose updater gives this state and these notes. */
async function installUpdater(page: Page, state: UpdatesState, notes: NotesFile[]) {
  await page.addInitScript(
    ([state, notes]) => {
      const updates = {
        getState: async () => state,
        onState: () => () => undefined,
        getNotes: async (version: string) => notes.find((file) => file.version === version) ?? null,
      };
      // Nothing else of the desktop app is here: no event comes, and no call gets an answer.
      const others: Record<string, unknown> = { updates, windowKey: "main", platform: "linux" };
      const get = (_target: object, name: string) =>
        others[name] ??
        (name.startsWith("on") ? () => () => undefined : () => new Promise(() => undefined));
      Object.assign(window, { roubo: new Proxy({}, { get }) });
    },
    [state, notes] as const,
  );
}

const band = (kind: string, count: number) =>
  [
    `## ${kind}`,
    ...Array.from({ length: count }, (_, index) => {
      const pull = 2000 + index;
      return `- ${kind} note ${index + 1}. [#${pull}](https://github.com/davidpoxon/roubo/pull/${pull})`;
    }),
  ].join("\n");

/** What the releases of the test have in common. */
const BUILD = {
  kind: "stable",
  size: 142_000_000,
  drops: [] as string[],
  held: false,
  blocked: false,
} as const;

const LATER = { ...BUILD, version: "0.6.2", buildDate: "2026-12-29T09:00:00Z" };
/** 0.6.1 runs, and Roubo downloads 0.6.2. */
const DOWNLOADING: UpdatesState = {
  support: "full",
  running: { version: "0.6.1", kind: "stable", buildDate: "2026-12-21T09:00:00Z" },
  channel: "stable",
  phase: "downloading",
  wanted: LATER,
  targets: [LATER, { ...BUILD, version: "0.6.0", buildDate: "2026-12-07T09:00:00Z" }],
};

test("PU-TC-066 the head of a release keeps what needs action in view, above one band for each kind", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 640 });
  await installUpdater(page, DOWNLOADING, [
    {
      version: "0.6.2",
      reviewed: true,
      // The page has an order of its own.
      body: [band("Fixed", 6), band("Changed", 2), band("New", 3), band("Needs action", 1)].join(
        "\n\n",
      ),
    },
    { version: "0.6.0", reviewed: true, body: band("Fixed", 1) },
  ]);
  await page.goto("/updates");
  const detail = page.getByRole("region", { name: "0.6.2" });
  await expect(detail.getByText("Needs action 1", { exact: true })).toBeVisible();
  await expect(detail.getByRole("list", { name: "Needs action 1" })).toHaveText(
    "Needs action note 1.#2000",
  );
  const bands = detail.getByRole("heading", { level: 4 });
  await expect(bands).toHaveText(["New 3", "Changed 2", "Fixed 6"]);
  await expect(detail.getByRole("list", { name: "New 3" }).getByRole("listitem")).toHaveText([
    "New note 1.#2000",
    "New note 2.#2001",
    "New note 3.#2002",
  ]);

  const head = [
    detail.getByRole("heading", { name: "0.6.2" }),
    detail.getByText("Roubo downloads this release (142 MB)."),
    detail.getByText("Needs action 1", { exact: true }),
  ];
  const before = await Promise.all(head.map(boxOf));
  const firstBand = await boxOf(bands.first());
  expect(before[2].y).toBeLessThan(firstBand.y);
  const last = detail.getByText("Fixed note 6.");
  await expect(last).not.toBeInViewport();
  await bands.first().hover();
  await page.mouse.wheel(0, 5000);
  await expect(last).toBeInViewport({ ratio: 1 });
  expect((await boxOf(bands.first())).y).toBeLessThan(firstBand.y);
  expect(await Promise.all(head.map(boxOf))).toEqual(before);
  for (const part of head) await expect(part).toBeInViewport({ ratio: 1 });

  await page.getByRole("list", { name: "Releases" }).getByText("0.6.0").click();
  await expect(
    page.getByRole("region", { name: "0.6.0" }).getByText("Fixed note 1."),
  ).toBeVisible();
  await expect(page.getByText(/Needs action/)).toHaveCount(0);
});

test("the notes stay readable in the lowest window, below a callout that is full", async ({
  page,
}) => {
  // The lowest window of the desktop app.
  await page.setViewportSize({ width: 1280, height: 500 });
  await installUpdater(page, DOWNLOADING, [
    {
      version: "0.6.2",
      reviewed: true,
      body: [band("Needs action", 8), band("New", 10), band("Fixed", 10)].join("\n\n"),
    },
  ]);
  await page.goto("/updates");
  const detail = page.getByRole("region", { name: "0.6.2" });
  const statusHead = page.getByRole("region", { name: "Running build" });
  const before = await boxOf(statusHead);
  const action = detail.getByText("Needs action note 8.");
  await expect(action).not.toBeInViewport();
  await action.scrollIntoViewIfNeeded();
  await expect(action).toBeInViewport({ ratio: 1 });

  const last = detail.getByText("Fixed note 10.");
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 1 });
  // More than one note of the band shows at a time.
  await expect(detail.getByText("Fixed note 8.")).toBeInViewport({ ratio: 1 });
  expect(await boxOf(statusHead)).toEqual(before);
});

test("PU-TC-121 the release-many-notes screen shows its 29 releases, and a note of 157 characters stays in its band", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/updates?${UPDATE_STATE_PARAM}=release-many-notes`);
  const rows = page.getByRole("list", { name: "Releases" }).getByRole("listitem");
  await expect(rows).toHaveCount(29);
  // The screen opens on the oldest release, at the end of the list.
  await expect(rows.last().getByRole("button")).toBeInViewport({ ratio: 0.9 });
  for (const row of await rows.all()) {
    await row.scrollIntoViewIfNeeded();
    await expect(row).toBeInViewport({ ratio: 0.9 });
    const [rowBox, button] = await Promise.all([boxOf(row), boxOf(row.getByRole("button"))]);
    expect(button.x).toBeGreaterThanOrEqual(rowBox.x);
    expect(button.x + button.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);
  }

  const detail = page.getByRole("region", { name: "0.5.0" });
  const notes = detail.getByRole("list", { name: "Fixed 15" });
  const note = notes.getByRole("listitem").filter({ hasText: /^.{157}#2420/ });
  await note.scrollIntoViewIfNeeded();
  await expect(note).toBeInViewport({ ratio: 1 });
  const [detailBox, listBox] = await Promise.all([boxOf(detail), boxOf(notes)]);
  expect(listBox.x + listBox.width).toBeLessThanOrEqual(detailBox.x + detailBox.width);
  // No note is wider than its band, and none is under the next one.
  expect(await notes.evaluate((list) => list.scrollWidth - list.clientWidth)).toBe(0);
  const next = await boxOf(notes.getByRole("listitem").filter({ hasText: "#2430" }));
  const noteBox = await boxOf(note);
  expect(noteBox.y + noteBox.height).toBeLessThanOrEqual(next.y);
  for (const link of await note.getByRole("link").all()) {
    const box = await boxOf(link);
    expect(box.x).toBeGreaterThanOrEqual(noteBox.x);
    expect(box.x + box.width).toBeLessThanOrEqual(noteBox.x + noteBox.width);
    expect(box.y + box.height).toBeLessThanOrEqual(noteBox.y + noteBox.height);
  }
});
