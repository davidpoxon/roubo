import type { Bench } from "@roubo/shared";
import {
  SCREEN_FIXTURE_BENCH,
  SCREEN_FIXTURE_BENCH_ID,
  SCREEN_FIXTURE_PROJECT_ID,
  type ScreenFixture,
} from "@roubo/shared/delivery-v3/screen-fixture";
import type { V3TabView } from "./V3DeliveryTab";

// The bench and the opened view of a screen fixture (DCB-WU-028), for the
// page of the fixture bench (see ScreenFixtureBench).

/** The Spec Bench that the tab of a fixture draws. */
export function screenFixtureBench(fixture: ScreenFixture | undefined): Bench {
  const slug =
    fixture?.record !== null && typeof fixture?.record?.spec_slug === "string"
      ? fixture.record.spec_slug
      : "demo-spec";
  return {
    id: SCREEN_FIXTURE_BENCH_ID,
    projectId: SCREEN_FIXTURE_PROJECT_ID,
    branch: SCREEN_FIXTURE_BENCH,
    workspacePath: "",
    status: "active",
    ports: {},
    components: {},
    createdAt: "2026-12-15T09:00:00Z",
    provisioningSteps: [],
    teardownSteps: [],
    notifications: [],
    variant: "specbench",
    focusedSpecPath: `.specifications/${slug}`,
    deliveryBindMode: "attach",
  };
}

/** The unit whose view the fixture opens, or null. */
export function openedUnitOf(fixture: ScreenFixture): string | null {
  const { open } = fixture;
  return open?.kind === "view" && open.name === "unit" ? open.subject : null;
}

/** A dialog that a fixture opens over the bench. */
export type ScreenFixtureDialog = "setup" | "images" | "relaunch" | "relaunch-model" | "ledger";

const FIXTURE_DIALOGS: readonly ScreenFixtureDialog[] = [
  "setup",
  "images",
  "relaunch",
  "relaunch-model",
  "ledger",
];

/** The dialog that the fixture opens over the bench, or null. */
export function openedDialogOf(fixture: ScreenFixture): ScreenFixtureDialog | null {
  const { open } = fixture;
  if (open?.kind !== "dialog") return null;
  return FIXTURE_DIALOGS.find((name) => name === open.name) ?? null;
}

/** The screen that the fixture opens in place of the board, or null. */
export function openedViewOf(fixture: ScreenFixture): V3TabView | null {
  const { open } = fixture;
  if (open?.kind !== "view") return null;
  if (open.name === "digest") return { name: "digest" };
  if (open.name === "steer") return { name: "steer" };
  if (open.name === "decisions") return { name: "decisions", decision: open.subject };
  if (open.name === "merge" && open.subject !== null) return { name: "merge", unit: open.subject };
  if (open.name === "map") return { name: "map", unit: open.subject };
  const unit = openedUnitOf(fixture);
  return unit === null ? null : { name: "unit", unit };
}
