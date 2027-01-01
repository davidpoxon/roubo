import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import ready from "./return-ready";

// The screen `apply-confirm-return`: the confirm of the apply of a return, while nothing runs.

export default { ...ready, dialog: "apply", sessions: [] } satisfies UpdateScreenFixture;
