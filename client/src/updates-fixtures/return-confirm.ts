import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import selected from "./release-selected";

// The screen `return-confirm`: the confirm of a return to 0.5.2, which loses one thing.

export default { ...selected, dialog: "return" } satisfies UpdateScreenFixture;
