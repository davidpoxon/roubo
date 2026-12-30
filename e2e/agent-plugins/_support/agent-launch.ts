// The launch of an agent from a bench, and the terminal sessions, the captured
// command line and the notifications that it leaves.
import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import type { BenchNotification, TerminalSession } from "@roubo/shared";
import { listSessions, readBenches, type BenchRef } from "../../e2e-flow/_support/benches.js";
import { readCapturedArgv } from "./argv-log.js";

/** A read that shows nothing yet is tried again for this long, then the journey reports it. */
const SETTLE_MS = 15_000;
const POLL_MS = 250;

/** The first answer of `read` that `done` accepts, or its last answer. */
async function lastAnswer<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + SETTLE_MS;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() >= deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

/**
 * The Terminal tab of a bench. The tab of a session, such as `Terminal 1`, is a tab too. The
 * name does not end there, because a mark for a notification can follow it.
 */
export const terminalTab = (page: Page): Locator =>
  page.getByRole("tab", { name: /^Terminal(?! \d)/ });

/** Open the bench on its Terminal tab. */
export async function openTerminalTab(page: Page, bench: BenchRef): Promise<void> {
  const res = await page.goto(`/projects/${bench.projectId}/benches/${bench.benchId}`);
  expect(res?.status(), "GET the bench detail page").toBe(200);
  const tab = terminalTab(page);
  await expect(tab, "the bench detail view has a Terminal tab").toBeVisible();
  await tab.click();
}

/**
 * Open the launch menu of the Agent split button.
 *
 * The menu shows its sections before the presets and the agents are read, so a
 * wait for the menu alone would let a journey read an empty list. This waits for
 * the first row of `rows` as well. The two waits assert nothing: a menu that
 * stays empty is left to the journey, which reports it with the step and the
 * slice that own it.
 */
export async function openLaunchMenu(
  page: Page,
  rows: "agents" | "presets" = "agents",
): Promise<Locator> {
  const trigger = page.getByRole("button", { name: "Choose launch option" }).first();
  await expect(trigger, "the Agent split button offers a launch menu").toBeVisible({
    timeout: SETTLE_MS,
  });
  await trigger.click();
  const menu = page.getByRole("menu");
  await menu.waitFor({ state: "visible", timeout: SETTLE_MS }).catch(() => {});
  const row =
    rows === "agents"
      ? menu.getByTestId("launch-agent-item")
      : menu.locator('[data-testid^="launch-preset-"]');
  await row
    .first()
    .waitFor({ state: "visible", timeout: SETTLE_MS })
    .catch(() => {});
  return menu;
}

/** The name of the section of the launch menu that lists each agent. */
export const ALL_AGENTS_SECTION = "All agents";

/** The row of an agent in the "All agents" section of the launch menu. */
export function allAgentsRow(page: Page, agentName: string): Locator {
  return page
    .getByRole("group", { name: ALL_AGENTS_SECTION })
    .getByRole("menuitem", { name: new RegExp(`^${agentName}:`) });
}

/** The tab of the session with this label. The marks of a tab are a part of its name. */
export const sessionTab = (page: Page, label: string): Locator =>
  page.getByRole("tab").filter({ has: page.getByText(label, { exact: true }) });

/** Click an element that a journey may find missing, and then reports. */
export async function clickIfPresent(locator: Locator): Promise<void> {
  if ((await locator.count()) === 1) await locator.click();
}

/** Sessions as a report of a journey names them. */
export function describeSessions(sessions: TerminalSession[]): string {
  if (sessions.length === 0) return "no terminal session was created";
  return sessions
    .map(
      ({ id, label, status, agentPluginId, command }) =>
        `${id} "${label}": status=${status}, agent=${agentPluginId ?? "none"}, command=${command ?? "none"}`,
    )
    .join("; ");
}

/** The first live session of the agent `pluginId`, if one comes, and each session of the bench. */
export async function waitForLiveSession(
  request: APIRequestContext,
  bench: BenchRef,
  pluginId: string,
): Promise<{ live?: TerminalSession; seen: TerminalSession[] }> {
  const isLive = (s: TerminalSession) => s.agentPluginId === pluginId && s.status === "live";
  const seen = await lastAnswer(
    () => listSessions(request, bench),
    (sessions) => sessions.some(isLive),
  );
  return { live: seen.find(isLive), seen };
}

/** What a stub agent wrote as it started, once `read` finds it, or null when it did not run. */
export function waitForCaptured<T>(read: () => T | null): Promise<T | null> {
  return lastAnswer(
    () => Promise.resolve(read()),
    (value) => value !== null,
  );
}

/** The command line that the launch gave the Claude stub, or null when it did not run. */
export const waitForCapturedArgv = () => waitForCaptured(readCapturedArgv);

/** The notifications of the bench, read through the route that the bench screens use. */
export async function readNotifications(
  request: APIRequestContext,
  { projectId, benchId }: BenchRef,
): Promise<BenchNotification[]> {
  const bench = (await readBenches(request, projectId)).find((entry) => entry.id === benchId);
  return bench?.notifications ?? [];
}

/** Notifications as a report of a journey names them. */
export function describeNotifications(notifications: BenchNotification[]): string {
  if (notifications.length === 0) return "no notifications on the bench";
  return notifications
    .map(
      ({ type, createdAt, sourceSessionId, metadata }) =>
        `${type} at ${createdAt} (session ${sourceSessionId ?? "none"}, metadata ${JSON.stringify(metadata ?? null)})`,
    )
    .join("; ");
}
