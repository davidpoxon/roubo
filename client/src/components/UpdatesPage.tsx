import { useCallback, useState } from "react";
import { useLocation } from "react-router";
import { noFixtureText } from "@roubo/shared/delivery-v3/screen-fixture";
import { useReleaseNotes } from "../hooks/useReleaseNotes";
import { useUpdateScreenFixture } from "../hooks/useUpdateScreenFixture";
import {
  isReturning,
  releasesOf,
  useUpdatesState,
  type UpdatesRead,
} from "../hooks/useUpdatesState";
import Callout from "./ui/Callout";
import ChoiceDropped from "./updates/ChoiceDropped";
import ReleaseChannelSwitch from "./updates/ReleaseChannelSwitch";
import ReleaseDetail from "./updates/ReleaseDetail";
import ReleaseList from "./updates/ReleaseList";
import ReturnFailed from "./updates/ReturnFailed";
import StatusHead from "./updates/StatusHead";

/**
 * Shows the state that the updater pushes. The page decides nothing. A link to the page can
 * name the release to open, as `{ release }` in its state.
 */
export default function UpdatesPage({
  newVersion,
}: {
  /** The running version, when an update brought it and this window told of it. */
  newVersion?: string;
}) {
  const updater = useUpdatesState();
  const screen = useUpdateScreenFixture();
  const fixture = screen.status === "found" ? screen.fixture : null;
  let read: UpdatesRead = updater;
  if (fixture) read = { status: "known", state: fixture.state };
  // Not the updater, so the page of this install does not flash before the screen.
  if (screen.status === "pending" || screen.status === "missing") read = { status: "pending" };
  const state = read.status === "known" ? read.state : null;
  // Null until the user selects a release, so the newest one stays selected.
  const [chosen, setChosen] = useState<string | null>(null);
  const { key: visit, state: link } = useLocation();
  const asked = (link as { release?: string } | null)?.release;
  // The last visit whose link named a release. The panes mount again for such a visit only, so
  // that another one, such as from the menu, closes no dialog.
  const [askedOn, setAskedOn] = useState<string | null>(null);
  if (asked !== undefined && visit !== askedOn) {
    setAskedOn(visit);
    setChosen(asked);
  }
  // Show the row of the release that the page opens with, which can be below the first rows.
  const showSelected = useCallback(
    (panes: HTMLElement | null) => {
      const row = panes?.querySelector<HTMLElement>('[aria-current="true"]');
      row?.scrollIntoView?.({ block: "nearest" });
      // The notice with the link leaves the page with the focus.
      if (askedOn !== null) row?.focus({ preventScroll: true });
    },
    [askedOn],
  );
  const releases = state ? releasesOf(state, newVersion) : [];
  const open = chosen ?? fixture?.selected;
  const selected = releases.find(({ version }) => version === open) ?? releases[0];
  const notes = useReleaseNotes(selected?.version, state?.checkedAt, fixture);
  const onChoose = (version: string) =>
    void window.roubo?.updates.chooseTarget(version).catch(() => undefined);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-4 border-b border-border px-6 pt-5 pb-4">
        <div className="flex max-w-[66rem] items-start gap-4">
          <h2 className="flex-1 text-20 font-semibold text-text-primary">Updates</h2>
          {state?.support === "full" && (
            <ReleaseChannelSwitch
              channel={state.channel}
              // The updater pushes the state with the new channel.
              onSwitch={(channel) =>
                void window.roubo?.updates.setChannel(channel).catch(() => undefined)
              }
              fixture={fixture}
            />
          )}
        </div>
        <div className="max-w-[66rem]">
          {(state || read.status === "absent") && (
            <StatusHead
              state={state}
              // A check that fails comes back as a pushed state.
              onCheck={() => void window.roubo?.updates.check().catch(() => undefined)}
              onCancelReturn={() => void window.roubo?.updates.cancelReady().catch(() => undefined)}
              onApply={() => void window.roubo?.updates.applyNow().catch(() => undefined)}
              fixture={fixture}
            >
              {state?.droppedChoice && (
                <ChoiceDropped state={state} version={state.droppedChoice.version} />
              )}
              {state?.failedReturn && (
                <ReturnFailed
                  state={state}
                  version={state.failedReturn.version}
                  onReturn={onChoose}
                />
              )}
            </StatusHead>
          )}
          {screen.status === "missing" && <p>{noFixtureText(screen.screen)}</p>}
          {read.status === "failed" && (
            <Callout role="alert" title="Roubo could not read the state of the updater">
              This page shows the state after the next check for updates.
            </Callout>
          )}
        </div>
      </div>
      {state && selected && (
        <div key={askedOn} ref={showSelected} className="flex min-h-0 max-w-[69rem] flex-1">
          <ReleaseList releases={releases} selected={selected.version} onSelect={setChosen} />
          <ReleaseDetail
            key={selected.version}
            release={selected}
            isNewest={selected === releases[0]}
            // With no updater, no check gets the notes, and the status head says so.
            notes={state.support === "none" && notes.status !== "known" ? null : notes}
            isReturning={isReturning(state)}
            isConfirmOpen={fixture?.dialog === "return" && selected.version === fixture.selected}
            onReturn={() => onChoose(selected.version)}
            onInstall={() => {
              // A newer release that a check finds must not take the place of this one.
              setChosen(selected.version);
              onChoose(selected.version);
            }}
          />
        </div>
      )}
    </div>
  );
}
