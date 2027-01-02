// The local feed of the harness, on 127.0.0.1 only. Its files have the shape of
// `shared/update-contracts.ts`, as those of `scripts/feed/build-feed.mjs`.

import fs from "node:fs";
import http from "node:http";
import { pipeline } from "node:stream/promises";

import { BuildFileSchema, ChannelFeedSchema } from "../../../shared/update-contracts.ts";

/** The channel of the installs of the harness. It offers draft builds. */
export const CHANNEL = "edge";

const channelFeed = (builds) =>
  ChannelFeedSchema.parse({
    feedFormat: 1,
    channel: CHANNEL,
    head: builds[0]?.version ?? null,
    builds,
  });

/**
 * Serve a feed that has these builds, with the first one as its head.
 *
 * `record` of a build is what the feed says about its zip, and `zip` is the file that a
 * download gets. The download of the version `held` stops halfway and does not end, and the
 * address `/held` of the feed answers when that happened. The version `missing` has no file
 * of its own, so its download gets the status 404. A GET of `/withdraw` takes each build away
 * from the feed, as the deletion of its release does, and then sends the rest of a held
 * download. `sentZips` counts the downloads that the feed sent to the end.
 */
export async function serveFeed(builds, { held, missing } = {}) {
  const files = new Map();
  const zips = new Map();
  let sentZips = 0;
  let setHeld;
  const isHeld = new Promise((resolve) => (setHeld = resolve));
  let sendRest = () => undefined;
  const server = http.createServer(async (request, response) => {
    const build = zips.get(request.url);
    if (build) {
      const { size } = fs.statSync(build.zip);
      response.writeHead(200, { "content-length": size });
      if (build.record.version === held) {
        const half = fs.createReadStream(build.zip, { end: Math.floor(size / 2) });
        half.on("end", setHeld);
        half.pipe(response, { end: false });
        sendRest = () => {
          const rest = fs.createReadStream(build.zip, { start: Math.floor(size / 2) + 1 });
          rest.on("end", () => (sentZips += 1));
          rest.pipe(response);
        };
        return;
      }
      try {
        await pipeline(fs.createReadStream(build.zip), response);
        sentZips += 1;
      } catch {
        // The app can end a download. The count then lacks it.
      }
      return;
    }
    if (request.url === "/v1/held") await isHeld;
    if (request.url === "/v1/withdraw") {
      files.clear();
      files.set(`/v1/${CHANNEL}.json`, channelFeed([]));
      sendRest();
    }
    const file = files.get(request.url);
    response.writeHead(file ? 200 : 404, { "content-type": "application/json" });
    response.end(file && JSON.stringify(file));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const origin = `http://127.0.0.1:${server.address().port}`;
  const listed = builds.map((build) => {
    const { version, buildDate, size, sha256, stateFormat } = build.record;
    const zipPath = `/zips/${version}.zip`;
    const url = `${origin}${zipPath}`;
    zips.set(zipPath, build);
    if (version !== missing) {
      files.set(
        `/v1/builds/${version}.json`,
        BuildFileSchema.parse({ url, name: version, notes: "", pub_date: buildDate, size, sha256 }),
      );
    }
    return { version, kind: "draft", buildDate, url, size, sha256, stateFormat };
  });
  files.set(`/v1/${CHANNEL}.json`, channelFeed(listed));
  return {
    url: `${origin}/v1`,
    sentZips: () => sentZips,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
