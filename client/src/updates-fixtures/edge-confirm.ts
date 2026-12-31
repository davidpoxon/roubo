import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import checking from "./updates-checking";
import updates from "./updates";

// The screen `edge-confirm`: the confirm before the switch to the edge release channel.

export default {
  state: { ...checking.state, phase: "current", checkedAt: updates.state.checkedAt },
  dialog: "edge",
} satisfies UpdateScreenFixture;
