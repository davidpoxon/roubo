// The split of the terminal tab of a bench, as the page shows it.
import { isDeepStrictEqual } from "node:util";
import type { APIRequestContext, Page } from "@playwright/test";
import { waitUntil } from "../../agent-plugins/_support/tolerated-wait.js";
import type { JourneyStep, Observer } from "../../component-plugins/_support/step-runner.js";
import { liveSessions, type BenchRef } from "../../e2e-flow/_support/benches.js";

export const SETTLE_MS = 5_000;

export const SPLITS = {
  title: "SplitLayoutEngine: split tree, accessible separators and the four split actions",
};
export const SAVED = {
  title: "Persist and restore split layouts per bench through LayoutHydrator",
};

/** Take a step, and compare what `read` then finds with what the journey expects. */
export async function observeStep<T>(
  observe: Observer,
  step: JourneyStep,
  id: string,
  expected: string,
  { act, read, wanted }: { act: () => Promise<unknown>; read: () => Promise<T>; wanted: T },
): Promise<void> {
  let found: unknown;
  try {
    await act();
    await waitUntil(async () => isDeepStrictEqual((found = await read()), wanted), SETTLE_MS);
  } catch (error) {
    found = String(error);
  }
  const show = (value: unknown) => JSON.stringify(value);
  observe(
    step,
    id,
    isDeepStrictEqual(found, wanted),
    `${expected}: ${show(wanted)}`,
    show(found) ?? "nothing could be read",
  );
}

/** The names on the page of the shells that run, in the order in which they started. */
export const shellNames = async (request: APIRequestContext, bench: BenchRef) =>
  (await liveSessions(request, bench))
    .filter(({ agentPluginId, command }) => !agentPluginId && !command)
    // The page leaves out the name of the bench, which comes after the dash.
    .map(({ label }) => label.split(" - ")[0]);

/** Each pane on the page, as percentages of the terminal area, in the order of `names`. */
export async function readPanes(page: Page, names: string[]) {
  const places = await page.getByRole("group").evaluateAll((groups) =>
    groups.map((group) => {
      const pane = group.getBoundingClientRect();
      const area = (group.parentElement ?? group).getBoundingClientRect();
      const [left, top, width, height] = [
        (pane.left - area.left) / area.width,
        (pane.top - area.top) / area.height,
        pane.width / area.width,
        pane.height / area.height,
      ].map((share) => Math.round(share * 100));
      return { name: group.getAttribute("aria-label"), place: { left, top, width, height } };
    }),
  );
  return names.map((name) => places.find((pane) => pane.name === name)?.place ?? null);
}

/** Each separator between two panes, from the left and the top. */
export const readSeparators = (page: Page) =>
  page.getByRole("separator", { name: "Resize panes" }).evaluateAll((separators) =>
    separators.map((separator) => ({
      orientation: separator.getAttribute("aria-orientation"),
      valuenow: separator.getAttribute("aria-valuenow"),
      focused: separator === document.activeElement,
    })),
  );

/** The button that opens the menu of a pane, and an action in that menu. */
export function paneMenu(page: Page, pane: string, action: string) {
  const name = `Pane menu for ${pane}`;
  return {
    button: page.getByRole("button", { name, exact: true }),
    // The menu of another pane can still be on the page, on its way out.
    item: page
      .getByRole("menu", { name, exact: true })
      .getByRole("menuitem", { name: action, exact: true }),
  };
}

/** Choose an action in the menu of a pane. */
export async function choose(page: Page, pane: string, action: string): Promise<void> {
  const { button, item } = paneMenu(page, pane, action);
  await button.click();
  await item.click();
}
