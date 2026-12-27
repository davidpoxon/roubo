import fs from "node:fs";
import { createRequire } from "node:module";
import { expect, type Locator, type Page } from "@playwright/test";

// Shared real-rendering WCAG AA color-contrast helpers, extracted from
// spec-picker-contrast.spec.ts (#943) when a second surface needed the same
// technique (#1111). jsdom has no layout/paint engine, so axe silently reports
// zero color-contrast violations there even when text fails AA; the only way to
// decide the rule is to run it in a real browser against the BUILT app. The
// subtleties encoded below (frozen transitions, the two-frame settle after a
// theme flip, treating `incomplete` as not-a-failure) are exactly what rots when
// duplicated, so they live here once and every contrast spec imports them.

// The minified dist of axe-core, run in the page so that `window.axe` is
// available; @axe-core/playwright is not a dependency, so we wire the injection
// and the scoped run by hand. The source runs without a script element, which
// would cost each page twice the time: it is 0.6 MB, and a trace copies the DOM.
const require = createRequire(import.meta.url);
const AXE = fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");

export type Theme = "light" | "dark";

/**
 * Toggle the app's dark-mode class on `<html>`, matching what
 * `useSettings.applyTheme` does (the class-based `dark` variant, see
 * client/src/globals.css). The settings query has staleTime Infinity and never
 * refetches mid-test, so nothing re-runs applyTheme to clobber this. Transitions
 * are frozen (see {@link injectAxe}), so the new theme's colours resolve
 * instantly; wait two animation frames for the style recalc + paint to settle
 * before the caller runs axe, otherwise a mid-flip intermediate colour would be
 * measured instead of the settled one.
 */
export async function setTheme(page: Page, theme: Theme): Promise<void> {
  await page.evaluate(async (t) => {
    document.documentElement.classList.toggle("dark", t === "dark");
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  }, theme);
}

/** How much content the scroll containers of the page hide together, in pixels. */
async function hiddenHeight(page: Page): Promise<number> {
  return page.evaluate(async () => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    const containers = [...document.querySelectorAll("*")].filter(
      (el) => /auto|scroll/.test(getComputedStyle(el).overflowY) && el.checkVisibility(),
    );
    return containers.reduce((sum, el) => sum + el.scrollHeight - el.clientHeight, 0);
  });
}

/**
 * Do `scan` in a window as tall as its content. The app scrolls inside a
 * container of its own, and axe skips text that is scrolled out of view there,
 * so a scan in the usual window says nothing about what is below the fold
 * (#1989). A container of a fixed height still scrolls after this.
 */
async function inTallWindow<T>(page: Page, scan: () => Promise<T>): Promise<T> {
  const usual = page.viewportSize();
  if (usual === null) return scan();
  let { height } = usual;
  let hidden = await hiddenHeight(page);
  while (hidden > 1) {
    height += hidden;
    await page.setViewportSize({ width: usual.width, height });
    const rest = await hiddenHeight(page);
    if (rest >= hidden) break;
    hidden = rest;
  }
  try {
    return await scan();
  } finally {
    await page.setViewportSize(usual);
  }
}

/**
 * Run axe's color-contrast rule scoped to the given subtree and assert zero
 * violations. Scoping to one element (not the whole page) keeps the check on the
 * surface under test; `violations` holds only definite AA failures (axe puts
 * can't-determine-background cases in `incomplete`, which we intentionally
 * ignore). Each node's `html` is captured so a failure names the exact offending
 * element.
 */
export async function expectNoContrastViolations(
  page: Page,
  scope: Locator,
  label: string,
): Promise<void> {
  const handle = await scope.elementHandle();
  expect(handle, `${label}: scope element resolved`).not.toBeNull();
  const scan = async (el: SVGElement | HTMLElement | null) => {
    const globalAxe = (
      window as unknown as { axe: { run: (...args: unknown[]) => Promise<unknown> } }
    ).axe;
    const results = (await globalAxe.run(el as Element, {
      runOnly: { type: "rule", values: ["color-contrast"] },
    })) as {
      violations: Array<{
        id: string;
        nodes: Array<{ target: unknown[]; html?: string; failureSummary?: string }>;
      }>;
    };
    return results.violations.map((v) => ({
      id: v.id,
      nodes: v.nodes.map((n) => ({ target: n.target, html: n.html, summary: n.failureSummary })),
    }));
  };
  const violations = await inTallWindow(page, () => page.evaluate(scan, handle));
  expect(violations, `${label}: axe color-contrast violations`).toEqual([]);
}

/**
 * Scan a subtree in both themes and assert zero color-contrast violations in
 * each, then restore the light default. axe must already be injected on the page.
 */
export async function scanBothThemes(page: Page, scope: Locator, state: string): Promise<void> {
  for (const theme of ["light", "dark"] as const) {
    await setTheme(page, theme);
    await expectNoContrastViolations(page, scope, `${state} (${theme})`);
  }
  await setTheme(page, "light");
}

/** Inject axe-core into the page and freeze CSS transitions so a scan is deterministic. */
export async function injectAxe(page: Page): Promise<void> {
  await page.evaluate(AXE);
  // Freeze CSS transitions/animations. Many elements carry `transition-colors`,
  // so a live theme flip animates each one from its dark to its light colour
  // over ~150ms; an axe run fired mid-flip would measure a transient
  // intermediate colour (a false-positive contrast failure), not the settled
  // AA-compliant value. Killing transition/animation durations makes the theme
  // change instantaneous and the measurement deterministic.
  await page.addStyleTag({
    content:
      "*, *::before, *::after { transition-duration: 0s !important; animation-duration: 0s !important; animation-delay: 0s !important; }",
  });
}

/** The axe impact levels a full-ruleset audit fails on (APCC-TC-022, #1306). */
const BLOCKING_IMPACTS = ["serious", "critical"];

/**
 * Run axe's FULL ruleset over the whole document and assert zero violations of
 * serious or critical impact. Minor and moderate findings are not failures here,
 * and `incomplete` results are ignored as in {@link expectNoContrastViolations}.
 *
 * The whole page is scanned rather than one surface, because a regression can
 * sit anywhere on the screen: the #1304 contrast failure was in the sidebar, not
 * in the card under test. Each violation is reported as its rule id, impact and
 * help text, and each offending node as its selector target and its html, so a
 * red run names the rule and the element without a trace viewer.
 */
export async function expectNoSeriousViolations(page: Page, label: string): Promise<void> {
  const scan = async (impacts: string[]) => {
    const globalAxe = (
      window as unknown as { axe: { run: (...args: unknown[]) => Promise<unknown> } }
    ).axe;
    const results = (await globalAxe.run(document, {
      resultTypes: ["violations"],
    })) as {
      violations: Array<{
        id: string;
        impact?: string | null;
        help: string;
        nodes: Array<{ target: unknown[]; html?: string; failureSummary?: string }>;
      }>;
    };
    return results.violations
      .filter((v) => v.impact != null && impacts.includes(v.impact))
      .map((v) => ({
        rule: v.id,
        impact: v.impact,
        help: v.help,
        nodes: v.nodes.map((n) => ({
          target: n.target.map(String).join(" "),
          html: n.html,
          summary: n.failureSummary,
        })),
      }));
  };
  const violations = await inTallWindow(page, () => page.evaluate(scan, BLOCKING_IMPACTS));
  expect(violations, `${label}: axe serious or critical violations`).toEqual([]);
}

/**
 * Audit the whole page in both themes with {@link expectNoSeriousViolations},
 * then restore the light default. axe must already be injected on the page.
 */
export async function auditPageBothThemes(page: Page, state: string): Promise<void> {
  for (const theme of ["light", "dark"] as const) {
    await setTheme(page, theme);
    await expectNoSeriousViolations(page, `${state} (${theme})`);
  }
  await setTheme(page, "light");
}

/** The tags of the rules of WCAG 2.1 A and AA in axe. */
export const WCAG_21_AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

/**
 * Run the rules of WCAG 2.1 A and AA over the whole document and assert zero
 * violations of any impact (DCB-TC-020, DCB-TC-128). `incomplete` results are
 * ignored as in {@link expectNoContrastViolations}. axe must already be
 * injected on the page. `disabled` names rules that a screen does not run yet:
 * give the reason where you name one.
 */
export async function expectNoWcagAaViolations(
  page: Page,
  label: string,
  disabled: string[] = [],
): Promise<void> {
  const scan = async ({ tags, off }: { tags: string[]; off: string[] }) => {
    const globalAxe = (
      window as unknown as { axe: { run: (...args: unknown[]) => Promise<unknown> } }
    ).axe;
    const results = (await globalAxe.run(document, {
      runOnly: { type: "tag", values: tags },
      rules: Object.fromEntries(off.map((id) => [id, { enabled: false }])),
      resultTypes: ["violations"],
    })) as {
      violations: Array<{
        id: string;
        impact?: string | null;
        nodes: Array<{ target: unknown[]; html?: string; failureSummary?: string }>;
      }>;
    };
    return results.violations.map((v) => ({
      rule: v.id,
      impact: v.impact,
      nodes: v.nodes.map((n) => ({
        target: n.target.map(String).join(" "),
        html: n.html,
        summary: n.failureSummary,
      })),
    }));
  };
  const violations = await inTallWindow(page, () =>
    page.evaluate(scan, { tags: WCAG_21_AA_TAGS, off: disabled }),
  );
  expect(violations, `${label}: axe WCAG 2.1 AA violations`).toEqual([]);
}

/** {@link expectNoWcagAaViolations} in the light and the dark theme, then light again. */
export async function expectNoWcagAaViolationsBothThemes(
  page: Page,
  label: string,
  disabled: string[] = [],
): Promise<void> {
  for (const theme of ["light", "dark"] as const) {
    await setTheme(page, theme);
    await expectNoWcagAaViolations(page, `${label} (${theme})`, disabled);
  }
  await setTheme(page, "light");
}
