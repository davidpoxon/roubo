import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";

// The screen `updates-checking`: the running build is the newest one, and a check runs.

const EARLIER = [
  { version: "0.6.0", buildDate: "2026-12-07T09:00:00Z" },
  { version: "0.5.2", buildDate: "2026-09-22T09:00:00Z" },
  { version: "0.5.1", buildDate: "2026-09-19T09:00:00Z" },
  { version: "0.5.0", buildDate: "2026-09-16T09:00:00Z" },
];

export default {
  state: {
    support: "full",
    running: { version: "0.6.1", kind: "stable", buildDate: "2026-12-21T09:00:00Z" },
    channel: "stable",
    phase: "checking",
    // 13:02 of today, on the clock of the user.
    checkedAt: new Date(new Date().setHours(13, 2, 0, 0)).toISOString(),
    targets: EARLIER.map((build) => ({
      ...build,
      kind: "stable",
      size: 142_000_000,
      drops: [],
      held: false,
      blocked: build.version === "0.5.0",
    })),
  },
} satisfies UpdateScreenFixture;
