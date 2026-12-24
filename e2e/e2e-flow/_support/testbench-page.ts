// The way of a user to a TestBench: the setting, the bench list, the spec picker
// and the Cases review.
import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import type { TestCasesPlan } from "@roubo/shared/testbench-contracts";
import { showTestBenchCasesView } from "./scenario.js";

/**
 * Turn the TestBench feature on. PUT /api/settings replaces every preference and
 * needs a `theme`, so this sends the current settings back with one change.
 * `slice` names the owner of the step in a failure.
 */
export async function enableTestBench(
  request: APIRequestContext,
  slice = "precondition",
): Promise<void> {
  const current = await request.get("/api/settings");
  expect(current.status(), `${slice}: read settings`).toBe(200);
  const settings = (await current.json()) as Record<string, unknown>;
  const res = await request.put("/api/settings", {
    data: { ...settings, testBench: { enabled: true } },
  });
  expect(res.status(), `${slice}: PUT /api/settings testBench.enabled`).toBe(200);
  const body = (await res.json()) as { testBench?: { enabled?: boolean } };
  expect(body.testBench?.enabled, `${slice}: the TestBench feature is on`).toBe(true);
}

/** Open the bench list of the project. */
export async function gotoBenchList(page: Page, projectId: string): Promise<void> {
  const res = await page.goto(`/projects/${projectId}`);
  expect(res?.status()).toBe(200);
}

/**
 * Create a TestBench on the spec `slug` from the first empty slot, as a user
 * does, and give the id of the bench. `slice` names the owner of the step in a
 * failure.
 */
export async function createSpecBoundBench(
  page: Page,
  projectId: string,
  slug: string,
  slice: string,
): Promise<number> {
  await gotoBenchList(page, projectId);
  await expect(page.getByText("Bench 1")).toBeVisible();
  await page.getByText("Bench 1").locator("xpath=ancestor::button[1]").click();
  await page.getByRole("button", { name: "Create a TestBench" }).click();
  const dialog = page.getByRole("dialog", { name: "Create a TestBench" });
  await expect(dialog, `${slice}: spec-picker modal opens`).toBeVisible();
  await dialog.getByRole("radio", { name: new RegExp(`^${slug}`) }).click();
  await dialog.getByRole("button", { name: "Create TestBench" }).click();
  await expect(dialog, `${slice}: modal closes on Create`).toBeHidden();
  await expect(page, `${slice}: navigates to the new bench's detail view`).toHaveURL(
    new RegExp(`/projects/${projectId}/benches/\\d+$`),
  );
  return Number(page.url().split("/").at(-1));
}

/** Open the TestBench tab of the bench on its Cases review. */
export async function openCasesReview(page: Page): Promise<void> {
  await page
    .getByRole("tablist")
    .getByRole("tab", { name: /^TestBench/ })
    .click();
  await expect(page.getByRole("tabpanel")).toBeVisible();
  await showTestBenchCasesView(page);
}

/** The plan and the results of the spec that the bench has. */
export async function fetchPlanAndResults(
  request: APIRequestContext,
  projectId: string,
  benchId: number,
): Promise<{ plan: TestCasesPlan; results: { caseResults: Record<string, unknown> } | null }> {
  const res = await request.get(`/api/projects/${projectId}/benches/${benchId}/testbench/plan`);
  expect(res.status()).toBe(200);
  return (await res.json()) as Awaited<ReturnType<typeof fetchPlanAndResults>>;
}

/** The row of the spec `slug` in the first list of the picker, outside each group. */
export const defaultRow = (dialog: Locator, slug: string): Locator =>
  dialog
    .locator('[role="radiogroup"] > div:not([role="group"])')
    .getByRole("radio", { name: new RegExp(`^${slug}`) });
