import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import { notesFile } from "./release-many-notes";
import updates from "./updates";

// The screen `release-selected`: the earlier release 0.5.2 is open, and a return to it loses
// one thing. No return to 0.5.0 is possible.

const LAYOUT = "the saved layout of each bench window";
const EARLIER = [
  { version: "0.6.0", buildDate: "2026-12-07T09:00:00Z", drops: [] },
  { version: "0.5.2", buildDate: "2026-09-22T09:00:00Z", drops: [LAYOUT] },
  {
    version: "0.5.1",
    buildDate: "2026-09-19T09:00:00Z",
    drops: [LAYOUT, "the order of the pinned projects"],
  },
  { version: "0.5.0", buildDate: "2026-09-16T09:00:00Z", drops: [] },
];

export default {
  selected: "0.5.2",
  state: {
    ...updates.state,
    targets: EARLIER.map((build) => ({
      ...build,
      kind: "stable",
      size: 142_000_000,
      held: false,
      blocked: build.version === "0.5.0",
    })),
  },
  notes: {
    "0.5.2": notesFile("0.5.2", {
      Fixed: [["The terminal keeps its scrollback when you change the theme.", 2041]],
    }),
  },
} satisfies UpdateScreenFixture;
