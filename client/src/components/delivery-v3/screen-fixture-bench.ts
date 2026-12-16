import type { Bench } from "@roubo/shared";
import {
  SCREEN_FIXTURE_BENCH,
  SCREEN_FIXTURE_BENCH_ID,
  SCREEN_FIXTURE_PROJECT_ID,
  type ScreenFixture,
} from "@roubo/shared/delivery-v3/screen-fixture";

// The bench and the opened unit of a screen fixture (DCB-WU-028), for the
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
