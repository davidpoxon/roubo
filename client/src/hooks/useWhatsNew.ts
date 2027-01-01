import { useState } from "react";
import { useNoticeState } from "./useUpdateScreenFixture";

export interface WhatsNew {
  /** The running version, which an update brought. */
  version: string;
  /** The user answered the notice, here or in another window. */
  isClosed: boolean;
  /** Close the notice for good. */
  close: () => void;
}

/**
 * The update that brought the running version, or null when the user knew of it before this
 * window opened. It stays after the user answers the notice, so that the release keeps its
 * mark `new` until the window loads again.
 */
export function useWhatsNew(): WhatsNew | null {
  const { state, fixture } = useNoticeState();
  // The version whose update this window told of.
  const [told, setTold] = useState<string | null>(null);
  const [closed, setClosed] = useState<string | null>(null);

  const version = state?.running.version;
  const shownFor = state?.notesShownFor;
  // A return is no update. The updater keeps `returnedFrom` until the build that the user left,
  // or a later one, runs.
  const isNew = shownFor !== undefined && shownFor !== version && !state?.returnedFrom;
  if (version !== undefined && isNew && told !== version) setTold(version);

  if (version === undefined || (!isNew && told !== version)) return null;
  return {
    version,
    isClosed: !isNew || closed === version,
    close: () => {
      setClosed(version);
      if (!fixture) window.roubo?.updates.markNotesShown(version).catch(() => undefined);
    },
  };
}
