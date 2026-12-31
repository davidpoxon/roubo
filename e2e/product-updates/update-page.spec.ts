import { expect, test } from "@playwright/test";
import { UPDATE_STATE_PARAM } from "@roubo/shared/update-screen-fixture";

// The update page in the built app, with the state of a fixture file. No reset is needed:
// the page has no state on the server.

test.use({ viewport: { width: 1440, height: 900 } });

test("PU-TC-118 the updates screen shows its 29 releases, and a label of 157 characters stays in its row", async ({
  page,
}) => {
  await page.goto(`/updates?${UPDATE_STATE_PARAM}=updates`);
  const rows = page.getByRole("list", { name: "Releases" }).getByRole("listitem");
  await expect(rows).toHaveCount(29);
  for (const row of await rows.all()) {
    await row.scrollIntoViewIfNeeded();
    await expect(row).toBeInViewport({ ratio: 0.9 });
    const rowBox = await row.boundingBox();
    const buttonBox = await row.getByRole("button").boundingBox();
    if (rowBox === null || buttonBox === null) throw new Error("no box");
    expect(buttonBox.x).toBeGreaterThanOrEqual(rowBox.x);
    expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);
  }

  const last = rows.last();
  const label = last.getByTitle(/^.{157}$/);
  const [labelBox, rowBox, detailBox] = await Promise.all([
    label.boundingBox(),
    last.boundingBox(),
    page.getByRole("region", { name: "0.6.1" }).boundingBox(),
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
  const title = page.getByRole("heading", { name: /^.{157}$/ });
  await expect(title).toBeVisible();
  const isCut = await title.evaluate((element) => element.scrollWidth > element.clientWidth);
  expect(isCut).toBe(false);
});
