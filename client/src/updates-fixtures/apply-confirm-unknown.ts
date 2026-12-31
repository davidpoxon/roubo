import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import ready from "./updates-ready";

// The screen `apply-confirm-unknown`: the confirm of an apply when Roubo cannot read what runs.

export default { ...ready, dialog: "apply", sessions: null } satisfies UpdateScreenFixture;
