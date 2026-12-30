import { expect, test, type Page } from "@playwright/test";
import { destroyAllSessions } from "../e2e-flow/_support/benches.js";
import { registerFixtureProject, resetWithScenario } from "../e2e-flow/_support/scenario.js";

// E2E: the pile of waiting benches takes the place of a dashboard, which then leaves the page.
// The user must find the dashboard at the same place after Show benches. jsdom computes no
// layout, so only a browser moves a scroll area back when its content goes away.

const BENCH = { projectId: "pile-scroll", benchId: 1 };

test.beforeEach(async ({ page, request }) => {
  await resetWithScenario(request, "pile-scroll", "2026-01-01T00:00:00.000Z");
  await registerFixtureProject(request, {
    projectId: BENCH.projectId,
    seedBenches: [1, 2, 3, 4, 5, 6].map((number) => ({
      assignedIssue: {
        number,
        integrationId: "github-com",
        externalId: String(number),
        title: `Bench ${number}`,
      },
    })),
  });
  // One column of cards, so each dashboard is higher than the window.
  await page.setViewportSize({ width: 760, height: 500 });
});

test.afterEach(({ request }) => destroyAllSessions(request, BENCH));

/** How far each scroll area of the page is scrolled, without the ones at their start. */
const scrolled = (page: Page) =>
  page
    .locator("main, main *")
    .evaluateAll((all) => all.map(({ scrollTop }) => scrollTop).filter((top) => top > 0));

for (const { name, path } of [
  { name: "All Benches", path: "/" },
  { name: "the Benches page of a project", path: `/projects/${BENCH.projectId}` },
]) {
  test(`Show benches gives ${name} back at the place where the user left it`, async ({
    page,
    request,
  }) => {
    await page.goto(path);
    await page.getByText("Bench 6").first().scrollIntoViewIfNeeded();
    const before = await scrolled(page);
    expect(before).toHaveLength(1);

    // A plain shell that is quiet waits for the user.
    const { projectId, benchId } = BENCH;
    await request.post(`/api/projects/${projectId}/benches/${benchId}/terminals`, { data: {} });
    await page.getByRole("button", { name: "Show benches" }).click();
    await expect(page.getByText("Bench 6").first()).toBeAttached();
    expect(await scrolled(page)).toEqual(before);
  });
}

test.describe("a cut list that must load again after Show benches", () => {
  const PROJECT_ID = "pile-cut-list";
  const indicator = (page: Page) => page.getByTestId("cut-list-page-indicator");
  let answerIssues: () => void;

  // The user is at the end of page 2 when the pile takes the place of the page. It shows for so
  // long that the client drops the issues, and the answer to the next read of them waits.
  test.beforeEach(async ({ page, request }) => {
    await resetWithScenario(request, "cut-list-pagination", "2026-01-01T00:00:00.000Z", {
      plugins: ["e2e-stub"],
    });
    await registerFixtureProject(request, {
      projectId: PROJECT_ID,
      plugin: "e2e-stub",
      integrationConfig: { pageSize: 3 },
      seedBenches: [
        {
          assignedIssue: {
            number: 1,
            integrationId: "e2e-stub",
            externalId: "acme/widgets#1",
            title: "Bench 1",
          },
        },
      ],
    });
    await page.setViewportSize({ width: 1000, height: 360 });
    await page.clock.install();
    await page.goto(`/projects/${PROJECT_ID}`);
    await page.getByRole("button", { name: "Next page" }).click();
    await expect(indicator(page)).toContainText("Page 2");
    await page.getByText("#206", { exact: true }).scrollIntoViewIfNeeded();

    await request.post(`/api/projects/${PROJECT_ID}/benches/1/terminals`, { data: {} });
    await expect(page.getByRole("button", { name: "Show benches" })).toBeVisible();
    await page.clock.fastForward("06:00");
    const answered = new Promise<void>((resolve) => (answerIssues = resolve));
    await page.route(`**/api/projects/${PROJECT_ID}/issues?*`, async (route) => {
      await answered;
      await route.continue();
    });
  });
  test.afterEach(({ request }) =>
    destroyAllSessions(request, { projectId: PROJECT_ID, benchId: 1 }),
  );

  /** The position of the one scroll area of the page that is not at its start. */
  const position = async (page: Page) => (await scrolled(page)).at(0) ?? 0;

  test("is on its page, at its place, when the rows come", async ({ page }) => {
    await page.getByRole("button", { name: "Show benches" }).click();
    await expect(page.getByText("Loading...")).toBeVisible();
    expect(await position(page)).toBe(0);

    answerIssues();
    await expect(indicator(page)).toContainText("Page 2");
    await expect(page.getByText("#206", { exact: true })).toBeInViewport();
    expect(await position(page)).toBeGreaterThan(0);
  });

  test("stays at its start when the user scrolls before the rows come", async ({ page }) => {
    await page.getByRole("button", { name: "Show benches" }).click();
    await page.getByText("Loading...").hover();
    // `mouse.wheel` does not wait until the page has the event.
    const wheel = await page.evaluateHandle(() => ({
      came: new Promise((resolve) => addEventListener("wheel", resolve, { once: true })),
    }));
    await page.mouse.wheel(0, 10);
    await wheel.evaluate(async ({ came }) => void (await came));

    answerIssues();
    await expect(indicator(page)).toContainText("Page 2");
    expect(await position(page)).toBe(0);
  });
});
