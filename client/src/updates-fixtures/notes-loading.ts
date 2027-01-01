import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import selected from "./release-selected";

// The screen `notes-loading`: Roubo gets the notes of 0.6.0, which the user selected.

export default {
  ...selected,
  selected: "0.6.0",
  notes: { ...selected.notes, "0.6.0": "loading" },
} satisfies UpdateScreenFixture;
