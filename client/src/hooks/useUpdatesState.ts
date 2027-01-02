import { useEffect, useState } from "react";
import type {
  UpdatesFeedBuild,
  UpdatesKnownBuild,
  UpdatesState,
} from "@roubo/shared/update-contracts";

// What the update page knows about the updater of the desktop app. The main process
// decides everything and pushes one state object, and the page only shows it.

/**
 *   absent   the page has no bridge to an updater, as in a plain browser
 *   pending  the updater has not answered yet
 *   failed   the updater did not give its state, and has pushed none
 *   known    the newest state
 */
export type UpdatesRead =
  { status: "absent" | "pending" | "failed" } | { status: "known"; state: UpdatesState };

/** Reads the state of the updater one time, and then takes each state that it pushes. */
export function useUpdatesState(): UpdatesRead {
  const bridge = window.roubo?.updates;
  const [read, setRead] = useState<UpdatesRead>({ status: bridge ? "pending" : "absent" });
  useEffect(() => {
    if (!bridge) return;
    // A pushed state is newer than the answer to the read, also when it comes first.
    let isAnswerOld = false;
    const stop = bridge.onState((state) => {
      isAnswerOld = true;
      setRead({ status: "known", state });
    });
    bridge.getState().then(
      (state) => {
        if (!isAnswerOld) setRead({ status: "known", state });
      },
      () => {
        if (!isAnswerOld) setRead({ status: "failed" });
      },
    );
    return () => {
      isAnswerOld = true;
      stop();
    };
  }, [bridge]);
  return read;
}

/** One entry of the release list. */
export interface Release extends UpdatesKnownBuild {
  isRunning: boolean;
  /** The running build, which an update brought and whose notes the user had not seen. */
  isNew: boolean;
  /** An earlier build, or a later one with an older format of the state: a change is a return. */
  isEarlier: boolean;
  /** The size of its download in bytes. Null for the running build, which has none. */
  size: number | null;
  /** What a return to this build loses, as texts that go on after `loses`. */
  losses: string[];
  /** No return to this build is possible. */
  isBlocked: boolean;
  /** Roubo downloaded this build, and a restart installs it. */
  isReady: boolean;
  /** The size in bytes while Roubo downloads this build, and null at each other time. */
  downloadSize: number | null;
  /**
   * Set for a later build that Roubo does not install by itself, because the user returned
   * from the version `returnedFrom`. Null for each other build.
   */
  hold: {
    returnedFrom: string;
    /** The user chose it all the same. Roubo also tries a download that failed again. */
    isChosen: boolean;
    /** False while Roubo downloads it or has it ready. */
    canInstall: boolean;
  } | null;
}

/** True while Roubo holds this release back, so until the user chooses it. */
export const isHeldBack = ({ hold }: Pick<Release, "hold">) => hold !== null && !hold.isChosen;

/**
 * True for an earlier build than the running one. With no date of that one, none is earlier. A
 * later build that writes an older format of the state counts as an earlier one.
 */
const isEarlierThan = (
  running: UpdatesKnownBuild,
  { buildDate, isStateOlder }: Partial<Pick<UpdatesFeedBuild, "buildDate" | "isStateOlder">>,
) =>
  isStateOlder === true ||
  (running.buildDate !== undefined &&
    buildDate !== undefined &&
    Date.parse(buildDate) < Date.parse(running.buildDate));

/** True from the choice of a return until Roubo installs it or the user takes it back. */
export const wantsReturn = ({ wanted, chosen, running }: UpdatesState) => {
  const target = wanted ?? chosen;
  return target !== undefined && isEarlierThan(running, target);
};

/**
 * True while Roubo downloads the target of a return. The phase does not say it alone: a check
 * that runs or fails takes the phase `downloading` away, and the download goes on.
 */
export const isReturning = (state: UpdatesState) =>
  state.wanted !== undefined &&
  wantsReturn(state) &&
  state.ready === undefined &&
  state.error?.reason !== "download-failed";

/** A return that is ready. Roubo installs it at an apply or at the next quit. */
export interface ReadyReturn {
  version: string;
  /** What the return loses. Null when the feed does not have the release any more. */
  losses: string[] | null;
}

/** The ready build when it is a return, or null when it is an update or none is ready. */
export function readyReturnOf(state: UpdatesState): ReadyReturn | null {
  const { ready, running } = state;
  if (!ready || !isEarlierThan(running, ready)) return null;
  const release = releasesOf(state).find(({ version }) => version === ready.version);
  return { version: ready.version, losses: release?.losses ?? null };
}

const LOSSES = new Intl.ListFormat("en-GB", { type: "conjunction" });

/** What goes on after `loses`, such as `the saved layout of each bench window`. */
export const lossesText = (losses: string[]) =>
  losses.length > 0 ? LOSSES.format(losses) : "nothing";

/** A step of the state can give a loss as a sentence of its own, such as `The data of a tool.` */
const asLoss = (drop: string) =>
  drop.replace(/^(The|An?) /, (article) => article.toLowerCase()).replace(/\.$/, "");

/**
 * The running build and each build that the updater knows, one time each, the newest
 * first. The build date gives the order, because two draft builds of one version have no
 * order by version. A build with no known date comes last.
 *
 * On the stable release channel, a draft build that runs is not in the list, because that
 * channel has no draft build.
 *
 * `newVersion` is the version that an update brought (`useWhatsNew`).
 */
export function releasesOf(
  { running, channel, targets, phase, wanted, ready, error, returnedFrom }: UpdatesState,
  newVersion?: string,
): Release[] {
  const byVersion = new Map<string, Release>();
  for (const target of targets) {
    const { version, kind, buildDate, size, drops, blocked, held } = target;
    const isDownloading = phase === "downloading" && version === wanted?.version;
    const isChosen = version === wanted?.version;
    // Not by the phase: a check can run or fail during the download.
    const canInstall = !isChosen || error?.reason === "download-failed";
    byVersion.set(version, {
      version,
      kind,
      buildDate,
      isRunning: false,
      isNew: false,
      isEarlier: isEarlierThan(running, target),
      size,
      losses: drops.map(asLoss),
      isBlocked: blocked,
      isReady: version === ready?.version,
      downloadSize: isDownloading ? wanted.size : null,
      hold:
        held && returnedFrom ? { returnedFrom: returnedFrom.version, isChosen, canInstall } : null,
    });
  }
  if (running.kind !== "draft" || channel !== "stable") {
    byVersion.set(running.version, {
      ...running,
      isRunning: true,
      isNew: running.version === newVersion,
      isEarlier: false,
      size: null,
      losses: [],
      isBlocked: false,
      isReady: false,
      downloadSize: null,
      hold: null,
    });
  }
  const time = ({ buildDate }: Release) => (buildDate ? Date.parse(buildDate) : -Infinity);
  return [...byVersion.values()].sort((a, b) => (time(a) < time(b) ? 1 : -1));
}

const BUILD_DAY = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });

/** The day of a build, such as `21 December 2026`. It is the day in UTC, so the same for each user. */
export function buildDay(buildDate: string): string {
  return BUILD_DAY.format(new Date(buildDate));
}

/** A size in bytes, such as `142 MB`. */
export const megabytes = (size: number) => `${Math.max(1, Math.round(size / 1_000_000))} MB`;

const LOCAL_DAY = new Intl.DateTimeFormat("en-GB", { dateStyle: "long" });
const LOCAL_TIME = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

/** The time of a check on the clock of the user, such as `today at 14:02`. */
export function checkTime(checkedAt: string): string {
  const time = new Date(checkedAt);
  const day = LOCAL_DAY.format(time);
  const isToday = day === LOCAL_DAY.format(new Date());
  return `${isToday ? "today" : `on ${day}`} at ${LOCAL_TIME.format(time)}`;
}
