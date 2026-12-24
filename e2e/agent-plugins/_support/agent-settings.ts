// The settings of the agents: their screen, their fields and what the agent
// inventory says of them.
import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import type { PluginPermissions } from "@roubo/shared";

/** Select a tab of the settings page, which is open. */
export async function selectSettingsTab(page: Page, name: "Jigs" | "AI Agents"): Promise<void> {
  const tab = page.getByRole("tab", { name });
  await expect(tab, `the ${name} settings tab renders`).toBeVisible();
  await tab.click();
}

/** Open the settings page on one of its tabs. */
export async function openSettingsTab(page: Page, name: "Jigs" | "AI Agents"): Promise<void> {
  const res = await page.goto("/settings");
  expect(res?.status(), "GET /settings").toBe(200);
  await selectSettingsTab(page, name);
}

/**
 * Choose an option of the field `field` of a configuration form.
 *
 * React Aria's Select has its trigger, a button, inside the element with the
 * test id, and puts its list in the body of the document. So the option is found
 * on the page and not in `scope`.
 */
export async function selectChoice(
  page: Page,
  scope: Locator,
  field: string,
  label: string,
): Promise<void> {
  await scope.getByTestId(`config-field-${field}`).locator("button").click();
  await page.getByRole("option", { name: label, exact: true }).click();
}

/** The permissions that a consent step shows, as a report of a journey names them. */
export function summarisePrivileges(permissions: Partial<PluginPermissions> | undefined): string {
  return [
    `network.hosts=${JSON.stringify(permissions?.network?.hosts ?? [])}`,
    `credentials.slots=${JSON.stringify(permissions?.credentials?.slots ?? [])}`,
    `filesystem.paths=${JSON.stringify(permissions?.filesystem?.paths ?? [])}`,
    `processes=${JSON.stringify(permissions?.processes ?? false)}`,
    `ports=${JSON.stringify(permissions?.ports ?? false)}`,
    `docker=${JSON.stringify(permissions?.docker ?? false)}`,
  ].join(", ");
}

export type ProbeState = "loading" | "resolved" | "failed";

/** One agent as the agent inventory reports it. */
export interface AgentSnapshot {
  id: string;
  unavailable: { reason: string } | null;
  choiceProbes?: Record<string, { state: ProbeState }>;
}

/** The agent `pluginId` of the agent inventory. */
export async function readAgent(
  request: APIRequestContext,
  pluginId: string,
): Promise<AgentSnapshot | undefined> {
  const res = await request.get("/api/agents");
  expect(res.status(), "GET /api/agents").toBe(200);
  const body = (await res.json()) as { agents: AgentSnapshot[] };
  return body.agents.find((agent) => agent.id === pluginId);
}

/**
 * The state of the probe of `field`, or `undefined` while the agent is
 * unavailable: the host never starts the probes of an unavailable agent, so its
 * field reads `loading` on every read, and that says nothing about a probe.
 */
export async function readProbeState(
  request: APIRequestContext,
  pluginId: string,
  field: string,
): Promise<ProbeState | undefined> {
  const agent = await readAgent(request, pluginId);
  if (!agent || agent.unavailable !== null) return undefined;
  return agent.choiceProbes?.[field]?.state;
}
