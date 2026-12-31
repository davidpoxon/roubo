import type { RunningSession } from "./types";
import type { NotesFile, UpdatesState } from "./update-contracts";

// The screen fixtures of the update page. On a server with ROUBO_E2E=1, the address
// /updates?update-state=<screen> shows a screen with no updater behind it, for a browser
// test or a developer. Each screen has one file, client/src/updates-fixtures/<screen>.ts,
// with a fixture as its default export. On each other server the parameter does nothing.

/** The query parameter that names the screen. */
export const UPDATE_STATE_PARAM = "update-state";

export interface UpdateScreenFixture {
  /** What the page shows in place of the state of an updater. */
  state: UpdatesState;
  /** The notes that the updater would give, by version. A release that is not here has none. */
  notes?: Record<string, NotesFile>;
  /** The release that the page opens with. Without it, the newest one. */
  selected?: string;
  /** The dialog that is open when the page opens. */
  dialog?: "apply" | "edge";
  /**
   * The work that a restart ends. Null when Roubo cannot read it. Without the field, the page
   * asks the server.
   */
  sessions?: RunningSession[] | null;
}
