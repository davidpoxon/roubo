import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import selected from "./release-selected";
import failed from "./return-failed";
import edge from "./updates-edge";

// The screen `stable-on-draft`: a draft build runs on the stable release channel, whose newest
// release is 0.6.1.

export default {
  state: {
    ...selected.state,
    running: edge.state.running,
    targets: [
      {
        ...selected.state.running,
        size: 142_000_000,
        drops: [],
        held: false,
        blocked: false,
      },
      ...selected.state.targets,
    ],
  },
  notes: { ...selected.notes, ...failed.notes },
} satisfies UpdateScreenFixture;
