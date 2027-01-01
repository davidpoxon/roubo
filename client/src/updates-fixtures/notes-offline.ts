import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import selected from "./release-selected";
import failed from "./updates-failed";

// The screen `notes-offline`: the feed host is out of reach, and Roubo has not kept the notes
// of 0.6.0. It shows the kept notes of 0.5.2.

const { phase, checkedAt, error } = failed.state;

export default {
  ...selected,
  selected: "0.6.0",
  state: { ...selected.state, phase, checkedAt, error },
} satisfies UpdateScreenFixture;
