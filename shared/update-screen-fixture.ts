import type { RunningSession } from "./types";
import type { NotesFile, UpdatesState } from "./update-contracts";

// The screen fixtures of the update page, and of the ready notice on each other page. On a
// server with ROUBO_E2E=1, the address /updates?update-state=<screen> shows a screen with no
// updater behind it, for a browser test or a developer. A screen of the notice is at
// /?update-state=<screen>. Each screen has one file, client/src/updates-fixtures/<screen>.ts,
// with a fixture as its default export. On each other server the parameter does nothing.

/** The query parameter that names the screen. */
export const UPDATE_STATE_PARAM = "update-state";

export interface UpdateScreenFixture {
  /** What the app shows in place of the state of an updater. */
  state: UpdatesState;
  /**
   * The notes that the updater would give, by version, `loading` while it gets them, or `none`
   * when the feed does not have them. Roubo cannot get the notes of a release that is not here.
   */
  notes?: Record<string, NotesFile | "loading" | "none">;
  /** The release that the page opens with. Without it, the newest one. */
  selected?: string;
  /** The version whose ready notice the user closed. Without it, the notice shows. */
  noticeClosedFor?: string;
  /** The dialog that is open when the page opens. `return` is the one of the selected release. */
  dialog?: "apply" | "edge" | "return";
  /**
   * The work that a restart ends. Null when Roubo cannot read it. Without the field, the page
   * asks the server.
   */
  sessions?: RunningSession[] | null;
}
