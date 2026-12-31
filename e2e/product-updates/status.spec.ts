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

  // The notes of the screen can fit in the window, so a tall block makes them longer.
  const before = await boxOf(head);
  const notes = page.getByRole("region", { name: "0.6.2" }).getByRole("list", { name: /^Fixed/ });
  await notes.evaluate((list) => {
    const note = document.createElement("li");
    note.textContent = "The end of the notes";
    note.style.paddingTop = "3000px";
    list.append(note);
  });
  const end = page.getByText("The end of the notes");
  await notes.hover({ position: { x: 20, y: 5 } });
  await page.mouse.wheel(0, 5000);
  await expect.poll(async () => (await boxOf(end)).bottom).toBeLessThanOrEqual(WINDOW.height);
  expect(await boxOf(head)).toEqual(before);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});
