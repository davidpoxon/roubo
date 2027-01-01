import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import downloading from "./return-downloading";

// The screen `return-ready`: the download of 0.5.2 is complete, and the return is ready.

export default {
  ...downloading,
  state: { ...downloading.state, phase: "ready", ready: downloading.state.wanted },
} satisfies UpdateScreenFixture;
