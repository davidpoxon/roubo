import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import selected from "./release-selected";

// The screen `return-downloading`: the user confirmed a return to 0.5.2, and Roubo downloads it.

const TARGET = {
  version: "0.5.2",
  kind: "stable",
  buildDate: "2026-09-22T09:00:00Z",
  size: 142_000_000,
} as const;

export default {
  ...selected,
  state: { ...selected.state, phase: "downloading", wanted: TARGET },
} satisfies UpdateScreenFixture;
