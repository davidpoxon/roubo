import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import updates from "./updates";
import ready from "./updates-ready";

// The screen `updates-edge`: the running build is the newest draft build. The list has 32
// releases, and the version of the oldest one has 157 characters.

const RUNNING = {
  version: "0.6.2-rc.a1b2c3d",
  kind: "draft",
  buildDate: "2026-12-27T09:00:00Z",
} as const;

const EARLIER = [
  { version: "0.6.2-rc.9f3e2d1", kind: "draft", buildDate: "2026-12-24T09:00:00Z" },
  { version: "0.6.2-rc.4c7b8a0", kind: "draft", buildDate: "2026-12-22T09:00:00Z" },
  updates.state.running,
] as const;

export default {
  state: {
    ...updates.state,
    running: RUNNING,
    channel: "edge",
    targets: [
      ...EARLIER.map((build) => ({
        ...build,
        size: 142_000_000,
        drops: [],
        held: false,
        blocked: false,
      })),
      ...updates.state.targets,
    ],
  },
  notes: {
    [RUNNING.version]: { ...ready.notes["0.6.2"], version: RUNNING.version, reviewed: false },
  },
} satisfies UpdateScreenFixture;
