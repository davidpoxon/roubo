import { expect, test } from "@playwright/test";
import { UPDATE_STATE_PARAM } from "@roubo/shared/update-screen-fixture";

// The update page in the built app, with the state of a fixture file. No reset is needed:
// the page has no state on the server.

test.use({ viewport: { width: 1440, height: 900 } });

const SCREENS = [
  {
    title:
      "PU-TC-118 the updates screen shows its 29 releases, and a label of 157 characters stays in its row",
    screen: "updates",
    releases: 29,
    newest: "0.6.1",
  },
  {
    title:
      "PU-TC-119 the updates-ready screen shows its 30 releases, and a label of 157 characters stays in its row",
    screen: "updates-ready",
    releases: 30,
    newest: "0.6.2",
  },
  {
    title:
      "PU-TC-120 the updates-edge screen shows its 32 releases, and a label of 157 characters stays in its row",
    screen: "updates-edge",
    releases: 32,
    newest: "0.6.2-rc.a1b2c3d",
  },
  {
    title:
      "PU-TC-122 the updates-after-return screen shows its 29 releases, and a label of 157 characters and each mark stay in their row",
    screen: "updates-after-return",
    releases: 29,
    newest: "0.6.1",
    heldBack: 2,
  },
];

for (const { title, screen, releases, newest, heldBack = 0 } of SCREENS) {
  test(title, async ({ page }) => {
    await page.goto(`/updates?${UPDATE_STATE_PARAM}=${screen}`);
    const rows = page.getByRole("list", { name: "Releases" }).getByRole("listitem");
    await expect(rows).toHaveCount(releases);
    for (const row of await rows.all()) {
      await row.scrollIntoViewIfNeeded();
      await expect(row).toBeInViewport({ ratio: 0.9 });
      const rowBox = await row.boundingBox();
      const buttonBox = await row.getByRole("button").boundingBox();
      if (rowBox === null || buttonBox === null) throw new Error("no box");
      expect(buttonBox.x).toBeGreaterThanOrEqual(rowBox.x);
      expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);
    }

    const held = rows.filter({ hasText: "held back" });
    await expect(held).toHaveCount(heldBack);
    for (const row of await held.all()) {
      const markBox = await row.getByText("held back", { exact: true }).boundingBox();
      const rowBox = await row.boundingBox();
      if (markBox === null || rowBox === null) throw new Error("no box");
      expect(markBox.x).toBeGreaterThanOrEqual(rowBox.x);
      expect(markBox.x + markBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);
      expect(markBox.y).toBeGreaterThanOrEqual(rowBox.y);
      expect(markBox.y + markBox.height).toBeLessThanOrEqual(rowBox.y + rowBox.height);
    }

    const last = rows.last();
    const label = last.getByTitle(/^.{157}$/);
    const [labelBox, rowBox, detailBox] = await Promise.all([
      label.boundingBox(),
      last.boundingBox(),
      page.getByRole("region", { name: newest }).boundingBox(),
    ]);
    if (labelBox === null || rowBox === null || detailBox === null) throw new Error("no box");
    expect(labelBox.x).toBeGreaterThanOrEqual(rowBox.x);
    expect(labelBox.x + labelBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);
    expect(rowBox.x + rowBox.width).toBeLessThanOrEqual(detailBox.x);

    // The box of the label has the width of its row, also when its text runs out of it. A text
    // that does so makes the list wider than what it shows.
    const overflow = await page
      .getByRole("list", { name: "Releases" })
      .evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(overflow).toBe(0);

    // The list cuts the label short, and the details give the whole text.
    await last.getByRole("button").click();
    const heading = page.getByRole("heading", { name: /^.{157}$/ });
    await expect(heading).toBeVisible();
    const isCut = await heading.evaluate((element) => element.scrollWidth > element.clientWidth);
    expect(isCut).toBe(false);
  });
}
