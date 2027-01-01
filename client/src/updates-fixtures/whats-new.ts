import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import { notesFile } from "./release-many-notes";
import selected from "./release-selected";
import updates from "./updates";

// The screen `whats-new`: the first start of 0.6.2 after an update from 0.6.1.

const BEFORE = updates.state.running;

export default {
  state: {
    ...updates.state,
    running: { version: "0.6.2", kind: "stable", buildDate: "2026-12-29T09:00:00Z" },
    notesShownFor: BEFORE.version,
    // 14:20 of today, on the clock of the user.
    checkedAt: new Date(new Date().setHours(14, 20, 0, 0)).toISOString(),
    targets: [
      { ...BEFORE, size: 142_000_000, drops: [], held: false, blocked: false },
      ...selected.state.targets,
    ],
  },
  notes: {
    "0.6.2": notesFile("0.6.2", {
      "Needs action": [
        ["A project with a ports.base below 1024 must set a higher value in roubo.yaml.", 2311],
      ],
      New: [
        ["A bench can show two terminals side by side.", 2301, 2304],
        ["The update page shows what a return loses before you confirm.", 2290, 2294, 2297],
      ],
      Changed: [["Component logs open inside the bench, not in a new window.", 2277]],
      Fixed: [
        [
          "A bench no longer stays in preparing after its database component stops.",
          2231,
          2236,
          2240,
          2243,
          2247,
          2249,
          2252,
          2255,
          2258,
          2262,
          2266,
          2270,
        ],
        ["The port of a stopped component is free again at once.", 2259],
      ],
    }),
  },
} satisfies UpdateScreenFixture;
