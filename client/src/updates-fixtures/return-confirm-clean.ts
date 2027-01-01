import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import { notesFile } from "./release-many-notes";
import selected from "./release-selected";

// The screen `return-confirm-clean`: the confirm of a return to 0.6.0, which loses nothing.

export default {
  ...selected,
  selected: "0.6.0",
  dialog: "return",
  notes: {
    "0.6.0": notesFile("0.6.0", {
      New: [["A project can start its benches from a jig.", 2102, 2110]],
      Fixed: [["A cleared bench frees its ports before the next bench starts.", 2096]],
    }),
  },
} satisfies UpdateScreenFixture;
