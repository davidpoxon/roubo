import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import selected from "./release-selected";

// The screen `notes-none`: the release 0.5.2 has an empty text.

export default {
  ...selected,
  notes: { "0.5.2": { version: "0.5.2", reviewed: true, body: "" } },
} satisfies UpdateScreenFixture;
