import { expect, test } from "@playwright/test";
import { loadAppShell, resetWithScenario } from "./_support/scenario.js";

// E2E: Chromium allows six HTTP/1.1 connections to one host, for all the windows of
// the app together. An event stream holds one for as long as its window is open, so
// only a browser shows that the requests of the app still get a connection.

// The main window, and the eight others that Roubo allows (`WINDOW_CAP` of
// electron/src/window-cap.ts).
const WINDOWS = 9;

test.beforeEach(({ request }) =>
  resetWithScenario(request, "event-stream-windows", "2026-01-01T00:00:00.000Z"),
);

test("each of nine open windows still gets an answer from the server", async ({ page }) => {
  const pages = [page];
  while (pages.length < WINDOWS) pages.push(await page.context().newPage());
  for (const each of pages) await loadAppShell(each);

  const statuses = await Promise.all(
    pages.map((each) =>
      each.evaluate(async () => {
        const answer = await fetch("/api/projects", { signal: AbortSignal.timeout(5_000) });
        return answer.status;
      }),
    ),
  );
  expect(statuses).toEqual(pages.map(() => 200));
});
