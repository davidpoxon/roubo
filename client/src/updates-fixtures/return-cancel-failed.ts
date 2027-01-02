import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import ready from "./return-ready";

// The screen `return-cancel-failed`: the return to 0.5.2 is ready, and its cancel failed.

export default {
  ...ready,
  state: { ...ready.state, cancel: { version: "0.5.2", phase: "failed" } },
} satisfies UpdateScreenFixture;
