// The local feed of the harness, on 127.0.0.1 only. Its files have the shape of
// `shared/update-contracts.ts`, as those of `scripts/feed/build-feed.mjs`.

import fs from "node:fs";
import http from "node:http";
import { pipeline } from "node:stream/promises";

import { BuildFileSchema, ChannelFeedSchema } from "../../../shared/update-contracts.ts";

/** The channel of the installs of the harness. It offers draft builds. */
export const CHANNEL = "edge";

/**
 * Serve a feed that has one build.
 *
 * `record` of the build is what the feed says about its zip, and `zip` is the file that a
 * download gets. `sentZips` counts the downloads that the feed sent to the end.
 */
export async function serveFeed({ record, zip }) {
  const { version, buildDate, size, sha256 } = record;
  const zipPath = `/zips/${version}.zip`;
  const files = new Map();
  let sentZips = 0;
  const server = http.createServer(async (request, response) => {
    if (request.url === zipPath) {
      response.writeHead(200, { "content-length": fs.statSync(zip).size });
      try {
        await pipeline(fs.createReadStream(zip), response);
        sentZips += 1;
      } catch {
        // The app can end a download. The count then lacks it.
      }
      return;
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
  const url = `${origin}${zipPath}`;
  files.set(
    `/v1/builds/${version}.json`,
    BuildFileSchema.parse({ url, name: version, notes: "", pub_date: buildDate, size, sha256 }),
  );
  files.set(
    `/v1/${CHANNEL}.json`,
    ChannelFeedSchema.parse({
      feedFormat: 1,
      channel: CHANNEL,
      head: version,
      builds: [{ version, kind: "draft", buildDate, url, size, sha256, stateFormat: 0 }],
    }),
  );
  return {
    url: `${origin}/v1`,
    sentZips: () => sentZips,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
