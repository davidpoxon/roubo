import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import ready from "./updates-ready";

// The screen `ready-notice`: the notice on another page while 0.6.2 is ready.

export default { state: ready.state } satisfies UpdateScreenFixture;
