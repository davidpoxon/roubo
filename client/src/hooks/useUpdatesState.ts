import { useEffect, useState } from "react";
import type { UpdatesKnownBuild, UpdatesState } from "@roubo/shared/update-contracts";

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
  /** An earlier build than the running one, so a change to it is a return. */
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
}

/** True for an earlier build than the running one. With no date of that one, none is earlier. */
const isEarlierThan = (running: UpdatesKnownBuild, { buildDate }: { buildDate: string }) =>
  running.buildDate !== undefined && Date.parse(buildDate) < Date.parse(running.buildDate);

/**
 * True while Roubo downloads the target of a return. The phase does not say it alone: a check
 * that runs or fails takes the phase `downloading` away, and the download goes on.
 */
export const isReturning = ({ wanted, ready, error, running }: UpdatesState) =>
  wanted !== undefined &&
  ready === undefined &&
  error?.reason !== "download-failed" &&
  isEarlierThan(running, wanted);

/** A step of the state can give a loss as a sentence of its own, such as `The data of a tool.` */
const asLoss = (drop: string) =>
  drop.replace(/^(The|An?) /, (article) => article.toLowerCase()).replace(/\.$/, "");

/**
 * The running build and each build that the updater knows, one time each, the newest
 * first. The build date gives the order, because two draft builds of one version have no
 * order by version. A build with no known date comes last.
 */
export function releasesOf({ running, targets, phase, wanted, ready }: UpdatesState): Release[] {
  const byVersion = new Map<string, Release>();
  for (const { version, kind, buildDate, size, drops, blocked } of targets) {
    const isDownloading = phase === "downloading" && version === wanted?.version;
    byVersion.set(version, {
      version,
      kind,
      buildDate,
      isRunning: false,
      isEarlier: isEarlierThan(running, { buildDate }),
      size,
      losses: drops.map(asLoss),
      isBlocked: blocked,
      isReady: version === ready?.version,
      downloadSize: isDownloading ? wanted.size : null,
    });
  }
  byVersion.set(running.version, {
    ...running,
    isRunning: true,
    isEarlier: false,
    size: null,
    losses: [],
    isBlocked: false,
    isReady: false,
    downloadSize: null,
  });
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
