import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import checking from "./updates-checking";

// The screen `updates-downloading`: a check found 0.6.2, and Roubo downloads it.

const LATER = {
  version: "0.6.2",
  kind: "stable",
  buildDate: "2026-12-29T09:00:00Z",
  size: 142_000_000,
} as const;

export default {
  state: {
    ...checking.state,
    phase: "downloading",
    offered: LATER,
    wanted: LATER,
    targets: [{ ...LATER, drops: [], held: false, blocked: false }, ...checking.state.targets],
  },
} satisfies UpdateScreenFixture;
