import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import { notesFile } from "./release-many-notes";
import selected from "./release-selected";

// The screen `return-failed`: the install of 0.5.2 stopped, so 0.6.1 started again.

export default {
  state: { ...selected.state, failedReturn: { version: "0.5.2" } },
  notes: {
    "0.6.1": notesFile("0.6.1", {
      New: [["Roubo checks for updates by itself and shows the result on this page.", 2190, 2201]],
      Changed: [["The release channel has its own setting on the update page.", 2188]],
      Fixed: [["A workspace with a long branch name no longer breaks the bench card.", 2175]],
    }),
  },
} satisfies UpdateScreenFixture;
