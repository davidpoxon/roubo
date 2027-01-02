import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import failed from "./return-failed";

// The screen `choice-dropped`: the feed lost 0.5.1 while Roubo downloaded it for a return.

export default {
  ...failed,
  state: { ...failed.state, failedReturn: undefined, droppedChoice: { version: "0.5.1" } },
} satisfies UpdateScreenFixture;
