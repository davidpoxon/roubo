import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import ready from "./updates-ready";

// The screen `apply-confirm-idle`: the confirm of an apply while nothing runs.

export default { ...ready, dialog: "apply", sessions: [] } satisfies UpdateScreenFixture;
