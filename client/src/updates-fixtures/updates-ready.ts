import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import downloading from "./updates-downloading";

// The screen `updates-ready`: the download of 0.6.2 is complete.

export default {
  state: { ...downloading.state, phase: "ready", ready: downloading.state.wanted },
} satisfies UpdateScreenFixture;
