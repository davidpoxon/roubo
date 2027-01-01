import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import returnFailed from "./return-failed";
import updates from "./updates";

// The screen `updates-after-return`: 0.5.2 runs after a return from 0.6.1, and Roubo holds
// back 0.6.1 and 0.6.0. The list has 29 releases, and the version of the oldest one has 157
// characters.

const DAY_MS = 24 * 60 * 60_000;

const LEFT = updates.state.running;
const OLDEST = updates.state.targets[updates.state.targets.length - 1].version;

/** 0.5.1 of 19 September 2026 and 0.5.0, and then 0.4.23 down to the oldest, three days apart. */
const earlier = Array.from({ length: 26 }, (_, index) => ({
  version: index < 2 ? `0.5.${1 - index}` : index < 25 ? `0.4.${25 - index}` : OLDEST,
  buildDate: new Date(Date.UTC(2026, 8, 19, 9) - index * 3 * DAY_MS).toISOString(),
}));

export default {
  state: {
    ...updates.state,
    running: { version: "0.5.2", kind: "stable", buildDate: "2026-09-22T09:00:00Z" },
    returnedFrom: LEFT,
    // 14:31 of today, on the clock of the user.
    checkedAt: new Date(new Date().setHours(14, 31, 0, 0)).toISOString(),
    targets: [LEFT, { version: "0.6.0", buildDate: "2026-12-07T09:00:00Z" }, ...earlier].map(
      ({ version, buildDate }, index) => ({
        version,
        buildDate,
        kind: "stable",
        size: 142_000_000,
        drops: [],
        held: index < 2,
        blocked: index > 2,
      }),
    ),
  },
  notes: returnFailed.notes,
} satisfies UpdateScreenFixture;
