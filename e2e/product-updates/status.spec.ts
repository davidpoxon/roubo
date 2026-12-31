import { expect, test, type Locator } from "@playwright/test";
import { UPDATE_STATE_PARAM } from "@roubo/shared/update-screen-fixture";

// The status head of the update page in the built app, with the state of a fixture file. No
// reset is needed: the page has no state on the server.

const WINDOW = { width: 1280, height: 800 };
test.use({ viewport: WINDOW });

const boxOf = (locator: Locator) =>
  locator.evaluate((element) => element.getBoundingClientRect().toJSON() as DOMRect);

test("PU-TC-027 the user sees where the install stands with no scrolling at 1280 by 800", async ({
  page,
}) => {
  await page.goto(`/updates?${UPDATE_STATE_PARAM}=updates-ready`);
  const head = page.getByRole("region", { name: "Running build" });
  const parts = [
    head.getByText("0.6.1", { exact: true }),
    page.getByRole("radiogroup", { name: "Release channel" }),
    head.getByRole("status").getByText("ready", { exact: true }),
    head.getByRole("button", { name: "Apply now" }),
  ];
  for (const part of parts) {
    await expect(part).toBeVisible();
    const box = await boxOf(part);
    expect(box.bottom).toBeLessThanOrEqual(WINDOW.height);
    expect(box.right).toBeLessThanOrEqual(WINDOW.width);
  }
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  // The page shows no notes yet, so a tall block stands in for them in the panel of the details.
  const before = await boxOf(head);
  const details = page.getByRole("region", { name: "0.6.2" });
  await details.evaluate((panel) => {
    const notes = document.createElement("p");
    notes.textContent = "The end of the notes";
    notes.style.paddingTop = "3000px";
    panel.append(notes);
  });
  const end = page.getByText("The end of the notes");
  await details.hover({ position: { x: 20, y: 20 } });
  await page.mouse.wheel(0, 5000);
  await expect.poll(async () => (await boxOf(end)).bottom).toBeLessThanOrEqual(WINDOW.height);
  expect(await boxOf(head)).toEqual(before);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});
