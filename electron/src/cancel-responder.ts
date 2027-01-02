import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";

/** How long a cancel waits for the native updater. */
export const CANCEL_LIMIT_MS = 10_000;

/** The part of `autoUpdater` of Electron that a cancel uses. */
export interface CancelUpdater {
  /** Point at the file of one build. The check that follows deletes a build that is ready. */
  setFeedURL(options: { url: string; serverType: "default" }): void;
  /** Download the build. */
  checkForUpdates(): void;
  on(event: "update-not-available", listener: () => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  removeListener(event: "update-not-available", listener: () => void): unknown;
  removeListener(event: "error", listener: (error: Error) => void): unknown;
}

export interface CancelOptions {
  /** Runs before the check, whose end gives one event of the native updater. */
  onCheck?: () => void;
  /** True while an `error` can be the one of an older check, because no event names its check. */
  isErrorOfAnother?: () => boolean;
}

/**
 * Deletes the build that the native updater has ready. macOS installs such a build at the end
 * of Roubo, and no call of Electron takes it back. A check through a new address deletes it,
 * and the answer 204 tells that check that there is no other build. The feed is a static host,
 * which cannot give that answer, so a local address gives it one time and closes.
 */
export class CancelResponder {
  readonly #nativeUpdater: CancelUpdater;
  readonly #options: CancelOptions;

  constructor(nativeUpdater: CancelUpdater, options: CancelOptions = {}) {
    this.#nativeUpdater = nativeUpdater;
    this.#options = options;
  }

  /** True when the native updater confirmed that no build is ready. */
  async cancel(): Promise<boolean> {
    let hasAnswered = false;
    const server = http.createServer((request, response) => {
      const isCheck = !hasAnswered && request.method === "GET" && request.url === "/";
      response.writeHead(isCheck ? 204 : 404, { connection: "close" }).end();
      if (!isCheck) return;
      hasAnswered = true;
      server.close();
    });
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const { port } = server.address() as AddressInfo;
      return await this.#check(`http://127.0.0.1:${port}/`);
    } catch {
      return false;
    } finally {
      server.close();
    }
  }

  #check(url: string): Promise<boolean> {
    const updater = this.#nativeUpdater;
    return new Promise((resolve) => {
      let hasEnded = false;
      const end = (isGone: boolean): void => {
        hasEnded = true;
        clearTimeout(limit);
        updater.removeListener("update-not-available", confirm);
        updater.removeListener("error", refuseOwn);
        resolve(isGone);
      };
      const confirm = (): void => end(true);
      let isPointing = true;
      const refuse = (): void => end(false);
      const refuseOwn = (): void => {
        if (isPointing || !this.#options.isErrorOfAnother?.()) refuse();
      };
      const limit = setTimeout(refuse, CANCEL_LIMIT_MS);
      updater.on("update-not-available", confirm);
      updater.on("error", refuseOwn);
      this.#options.onCheck?.();
      updater.setFeedURL({ url, serverType: "default" });
      isPointing = false;
      // The native updater refuses an address with an `error` event during the call. It then
      // still points at the build that the cancel is to delete.
      if (!hasEnded) updater.checkForUpdates();
    });
  }
}
