import type { UpdateScreenFixture } from "@roubo/shared/update-screen-fixture";
import readyNotice from "./ready-notice";

// The screen `notice-closed`: the user closed the notice of 0.6.2, and the navigation has a mark.

export default { ...readyNotice, noticeClosedFor: "0.6.2" } satisfies UpdateScreenFixture;
