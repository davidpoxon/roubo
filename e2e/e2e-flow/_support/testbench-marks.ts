import { expect, type Locator } from "@playwright/test";

/**
 * Mark an observation in its radio group, and wait until the server has saved
 * the mark. The page shows a mark before the server answers, so a test that only
 * waits for the checked radio can load the page again too early, and then reads
 * the case without its mark.
 *
 * React Aria's Radio is a <label> that hosts the press responder with a hidden
 * native input. A click on the input does not fire the press handler, so the
 * click goes to the visible "Pass" or "Fail" text.
 */
export async function markObservation(
  group: Locator,
  result: "pass" | "fail",
  message: string,
): Promise<void> {
  const label = result === "pass" ? "Pass" : "Fail";
  const answer = group
    .page()
    .waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        /\/testbench\/cases\/[^/]+\/observations\//.test(response.url()),
    );
  await group.getByText(label, { exact: true }).click();
  await expect(group.getByRole("radio", { name: label }), message).toBeChecked();
  expect((await answer).status(), `${message}: the server saved the mark`).toBe(200);
}
