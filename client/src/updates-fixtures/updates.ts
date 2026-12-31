import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";

// The screen `updates`: 29 releases, and the running one is the newest. The version of the
// oldest one has 157 characters, to show what the list does with a long label.

const DAY_MS = 24 * 60 * 60_000;

const OLDEST = `0.5.0-${"long".repeat(37)}.27`;

/** 0.5.26 of 3 December 2026 down to 0.5.0, three days apart. */
const earlier = Array.from({ length: 27 }, (_, index) => ({
  version: index < 26 ? `0.5.${26 - index}` : OLDEST,
  buildDate: new Date(Date.UTC(2026, 11, 3, 9) - index * 3 * DAY_MS).toISOString(),
}));

/** 14:02 of today, on the clock of the user. */
const checkedAt = new Date(new Date().setHours(14, 2, 0, 0)).toISOString();

export default {
  state: {
    support: "full",
    running: { version: "0.6.1", kind: "stable", buildDate: "2026-12-21T09:00:00Z" },
    channel: "stable",
    phase: "current",
    checkedAt,
    targets: [{ version: "0.6.0", buildDate: "2026-12-07T09:00:00Z" }, ...earlier].map((build) => ({
      ...build,
      kind: "stable",
      size: 142_000_000,
      drops: [],
      held: false,
      blocked: build.version === OLDEST,
    })),
  },
} satisfies UpdateScreenFixture;
