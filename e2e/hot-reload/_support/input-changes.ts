// What the journeys on a change of `roubo.yaml` set up and read.
import { expect, type APIRequestContext, type Page } from "@playwright/test";

/** Turn the Process plugin on, with the consent that a bench start needs. */
export async function enableProcessPlugin(request: APIRequestContext): Promise<void> {
  const enable = await request.post("/api/plugins/process/enable");
  expect(enable.status(), "precondition: POST /api/plugins/process/enable").toBe(204);
  const res = await request.post("/api/plugins/process/consent", {
    data: { acknowledgedCategories: [] },
  });
  expect(res.status(), "precondition: POST /api/plugins/process/consent").toBe(200);
}

/** The notices on a changed input that the page shows, for a report. */
export async function noticeTexts(page: Page): Promise<string> {
  const texts = await page.getByTestId("input-change-notices").getByRole("status").allInnerTexts();
  return texts.length === 0 ? "no notice" : texts.map((t) => JSON.stringify(t)).join(", ");
}
