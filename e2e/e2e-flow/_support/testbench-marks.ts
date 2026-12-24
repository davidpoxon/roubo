import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Mark an observation in its group, and wait until the server has saved the
 * mark. The page shows a mark before the server answers, so a test that only
 * waits for the checked button can load the page again too early, and then reads
 * the case without its mark.
 */
export async function markObservation(
  group: Locator,
  result: "pass" | "fail",
  message: string,
): Promise<void> {
  const answer = group
    .page()
    .waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        /\/testbench\/cases\/[^/]+\/observations\//.test(response.url()),
    );
  const mark = group.getByRole("radio", { name: result === "pass" ? "Pass" : "Fail" });
  await mark.click();
  await expect(mark, message).toBeChecked();
  expect((await answer).status(), `${message}: the server saved the mark`).toBe(200);
}

/**
 * Open a case from its row, and mark its one observation. Only one case is open
 * at a time, so the panel has one group of marks.
 */
export async function markCase(
  page: Page,
  caseId: string,
  result: "pass" | "fail",
  slice: string,
): Promise<void> {
  const panel = page.getByRole("tabpanel");
  await panel.getByTestId("case-row").filter({ hasText: caseId }).click();
  const group = panel.getByRole("radiogroup", { name: /^Mark observation pass or fail:/ });
  await markObservation(group, result, `${slice}: ${caseId} marked ${result}`);
}
