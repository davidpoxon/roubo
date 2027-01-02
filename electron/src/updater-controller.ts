import { CancelResponder, type CancelUpdater } from "./cancel-responder.js";
import type { UpdateEventLog } from "./update-event-log.js";
import { UpdateNotes } from "./update-notes.js";
import { isDateTime, isRecord, type UpdateStore } from "./update-store.js";

export const FEED_URL = "https://updates.roubo.dev/v1";
export const CHECK_INTERVAL_MS = 60 * 60_000;
/** How long a request to the feed host waits for the whole answer. */
export const CHECK_LIMIT_MS = 10_000;

type Failure = NonNullable<RouboUpdatesState["error"]>;

/**
 * What a return of the state to this format loses, and if the format is older than the one of
 * the running build. A format that is not older loses nothing. The steps of the state are in
 * `shared/`, which the build of the desktop app cannot import.
 */
export type ReturnLosses = (
  stateFormat: number,
) => Pick<RouboUpdatesState["targets"][number], "blocked" | "drops"> & { isOlder: boolean };

/** A build that the user chose. The one of the recovery window counts only until Roubo starts. */
type Choice = RouboUpdatesKnownBuild & { inRecovery?: true };

type DiscardReason = "user" | "channel" | "feed";

/** A build of a feed, with the format of the state that it writes. */
interface ListedBuild extends RouboUpdatesFeedBuild {
  stateFormat: number;
}

interface Feed {
  /** The newest build of the channel. Null when the channel has none. */
  head: ListedBuild | null;
  builds: ListedBuild[];
}

/**
 * The part of `autoUpdater` of Electron that the controller uses. Only `QuitPipeline` of
 * `shutdown.ts` installs a build.
 */
export type NativeUpdater = CancelUpdater & {
  on(
    event: "update-downloaded",
    listener: (event: unknown, releaseNotes: string, releaseName: string) => void,
  ): unknown;
};

export interface UpdaterOptions {
  install: { isPackaged: boolean; platform: NodeJS.Platform; arch: string };
  /** The build that runs. With no build date, no build is known to be later. */
  running: RouboUpdatesKnownBuild;
  store: UpdateStore;
  log: UpdateEventLog;
  fetchFeed: (url: string, init: RequestInit) => Promise<Response>;
  nativeUpdater: NativeUpdater;
  /** Null where nothing can read the steps, as in a development run. */
  loadReturnLosses: () => Promise<ReturnLosses | null>;
  /** Quit Roubo. The quit installs the ready build. */
  quit: () => void;
  /** Gets each new state. */
  onState: (state: RouboUpdatesState) => void;
}

const isWhole = (value: unknown, least: number): boolean =>
  Number.isSafeInteger(value) && (value as number) >= least;
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

function readBuild(value: unknown): ListedBuild | null {
  if (!isRecord(value)) return null;
  const { version, kind, buildDate, url, size, sha256, stateFormat } = value;
  const valid =
    isText(version) &&
    (kind === "draft" || kind === "stable") &&
    isDateTime(buildDate) &&
    typeof url === "string" &&
    URL.canParse(url) &&
    isWhole(size, 1) &&
    typeof sha256 === "string" &&
    /^[0-9a-f]{64}$/.test(sha256) &&
    isWhole(stateFormat, 0);
  return valid
    ? { version, kind, buildDate, size: size as number, stateFormat: stateFormat as number }
    : null;
}

/** The build as the update record has it. */
const withoutFormat = ({
  version,
  kind,
  buildDate,
  size,
}: RouboUpdatesFeedBuild): RouboUpdatesFeedBuild => ({ version, kind, buildDate, size });

/**
 * A build of the update record. Nothing for a value of another form, because a build before
 * or after this one can have written it.
 */
function knownBuild(value: unknown): RouboUpdatesKnownBuild | undefined {
  if (!isRecord(value) || !isText(value.version)) return undefined;
  const { version, kind, buildDate } = value;
  return {
    version,
    ...((kind === "draft" || kind === "stable") && { kind }),
    ...(isDateTime(buildDate) && { buildDate }),
  };
}

/** False when one of the two has no build date, because no build is known to be later. */
const isBuiltAfter = ({ buildDate }: RouboUpdatesKnownBuild, other: RouboUpdatesKnownBuild) =>
  buildDate !== undefined &&
  other.buildDate !== undefined &&
  Date.parse(buildDate) > Date.parse(other.buildDate);

/** With no steps to read, no change to another build is known to be safe. */
const UNKNOWN_LOSSES: ReturnLosses = () => ({ isOlder: false, blocked: true, drops: [] });

const newestOf = (builds: ListedBuild[]): ListedBuild | undefined =>
  [...builds].sort((a, b) => Date.parse(b.buildDate) - Date.parse(a.buildDate)).at(0);

/** The newest of the builds that read state of this format. A build also reads older formats. */
const newestReader = (builds: ListedBuild[], format: number): ListedBuild | undefined =>
  newestOf(builds.filter(({ stateFormat }) => stateFormat >= format));

/**
 * Read the feed of `channel`. Null for a text that does not match `ChannelFeedSchema` of
 * `shared/update-contracts.ts`, which the build of the desktop app cannot import. Null also
 * for the feed of another channel, and for a feed whose head is not in its builds. A field
 * that this build does not know is no fault.
 */
export function readFeed(text: string, channel: RouboUpdatesState["channel"]): Feed | null {
  let feed: unknown;
  try {
    feed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(feed) || feed.feedFormat !== 1 || !Array.isArray(feed.builds)) return null;
  if (feed.channel !== channel) return null;
  const builds: ListedBuild[] = [];
  for (const entry of feed.builds) {
    const build = readBuild(entry);
    if (!build) return null;
    builds.push(build);
  }
  if (feed.head === null) return { head: null, builds };
  const head = builds.find(({ version }) => version === feed.head);
  return head ? { head, builds } : null;
}

/** Why this install cannot update itself, or nothing when it can. */
function missingSupport({
  isPackaged,
  platform,
  arch,
}: UpdaterOptions["install"]): RouboUpdatesState["reason"] {
  if (!isPackaged) return "development";
  if (platform !== "darwin") return "platform";
  if (arch !== "arm64") return "architecture";
  return undefined;
}

/**
 * Reads the feed of the release channel at each start, each hour and on demand, and offers
 * the head of the feed when it was built after the running build. The version does not
 * decide: a stable release can be later than a draft build with a higher version. A change to
 * a head that writes an older format of the state is a return, so the updater then offers the
 * newest update below that head. After a return, it holds back each later build up to the one
 * that the user left.
 *
 * It downloads the wanted build: the offered one, or the one that the user chose. That
 * build is ready when the native updater has downloaded it.
 */
export class UpdaterController {
  readonly #options: UpdaterOptions;
  readonly #reason: RouboUpdatesState["reason"];
  readonly #notes: UpdateNotes;
  #checking = false;
  /** Why the last check or the last download failed. */
  #error: Failure | undefined;
  #offered: ListedBuild | undefined;
  #targets: RouboUpdatesState["targets"] = [];
  /** From the last check that could read the steps of the state. */
  #returnLosses: ReturnLosses = UNKNOWN_LOSSES;
  /** Each build of the last good feed of the release channel. */
  #listed: ListedBuild[] = [];
  /** The release channel of that feed. */
  #listedChannel: RouboUpdatesState["channel"] | undefined;
  /** Each build whose download this run started. An older one can still end. */
  readonly #downloads = new Map<string, ListedBuild>();
  /** The build that `findBuild` gave. It can be no target, because it is of the edge feed. */
  #found: ListedBuild | undefined;
  /** The build of the feed that the updater downloads, or has ready. */
  #wanted: ListedBuild | undefined;
  /** The target that the user chose. `updates.json` has it too, for the next start. */
  #chosen: Choice | undefined;
  /** The version that the native updater points at. Each new call deletes a ready build. */
  #pointedAt: string | undefined;
  /** What the native updater did with the build that it points at. */
  #download: "none" | "running" | "done" | "failed" = "none";
  /** Why Roubo gave up the last download that could still run. */
  #gaveUpFor: DiscardReason = "channel";
  /** A replaced build whose download ended while the next one runs. macOS has it ready. */
  #replaced: string | undefined;
  #inFlight: Promise<void> | null = null;
  /** The cancel of a ready build that runs. No download starts before its end. */
  #discarding: Promise<void> | null = null;
  /** A build that no one wants, whose cancel failed. The next check or quit tries it again. */
  #leftover: { version: string; reason: DiscardReason } | undefined;
  /** The last cancel, until it succeeds. */
  #cancel: RouboUpdatesState["cancel"];
  /**
   * The checks of the native updater that have given no event. Each one gives one event, for a
   * build that is downloaded, no update or an error. Another address does not stop an old one.
   */
  #due = 0;
  /** An error came that can be the one of the wanted build or of a replaced one. */
  #hasOpenError = false;
  /** An address that the native updater refuses gives an `error` event during the call. */
  #isPointing = false;
  /** The number of the newest check. An older one that still runs changes nothing. */
  #newest = 0;
  /** A build whose download ended during a cancel, which can have missed it. */
  #lateBuild: string | undefined;
  #hasStopped = false;
  #isApplying = false;

  constructor(options: UpdaterOptions) {
    this.#options = options;
    this.#reason = missingSupport(options.install);
    this.#notes = new UpdateNotes({
      folder: options.store.folder,
      fetchText: async (version) => {
        const answer = await this.#fetchFile(`notes/${encodeURIComponent(version)}.json`);
        if ("reason" in answer) return null;
        if (answer.status === 404) return "";
        return answer.ok ? answer.text : null;
      },
    });
  }

  /** Check now, and then each hour until Roubo quits. */
  start(): void {
    if (this.#reason) return;
    const { store, nativeUpdater, running } = this.#options;
    nativeUpdater.on("update-downloaded", (_event, _notes, name) => this.#downloaded(name));
    nativeUpdater.on("update-not-available", () => this.#endedWithNoBuild());
    nativeUpdater.on("error", () => this.#endedWithNoBuild());
    const { runningBuild: last, returnedFrom, notesShownFor, chosen, droppedChoice } = store.get();
    const left = knownBuild(returnedFrom);
    const lastBuild = knownBuild(last);
    const lastVersion = isRecord(last) && isText(last.version) ? last.version : running.version;
    const isNewVersion = lastVersion !== running.version;
    // A build that is later than the left one ends the hold, which has nothing more to hold
    // back. A left build with no build date would hold back each later build for good, so an
    // update to a later build ends that.
    const isHoldOver =
      left &&
      (left.version === running.version ||
        isBuiltAfter(running, left) ||
        (!left.buildDate && lastBuild && isBuiltAfter(running, lastBuild)));
    const kept = knownBuild(chosen);
    this.#chosen = kept?.version === running.version ? undefined : kept;
    store.update({
      chosen: this.#chosen,
      droppedChoice: isNewVersion ? undefined : droppedChoice,
      runningBuild: running,
      ...(isNewVersion && { previousBuild: last, failedReturn: undefined }),
      ...(isHoldOver && { returnedFrom: undefined }),
      // A new install has no update to tell of. An update tells of it until the user answers.
      ...(!isText(notesShownFor) && { notesShownFor: lastVersion }),
      // The native updater forgets a build that it downloaded in the last run.
      wanted: undefined,
      ready: undefined,
    });
    // The user chose it for another build, or for a start that failed.
    if (isNewVersion || (isRecord(chosen) && chosen.inRecovery === true)) this.#endChoice();
    void this.check();
    setInterval(() => void this.check(), CHECK_INTERVAL_MS);
  }

  /**
   * Keep the ready build as it is, because Roubo ends. A check that ends while the server
   * stops could otherwise replace the build that the quit is to install.
   */
  stop(): void {
    this.#hasStopped = true;
  }

  getState(): RouboUpdatesState {
    const { channel, lastCheck, ...record } = this.#options.store.get();
    const failedReturn = knownBuild(record.failedReturn);
    const returnedFrom = knownBuild(record.returnedFrom);
    const droppedChoice = knownBuild(record.droppedChoice);
    const ready = this.#ready();
    const chosen = knownBuild(this.#chosen);
    // The next quit can still install it, until its cancel ends.
    const isDropped = droppedChoice && droppedChoice.version !== this.#wanted?.version;
    // A check that runs or fails after the download did must not hide that nothing downloads.
    const error = this.#failedDownload() ?? this.#error;
    return {
      support: this.#reason ? "none" : "full",
      ...(this.#reason && { reason: this.#reason }),
      running: this.#options.running,
      channel,
      phase: this.#phase(),
      ...(lastCheck !== null && { checkedAt: lastCheck }),
      ...(error && { error }),
      ...(this.#offered && { offered: this.#shown(this.#offered) }),
      ...(this.#wanted && { wanted: this.#shown(this.#wanted) }),
      ...(ready && { ready: this.#shown(ready) }),
      ...(returnedFrom && { returnedFrom }),
      ...(failedReturn && { failedReturn }),
      // With no choice, Roubo installs the offered build too, so that one has no cancel.
      ...(chosen && chosen.version !== this.#offered?.version && { chosen }),
      ...(isDropped && { droppedChoice }),
      ...(this.#cancel && { cancel: this.#cancel }),
      ...(isText(record.notesShownFor) && { notesShownFor: record.notesShownFor }),
      targets: this.#targets,
    };
  }

  /**
   * Keep this release channel, and check its feed at once. Nothing for the present one, and
   * for a text that is no release channel, because a page sent it.
   *
   * A switch to stable takes a draft build back, so the next quit does not install it.
   */
  setChannel(channel: RouboUpdatesState["channel"]): Promise<void> {
    const { store } = this.#options;
    const isKnown = channel === "stable" || channel === "edge";
    if (!isKnown || channel === store.get().channel) return Promise.resolve();
    store.update({ channel });
    this.#offered = undefined;
    // The edge feed has each stable release too, and only it has the draft builds.
    if (channel === "stable") this.#targets = this.#targets.filter(({ kind }) => kind === "stable");
    const cancel = channel === "stable" ? this.#dropDraft() : undefined;
    return Promise.all([cancel, this.#startCheck()]).then(() => undefined);
  }

  /** Forget the wanted build when it is a draft build, and delete it when it is ready. */
  #dropDraft(): Promise<void> | undefined {
    if (this.#wanted?.kind !== "draft") return undefined;
    this.#endChoice();
    return this.#drop(this.#wanted, "channel");
  }

  /** Forget the wanted build, and delete it when it is ready. Go on with the offered one. */
  #drop({ version }: ListedBuild, reason: "user" | "channel"): Promise<void> | undefined {
    this.#choose(undefined);
    // Nothing tries a download again that no one wants.
    if (this.#error?.reason === "download-failed") this.#error = undefined;
    if (this.#ready()) return this.#discard(version, reason);
    this.#giveUpDownload(reason);
    this.#want(this.#offered);
    return undefined;
  }

  /** Nothing stops a download that runs. `#downloaded` deletes the build at its end. */
  #giveUpDownload(reason: DiscardReason): void {
    this.#pointedAt = undefined;
    this.#download = "none";
    this.#gaveUpFor = reason;
  }

  #choose(chosen: Choice | undefined): void {
    this.#chosen = chosen;
    this.#options.store.update({ chosen });
  }

  /** Forget the choice of the user with no word of the user, so the page says so. */
  #endChoice(): void {
    if (!this.#chosen) return;
    this.#options.store.update({ droppedChoice: knownBuild(this.#chosen) });
    this.#choose(undefined);
  }

  /**
   * Forget the build that the user chose in the recovery window, because its problem is over.
   * The next quit must not install it: it can be one that cannot read the state. A build that
   * the updater also offers by itself stays.
   */
  async dropChosen(version: string): Promise<void> {
    if (this.#found?.version === version) this.#found = undefined;
    const isOffered = version === this.#offered?.version;
    if (this.#chosen?.version === version) {
      if (isOffered) this.#choose(undefined);
      else this.#endChoice();
    }
    const wanted = this.#wanted;
    if (wanted?.version !== version || isOffered) return;
    await this.#drop(wanted, "user");
    this.#push();
  }

  /**
   * Find the build of this version, or else the newest one that reads state of `format`.
   * The feed of the release channel comes first, and then the edge feed, which has each
   * build. This keeps the release channel. `chooseTarget` then takes the build. Null when no
   * feed has one. `blocked` and `drops` are as in a target.
   */
  async findBuild(
    version: string,
    format?: number,
  ): Promise<(RouboUpdatesFeedBuild & { blocked: boolean; drops: string[] }) | Failure | null> {
    const { store, running } = this.#options;
    await this.check();
    if (this.#error && this.#error.reason !== "download-failed") return this.#error;
    const own = this.#listed.filter((build) => build.version !== running.version);
    let build = own.find((each) => each.version === version);
    let failure: Failure | null = null;
    if (!build) {
      const edge = store.get().channel === "edge" ? { builds: [] } : await this.#fetchFeed("edge");
      if ("reason" in edge) failure = edge;
      const others = "reason" in edge ? [] : edge.builds;
      build = others.find((each) => each.version === version);
      if (format !== undefined) build ??= newestReader(own, format) ?? newestReader(others, format);
    }
    if (!build) return failure;
    this.#found = build;
    const { blocked, drops } = this.#returnLosses(build.stateFormat);
    return { ...this.#shown(build), blocked, drops };
  }

  /**
   * Download the build of this version, which can be older than the running one. Nothing
   * for a target that no return can reach, and for a version that is no target, because a
   * page sent it. A build that `findBuild` gave is always possible.
   */
  chooseTarget(version: string): void {
    const target = this.#choosable(version);
    if (!target) return;
    const isFound = this.#found?.version === version;
    this.#choose({ ...knownBuild(target), version, ...(isFound && { inRecovery: true }) });
    this.#error = undefined;
    if (!this.#discarding) this.#cancel = undefined;
    this.#options.store.update({ failedReturn: undefined, droppedChoice: undefined });
    this.#want(target);
    this.#push();
  }

  /** Quit, and install the ready build. Nothing when no build is ready. */
  applyNow(): void {
    if (!this.#ready() || this.#discarding) return;
    this.#isApplying = true;
    this.#options.quit();
  }

  /** True when the user selected Apply now, so Roubo starts again also without the install. */
  isApplying(): boolean {
    return this.#isApplying;
  }

  /** A window stopped the quit of Apply now, so the next quit is another one. */
  stopApplying(): void {
    this.#isApplying = false;
  }

  /**
   * Forget the build that the user chose, or the return that is ready, because the user does
   * not want it any more. Nothing for an update that Roubo installs by itself.
   */
  async cancelReady(): Promise<void> {
    const wanted = this.#wanted;
    const chosen = this.#chosen;
    if (!wanted) this.#choose(undefined);
    else if (!this.#isUpdate(wanted) || chosen?.version === wanted.version) {
      await this.#drop(wanted, "user");
      // The cancel failed. The choice stays, so that the user can cancel it again.
      if (chosen && this.#ready() === wanted && this.#isUpdate(wanted)) this.#choose(chosen);
    }
    this.#push();
  }

  /**
   * The ready build with the format of its state, when it is a return. It is one for each
   * build that is no update.
   */
  readyReturn(): ListedBuild | undefined {
    const ready = this.#ready();
    return ready && !this.#isUpdate(ready) ? ready : undefined;
  }

  /** Keep what the install of the ready build changes. Call it right before the install. */
  recordInstall(): void {
    const { store, log, running } = this.#options;
    const ready = this.#ready();
    if (!ready) return;
    const { version } = ready;
    if (!this.readyReturn()) {
      log.write("apply", { version });
      return;
    }
    // After more than one return, the newest build that the user left decides what is held back.
    // One with no build date holds back each later build, so it counts as the newest.
    const left = knownBuild(store.get().returnedFrom);
    const isLeftNewest = left && running.buildDate && !isBuiltAfter(running, left);
    store.update({
      returnedFrom: isLeftNewest ? left : running,
      // The start of the other build removes it. When this build starts again, the install
      // stopped, and the page says so.
      failedReturn: knownBuild(ready),
    });
    // No start tries this return again by itself.
    this.#choose(undefined);
    log.write("return", { version, from: running.version, result: "install" });
  }

  /**
   * Wait at a quit for the end of a cancel that runs. Until then, `ready` can be a build that
   * goes. With none that runs, a cancel that failed before gets one more try.
   */
  async settleCancel(): Promise<void> {
    await (this.#discarding ?? this.#retryDiscard());
  }

  /** Wait for the end of a cancel that runs, with no further try. */
  async cancelEnd(): Promise<void> {
    await this.#discarding;
  }

  /** Try again to delete a build that must not stay, such as a draft build on stable. */
  #retryDiscard(): Promise<void> | undefined {
    if (!this.#leftover) return undefined;
    // After a switch back to edge, a ready draft build can stay.
    if (this.#canStay()) {
      this.#leftover = undefined;
      this.#cancel = undefined;
      return undefined;
    }
    return this.#discard(this.#leftover.version, this.#leftover.reason);
  }

  /** True when a build is ready that the release channel permits and the feed still has. */
  #canStay(): boolean {
    const ready = this.#ready();
    if (!ready || this.#isWithdrawn(ready)) return false;
    return ready.kind === "stable" || this.#options.store.get().channel === "edge";
  }

  /**
   * True when the last good feed should have this build and does not, because the maintainer
   * deleted its release. The feed does not say if the release was bad or only old, so each one
   * counts as bad. The stable feed has no draft build, so it says nothing of one.
   */
  #isWithdrawn({ version, kind }: RouboUpdatesKnownBuild): boolean {
    const isCovered = this.#listedChannel === "edge" || kind === "stable";
    return (
      this.#listedChannel !== undefined &&
      isCovered &&
      !this.#listed.some((build) => build.version === version)
    );
  }

  /** The same for a build that the native updater names. */
  #isWithdrawnDownload(version: string): boolean {
    const build = this.#downloads.get(version);
    return build !== undefined && this.#isWithdrawn(build);
  }

  /** Why Roubo deletes a download: `reason`, unless the feed withdrew the build. */
  #reasonFor(version: string, reason: DiscardReason): DiscardReason {
    return this.#isWithdrawnDownload(version) ? "feed" : reason;
  }

  /**
   * Delete each downloaded build that the feed withdrew, also a return that the user chose. One
   * that still downloads goes when its download ends.
   */
  #dropWithdrawn(): void {
    if (this.#found && this.#isWithdrawn(this.#found)) this.#found = undefined;
    const ready = this.#ready();
    if (ready && this.#isWithdrawn(ready)) {
      void this.#discard(ready.version, "feed");
      return;
    }
    // A cancel that runs also deletes a replaced build, and then goes on with the offered one.
    if (this.#discarding) return;
    if (this.#pointedAt !== undefined && this.#isWithdrawnDownload(this.#pointedAt)) {
      this.#giveUpDownload("feed");
    }
    if (this.#replaced !== undefined && this.#isWithdrawnDownload(this.#replaced)) {
      this.#discardReplaced("feed");
    }
  }

  /** Delete the ready return at a quit, and keep for the next start that it did not take place. */
  async cancelReturn(reason: "server-stop" | "down-step"): Promise<void> {
    const target = this.readyReturn();
    if (!target) return;
    this.recordFailedReturn(target);
    await this.#cancelInstall("return", target.version, reason);
  }

  /** Keep for the next start that this return did not take place, and forget its build. */
  recordFailedReturn(target: RouboUpdatesKnownBuild): void {
    this.#choose(undefined);
    this.#wanted = undefined;
    this.#pointedAt = undefined;
    this.#download = "none";
    this.#options.store.update({
      failedReturn: knownBuild(target),
      wanted: undefined,
      ready: undefined,
    });
  }

  /** Delete what the native updater has ready, and log it. True when that build is gone. */
  async #cancelInstall(
    event: "apply" | "return",
    version: string,
    reason: "server-stop" | "down-step" | DiscardReason,
  ): Promise<boolean> {
    const { log, running, nativeUpdater } = this.#options;
    const isGone = await new CancelResponder(nativeUpdater, {
      onCheck: () => this.#due++,
      // The listener of this class counted the error before.
      isErrorOfAnother: () => this.#due > 0,
    }).cancel();
    const result = isGone ? "cancelled" : "cancel-failed";
    log.write(event, { version, from: running.version, result, reason });
    if (!isGone) {
      const install = event === "return" ? "return to" : "install of";
      console.error(`[roubo] the ${install} ${version} is not cancelled, so macOS can install it`);
    }
    return isGone;
  }

  /**
   * Delete a build that the native updater has downloaded, and go on with the offered one. A
   * ready build stays ready until the native updater confirms that it is gone, because until
   * then the next quit installs it. A call during a cancel waits for that cancel, which then
   * runs again for a build whose download ended during it.
   */
  #discard(version: string, reason: DiscardReason): Promise<void> {
    this.#discarding ??= (async () => {
      const build =
        this.#ready() ??
        this.#listed.find((each) => each.version === version) ??
        this.#downloads.get(version);
      const isReturn = build !== undefined && !this.#isUpdate(build);
      this.#cancel = { version, phase: "running" };
      this.#push();
      const isGone = await this.#cancelInstall(isReturn ? "return" : "apply", version, reason);
      this.#discarding = null;
      const late = this.#lateBuild;
      if (late !== undefined) {
        this.#lateBuild = undefined;
        this.#pointedAt = undefined;
        this.#download = "none";
        return this.#discard(late, this.#reasonFor(late, reason === "feed" ? "user" : reason));
      }
      // Not by `reason`: the user can switch to stable while the cancel of a return runs.
      this.#leftover = isGone || this.#canStay() ? undefined : { version, reason };
      // Only the user wants an answer for a build that can stay.
      const isOver = isGone || (reason !== "user" && this.#canStay());
      this.#cancel = isOver ? undefined : { version, phase: "failed" };
      if (isGone) {
        this.#pointedAt = undefined;
        this.#download = "none";
      }
      const ready = this.#ready();
      // The download of another build also deletes a withdrawn one that the cancel did not. At
      // the end of Roubo none starts, so that build stays ready, because macOS installs it.
      const canReplace = ready && this.#isWithdrawn(ready) && this.#offered && !this.#hasStopped;
      const next = isGone || canReplace ? (this.#chosenTarget() ?? this.#offered) : this.#wanted;
      this.#want(next);
      this.#push();
    })();
    return this.#discarding;
  }

  /**
   * The notes of a version, from the feed one time and then from the disk. `none` when the feed
   * does not have them. Null when Roubo cannot get them, and in an install that makes no request.
   */
  getNotes(version: string): Promise<RouboUpdateNotes | "none" | null> {
    return this.#reason ? Promise.resolve(null) : this.#notes.get(version);
  }

  /**
   * Keep that the user knows of the update to this version. Nothing for a version that does
   * not run, because a page sent it.
   */
  markNotesShown(version: string): void {
    const { running, store } = this.#options;
    if (version !== running.version || version === store.get().notesShownFor) return;
    store.update({ notesShownFor: version });
    this.#push();
  }

  /** Check for a later build. A call during a check waits for that check. */
  check(): Promise<void> {
    return this.#inFlight ?? this.#startCheck();
  }

  /** Check now, also while a check of the other release channel runs. */
  #startCheck(): Promise<void> {
    if (this.#reason || this.#hasStopped) return Promise.resolve();
    const check = this.#check().finally(() => {
      if (this.#inFlight === check) this.#inFlight = null;
    });
    this.#inFlight = check;
    return check;
  }

  async #check(): Promise<void> {
    const { store, log, running, loadReturnLosses } = this.#options;
    const { channel } = store.get();
    const number = ++this.#newest;
    // With no build date, a later head is no offer, and only this line says why.
    log.write("check", {
      channel,
      running: running.version,
      built: running.buildDate ?? "unknown",
    });
    this.#error = undefined;
    this.#checking = true;
    // The cancel needs no feed, so it also runs with the host out of reach.
    void this.#retryDiscard();
    this.#push();
    const [answer, returnLosses] = await Promise.all([
      this.#fetchFeed(channel),
      // The start of Roubo loads the same steps, and it reports why they do not load.
      loadReturnLosses().catch(() => null),
    ]);
    if (this.#hasStopped || number !== this.#newest) return;
    if (returnLosses) this.#returnLosses = returnLosses;
    this.#checking = false;
    if ("reason" in answer) {
      log.write("check-result", { channel, result: "failed", reason: answer.reason });
      this.#error = answer;
      this.#push();
      return;
    }
    store.update({ lastCheck: new Date().toISOString() });
    const { head, builds } = answer;
    this.#listed = builds;
    this.#listedChannel = channel;
    this.#targets = builds
      .filter(({ version }) => version !== running.version)
      .map((build) => {
        const { blocked, drops } = this.#returnLosses(build.stateFormat);
        return { ...this.#shown(build), blocked, drops, held: this.#isHeld(build) };
      });
    this.#offered = newestOf(
      builds.filter((build) => this.#isUpdate(build) && !this.#isHeld(build)),
    );
    log.write("check-result", {
      channel,
      result: this.#offered ? "offered" : "current",
      ...(head && { head: head.version }),
    });
    // A download can have failed during the check. The next line starts it again.
    this.#error = undefined;
    this.#dropWithdrawn();
    const ready = this.#ready();
    // The withdrawn build stays ready until the end of its cancel, which then goes on with the
    // offered one. Only the user replaces another return that is ready.
    if (!ready || !this.#isWithdrawn(ready)) {
      this.#want(this.readyReturn() ?? this.#chosenTarget() ?? this.#offered ?? this.#started());
    }
    this.#push();
  }

  /**
   * The build that the user chose, until the feed drops it. One that `findBuild` gave stays
   * also when the feed of the release channel does not have it.
   */
  #chosenTarget(): ListedBuild | undefined {
    if (!this.#chosen) return undefined;
    const { version } = this.#chosen;
    const target = this.#choosable(version);
    if (target) return target;
    this.#endChoice();
    if (this.#pointedAt === version && !this.#ready()) this.#giveUpDownload("feed");
    return undefined;
  }

  #choosable(version: string): ListedBuild | undefined {
    // The recovery window asks for it after a failed step, when the state is still in the
    // older format. A one-way step is then no obstacle.
    if (this.#found?.version === version) return this.#found;
    const isOpen = this.#targets.some((build) => build.version === version && !build.blocked);
    return isOpen ? this.#listed.find((build) => build.version === version) : undefined;
  }

  /**
   * The wanted build, when its download runs or is done. macOS installs it at the next quit,
   * also when Roubo does not offer it any more, and only another download replaces it. So it
   * stays the wanted one, and the user sees what the quit installs.
   */
  #started(): ListedBuild | undefined {
    const isStarted = this.#download === "running" || this.#download === "done";
    return isStarted && this.#pointedAt === this.#wanted?.version ? this.#wanted : undefined;
  }

  /** The build as the pages have it. */
  #shown(build: ListedBuild): RouboUpdatesFeedBuild {
    const { isOlder } = this.#returnLosses(build.stateFormat);
    return { ...withoutFormat(build), ...(isOlder && { isStateOlder: true }) };
  }

  /**
   * True for a later build that reads the state of the running one. A stable release can be
   * later than a draft build and come from an older commit, with an older format of the state.
   */
  #isUpdate(build: ListedBuild): boolean {
    const isLater = isBuiltAfter(build, this.#options.running);
    return isLater && !this.#returnLosses(build.stateFormat).isOlder;
  }

  /** True for an update that is not later than the build that the user left for this one. */
  #isHeld(build: ListedBuild): boolean {
    const left = knownBuild(this.#options.store.get().returnedFrom);
    return left !== undefined && this.#isUpdate(build) && !isBuiltAfter(build, left);
  }

  /** Make `build` the wanted one, and download it unless that runs or is done. */
  #want(build: ListedBuild | undefined): void {
    this.#wanted = build;
    if (build) this.#startDownload(build);
    this.#keep();
  }

  #startDownload(build: ListedBuild): void {
    const { nativeUpdater, log } = this.#options;
    const { version } = build;
    // The native updater still works on the cancel, or Roubo ends.
    if (this.#discarding || this.#hasStopped) return;
    const isPointed = this.#pointedAt === version;
    if (isPointed && !this.#hasFailed()) return;
    this.#download = "running";
    this.#hasOpenError = false;
    this.#due++;
    this.#downloads.set(version, build);
    log.write("download", { version });
    if (!isPointed) {
      this.#pointedAt = version;
      this.#isPointing = true;
      nativeUpdater.setFeedURL({
        url: `${FEED_URL}/builds/${encodeURIComponent(version)}.json`,
        serverType: "default",
      });
      this.#isPointing = false;
      // The native updater refuses an address with an `error` event during the call, such as
      // in an app with no signature. The next check then gives it the address again.
      if (this.#hasFailed()) {
        this.#pointedAt = undefined;
        return;
      }
    }
    // The first check of a new address deletes each other build.
    this.#leftover = undefined;
    this.#cancel = undefined;
    nativeUpdater.checkForUpdates();
  }

  #hasFailed(): boolean {
    return this.#download === "failed";
  }

  #downloaded(releaseName: string): void {
    this.#due = Math.max(0, this.#due - 1);
    // No download of a wanted build starts before the end of the cancel.
    if (this.#discarding) {
      this.#lateBuild = releaseName;
      return;
    }
    // The download of a build that was wanted before can still end. With no other download to
    // replace it, the next quit would install it.
    if (this.#pointedAt === undefined) {
      void this.#discard(releaseName, this.#reasonFor(releaseName, this.#gaveUpFor));
    } else if (releaseName !== this.#pointedAt) {
      this.#replaced = releaseName;
      // A withdrawn build does not wait for the download that replaces it: a quit before the
      // end of that one would install it.
      if (this.#isWithdrawnDownload(releaseName)) this.#discardReplaced("feed");
      else if (this.#download !== "running") this.#discardReplaced("user");
      // The old download ended well, so the open error was the one of the wanted build.
      else if (this.#hasOpenError && this.#due === 0) this.#downloadFailed();
    }
    if (releaseName !== this.#pointedAt || this.#download === "done") return;
    this.#download = "done";
    this.#replaced = undefined;
    this.#hasOpenError = false;
    if (!this.#ready()) return;
    this.#error = undefined;
    this.#keep();
    this.#push();
  }

  /** Delete a replaced build that came last, and then download the wanted one again. */
  #discardReplaced(reason: DiscardReason): void {
    if (this.#replaced === undefined) return;
    const version = this.#replaced;
    this.#replaced = undefined;
    this.#pointedAt = undefined;
    this.#download = "none";
    this.#hasOpenError = false;
    void this.#discard(version, reason);
  }

  /** An event that names no build. It can also be one of an install that failed. */
  #endedWithNoBuild(): void {
    this.#due = Math.max(0, this.#due - 1);
    if (this.#download !== "running") return;
    this.#hasOpenError = true;
    // While a replaced download has no event, this one can be of it. The last event decides.
    if (this.#isPointing || this.#due === 0) this.#downloadFailed();
  }

  #downloadFailed(): void {
    this.#hasOpenError = false;
    this.#download = "failed";
    if (this.#pointedAt) this.#options.log.write("download-failed", { version: this.#pointedAt });
    if (this.#replaced !== undefined) {
      this.#discardReplaced("user");
      return;
    }
    const failure = this.#failedDownload();
    if (!failure) return;
    this.#error = failure;
    this.#push();
  }

  /** The failure of the download of the wanted build, until that download starts again. */
  #failedDownload(): Failure | undefined {
    if (!this.#wanted || !this.#hasFailed()) return undefined;
    // The message of the native updater can hold a path, and so the name of the user.
    const message = `Roubo could not download ${this.#wanted.version}.`;
    return { reason: "download-failed", message };
  }

  #ready(): ListedBuild | undefined {
    const isDone = this.#download === "done" && this.#pointedAt === this.#wanted?.version;
    return isDone ? this.#wanted : undefined;
  }

  #keep(): void {
    const { store, log } = this.#options;
    const ready = this.#ready();
    const kept = store.get().ready as RouboUpdatesFeedBuild | undefined;
    if (ready && ready.version !== kept?.version) log.write("ready", { version: ready.version });
    store.update({
      wanted: this.#wanted && withoutFormat(this.#wanted),
      ready: ready && withoutFormat(ready),
    });
  }

  async #fetchFeed(channel: RouboUpdatesState["channel"]): Promise<Feed | Failure> {
    const answer = await this.#fetchFile(`${channel}.json`);
    if ("reason" in answer) return answer;
    if (!answer.ok) {
      const message = `The update feed answered with the status ${answer.status}.`;
      return { reason: "unreachable", message };
    }
    return (
      readFeed(answer.text, channel) ?? {
        reason: "bad-feed",
        message: "The feed host sent an answer that is not an update feed.",
      }
    );
  }

  /** GET one file of the feed. The request names neither the user nor the machine. */
  async #fetchFile(file: string): Promise<{ ok: boolean; status: number; text: string } | Failure> {
    const abort = new AbortController();
    const limit = setTimeout(() => abort.abort(), CHECK_LIMIT_MS);
    try {
      // A redirect could leave HTTPS, and the feed has none.
      const response = await this.#options.fetchFeed(`${FEED_URL}/${file}`, {
        credentials: "omit",
        redirect: "error",
        signal: abort.signal,
      });
      const { ok, status } = response;
      return { ok, status, text: await response.text() };
    } catch {
      return abort.signal.aborted
        ? { reason: "timeout", message: "The update feed did not answer within 10 seconds." }
        : { reason: "unreachable", message: "The feed host is out of reach." };
    } finally {
      clearTimeout(limit);
    }
  }

  #phase(): RouboUpdatesState["phase"] {
    if (this.#checking) return "checking";
    if (this.#error) return "failed";
    if (this.#ready()) return "ready";
    // A wanted build also waits for the end of a cancel, and then nothing downloads.
    const isRunning = this.#download === "running" && this.#pointedAt === this.#wanted?.version;
    return isRunning ? "downloading" : "current";
  }

  #push(): void {
    this.#options.onState(this.getState());
  }
}
