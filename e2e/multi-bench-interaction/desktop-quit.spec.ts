import { expect } from "@playwright/test";
import { test } from "./_support/desktop-app.js";

// The desktop app holds its quit until its server has stopped. Only the real Electron shows
// whether the second quit then ends the app, because it ignores one that comes too early.
// With no plugin to wait for, the server stops at once, so this is the earliest one.

test("the desktop app ends when it quits with no plugin running", async ({ desktop }) => {
  desktop.writeHome({ id: 1, projectId: "quit", branch: "issue-1" });
  const { app, request } = await desktop.start();
  const { plugins } = (await (await request.get("/api/plugins")).json()) as {
    plugins: { id: string }[];
  };
  expect(plugins).not.toEqual([]);
  for (const { id } of plugins) {
    const res = await request.post(`/api/plugins/${id}/disable`, { data: {} });
    expect(res.ok(), `precondition: disable ${id}`).toBe(true);
  }

  const main = app.process();
  try {
    // In a later task, so that this call has its answer before the app ends.
    await app.evaluate(({ app: electron }) => void setImmediate(() => electron.quit()));
    await expect.poll(() => main.exitCode, { timeout: 5_000 }).toBe(0);
  } finally {
    // An app that did not end would also hold up the end of the test.
    main.kill("SIGKILL");
  }
});
