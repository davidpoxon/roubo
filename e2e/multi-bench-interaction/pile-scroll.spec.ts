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
