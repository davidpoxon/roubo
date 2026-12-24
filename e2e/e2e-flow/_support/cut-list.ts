// The cut list of a project whose repository is one of `e2e/fixtures/`.
import { expect, type APIRequestContext, type Page } from "@playwright/test";

/**
 * Register the repository at `repoPath`, which has a `roubo.yaml` of its own, as
 * the project `projectId`. A project that an earlier run left is removed first.
 */
export async function registerProject(
  request: APIRequestContext,
  projectId: string,
  repoPath: string,
): Promise<void> {
  const cleanup = await request.delete(`/api/projects/${projectId}?force=true`);
  expect([204, 404]).toContain(cleanup.status());
  const res = await request.post("/api/projects", { data: { repoPath } });
  expect(res.status(), `register the fixture project ${projectId}`).toBe(201);
  const body = (await res.json()) as { id: string };
  expect(body.id).toBe(projectId);
}

/**
 * Name the stub plugin in the override of the user. The Configure dialog can then
 * save: its route refuses a project whose override names no integration. The
 * override holds the plugin only, so each other value of the repository, such as
 * its excluded statuses, still applies.
 */
export async function pinStubPlugin(request: APIRequestContext, projectId: string): Promise<void> {
  const res = await request.put(`/api/projects/${projectId}/integration/override`, {
    data: { plugin: "e2e-stub" },
  });
  expect(res.status(), "pin e2e-stub override").toBe(200);
}

/** The page shows each cut of `refs`. `step` names the step and its owner in a failure. */
export async function expectRefsVisible(
  page: Page,
  refs: readonly string[],
  step: string,
): Promise<void> {
  for (const ref of refs) {
    const cut = page.getByText(ref, { exact: true });
    await expect(cut, `${step}: expected cut ${ref} on this page`).toBeVisible();
  }
}

/** The page shows no cut of `refs`. */
export async function expectRefsAbsent(
  page: Page,
  refs: readonly string[],
  step: string,
): Promise<void> {
  for (const ref of refs) {
    const cut = page.getByText(ref, { exact: true });
    await expect(cut, `${step}: cut ${ref} should not be on this page`).toHaveCount(0);
  }
}
