import type { UpdateEventLog } from "./update-event-log.js";
import { isDateTime, isRecord, type UpdateStore } from "./update-store.js";

export const FEED_URL = "https://updates.roubo.dev/v1";
export const CHECK_INTERVAL_MS = 60 * 60_000;
/** How long a check waits for the whole answer. */
export const CHECK_LIMIT_MS = 10_000;

type Failure = NonNullable<RouboUpdatesState["error"]>;

interface Feed {
  /** The newest build of the channel. Null when the channel has none. */
  head: RouboUpdatesFeedBuild | null;
  builds: RouboUpdatesFeedBuild[];
}

/** The part of `autoUpdater` of Electron that the controller uses. */
export interface NativeUpdater {
  setFeedURL(options: { url: string; serverType: "default" }): void;
}

export interface UpdaterOptions {
  install: { isPackaged: boolean; platform: NodeJS.Platform; arch: string };
  /** The build that runs. With no build date, no build is known to be later. */
  running: RouboUpdatesKnownBuild;
  store: UpdateStore;
  log: UpdateEventLog;
  fetchFeed: typeof fetch;
  nativeUpdater: NativeUpdater;
  /** Gets each new state. */
  onState: (state: RouboUpdatesState) => void;
}

const isWhole = (value: unknown, least: number): boolean =>
  Number.isSafeInteger(value) && (value as number) >= least;
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

function readBuild(value: unknown): RouboUpdatesFeedBuild | null {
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
  return valid ? { version, kind, buildDate, size: size as number } : null;
}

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
  const builds: RouboUpdatesFeedBuild[] = [];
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
 * decide: a stable release can be later than a draft build with a higher version.
 */
export class UpdaterController {
  readonly #options: UpdaterOptions;
  readonly #reason: RouboUpdatesState["reason"];
  #phase: RouboUpdatesState["phase"] = "current";
  #error: Failure | undefined;
  #offered: RouboUpdatesFeedBuild | undefined;
  #targets: RouboUpdatesState["targets"] = [];
  /** The version that the native updater points at. Each new call deletes a ready build. */
  #pointedAt: string | undefined;
  #inFlight: Promise<void> | null = null;

  constructor(options: UpdaterOptions) {
    this.#options = options;
    this.#reason = missingSupport(options.install);
  }

  /** Check now, and then each hour until Roubo quits. */
  start(): void {
    if (this.#reason) return;
    void this.check();
    setInterval(() => void this.check(), CHECK_INTERVAL_MS);
  }

  getState(): RouboUpdatesState {
    const { channel, lastCheck } = this.#options.store.get();
    return {
      support: this.#reason ? "none" : "full",
      ...(this.#reason && { reason: this.#reason }),
      running: this.#options.running,
      channel,
      phase: this.#phase,
      ...(lastCheck !== null && { checkedAt: lastCheck }),
      ...(this.#error && { error: this.#error }),
      ...(this.#offered && { offered: this.#offered }),
      ...(this.#phase === "downloading" && { wanted: this.#offered }),
      targets: this.#targets,
    };
  }

  /** Check for a later build. A call during a check waits for that check. */
  check(): Promise<void> {
    if (this.#reason) return Promise.resolve();
    this.#inFlight ??= this.#check().finally(() => (this.#inFlight = null));
    return this.#inFlight;
  }

  async #check(): Promise<void> {
    const { store, log, running } = this.#options;
    const { channel } = store.get();
    // With no build date, a later head is no offer, and only this line says why.
    log.write("check", {
      channel,
      running: running.version,
      built: running.buildDate ?? "unknown",
    });
    this.#error = undefined;
    this.#setPhase("checking");
    const answer = await this.#fetchFeed(channel);
    store.update({ lastCheck: new Date().toISOString() });
    if ("reason" in answer) {
      log.write("check-result", { channel, result: "failed", reason: answer.reason });
      this.#error = answer;
      this.#setPhase("failed");
      return;
    }
    const { head, builds } = answer;
    this.#targets = builds
      .filter(({ version }) => version !== running.version)
      .map((build) => ({ ...build, drops: [], held: false, blocked: false }));
    this.#offered = head && this.#isLater(head) ? head : undefined;
    log.write("check-result", {
      channel,
      result: this.#offered ? "offered" : "current",
      ...(head && { head: head.version }),
    });
    if (this.#offered) this.#pointAt(this.#offered.version);
    this.#setPhase(this.#offered ? "downloading" : "current");
  }

  #isLater({ buildDate }: RouboUpdatesFeedBuild): boolean {
    const { running } = this.#options;
    return running.buildDate !== undefined && Date.parse(buildDate) > Date.parse(running.buildDate);
  }

  #pointAt(version: string): void {
    if (this.#pointedAt === version) return;
    this.#pointedAt = version;
    this.#options.nativeUpdater.setFeedURL({
      url: `${FEED_URL}/builds/${encodeURIComponent(version)}.json`,
      serverType: "default",
    });
  }

  async #fetchFeed(channel: RouboUpdatesState["channel"]): Promise<Feed | Failure> {
    const abort = new AbortController();
    const limit = setTimeout(() => abort.abort(), CHECK_LIMIT_MS);
    try {
      // A redirect could leave HTTPS, and the feed has none.
      const response = await this.#options.fetchFeed(`${FEED_URL}/${channel}.json`, {
        credentials: "omit",
        redirect: "error",
        signal: abort.signal,
      });
      if (!response.ok) {
        const message = `The update feed answered with the status ${response.status}.`;
        return { reason: "unreachable", message };
      }
      const feed = readFeed(await response.text(), channel);
      return feed ?? { reason: "bad-feed", message: "Roubo cannot read the update feed." };
    } catch {
      return abort.signal.aborted
        ? { reason: "timeout", message: "The update feed did not answer within 10 seconds." }
        : { reason: "unreachable", message: "Roubo cannot reach the update feed." };
    } finally {
      clearTimeout(limit);
    }
  }

  #setPhase(phase: RouboUpdatesState["phase"]): void {
    this.#phase = phase;
    this.#options.onState(this.getState());
  }
}
