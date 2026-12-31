import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import checking from "./updates-checking";

// The screen `updates-failed`: the host of the feed did not answer the last check.

export default {
  state: {
    ...checking.state,
    phase: "failed",
    error: { reason: "timeout", message: "The update feed did not answer within 10 seconds." },
  },
} satisfies UpdateScreenFixture;
