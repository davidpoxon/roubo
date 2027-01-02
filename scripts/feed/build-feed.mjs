// Builds the whole feed site from the list of releases. The workflow `feed.yml` runs it:
//
//   npx tsx scripts/feed/build-feed.mjs <folder of the site>
//
// EXPECTED_VERSION  the version that the release list must have. The list can lag behind a
//                   publish, so the script reads it again for one minute. Then it builds
//                   the site without the version, and the self-check fails. Empty: one read.
//
// It reads GitHub through `gh`, so locally it uses the login of `gh`, and in the workflow
// the token of the workflow. That token does not see a release that is still a draft on
// GitHub. A "draft build" of the feed is a published pre-release.
//
// It writes nothing for a release that has no build record. A record that is not valid
// stops the run, and the public feed then stays as it is.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import semver from "semver";

import { BUILD_RECORD_FILENAME } from "../../shared/build-record.ts";
import {
  BuildFileSchema,
  BuildRecordSchema,
  ChannelFeedSchema,
  NotesFileSchema,
} from "../../shared/update-contracts.ts";

/** Each running app reads a channel feed at each check, so it stays small (PU-TC-076). */
const MAX_FEED_BYTES = 100_000;

const LIST_READS = 4;
const LIST_INTERVAL_MS = 20_000;

const expected = (process.env.EXPECTED_VERSION ?? "").trim().replace(/^v/, "");

function ghApi(...args) {
  return execFileSync("gh", ["api", ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
}

function readRecord(release, asset) {
  const text = ghApi(
    "-H",
    "Accept: application/octet-stream",
    `repos/{owner}/{repo}/releases/assets/${asset.id}`,
  );
  let record;
  try {
    record = BuildRecordSchema.parse(JSON.parse(text));
  } catch (cause) {
    throw new Error(`The build record of the release ${release.tag_name} is not valid`, { cause });
  }
  // The version becomes the name of a file, so it must be a version and nothing else.
  if (
    semver.valid(record.version) !== record.version ||
    release.tag_name !== `v${record.version}`
  ) {
    throw new Error(
      `The build record of the release ${release.tag_name} has the version ${record.version}`,
    );
  }
  // The updater of macOS gives the name as the name of the release, and the app calls a build
  // ready only when that is the version. With another name, each Mac would stay at the download.
  if (record.name !== record.version) {
    throw new Error(
      `The build record of the release ${release.tag_name} has the name ${JSON.stringify(record.name)}, ` +
        `and its version is ${record.version}`,
    );
  }
  return record;
}

/** Each published release that has a build record. */
function listReleases() {
  return JSON.parse(ghApi("--paginate", "--slurp", "repos/{owner}/{repo}/releases?per_page=100"))
    .flat()
    .filter((release) => !release.draft)
    .flatMap((release) => {
      const asset = release.assets.find(
        ({ name, state }) => name === BUILD_RECORD_FILENAME && state === "uploaded",
      );
      return asset ? [{ release, asset }] : [];
    });
}

/** Each build of the release list, with the newest one first. */
async function readBuilds() {
  let listed = listReleases();
  const lacksExpected = () =>
    expected && !listed.some(({ release }) => release.tag_name === `v${expected}`);
  for (let read = 1; read < LIST_READS && lacksExpected(); read += 1) {
    console.log(
      `The release list lacks ${expected}. Next read in ${LIST_INTERVAL_MS / 1000} seconds.`,
    );
    await new Promise((resolve) => setTimeout(resolve, LIST_INTERVAL_MS));
    listed = listReleases();
  }
  if (lacksExpected()) {
    console.log(`::warning::The release list has no build ${expected}, so the feed lacks it.`);
  }
  return listed
    .map(({ release, asset }) => ({ release, record: readRecord(release, asset) }))
    .sort((a, b) => Date.parse(b.record.buildDate) - Date.parse(a.record.buildDate));
}

function channelFeed(channel, builds) {
  return ChannelFeedSchema.parse({
    feedFormat: 1,
    channel,
    head: builds[0]?.record.version ?? null,
    builds: builds.map(({ release, record }) => ({
      version: record.version,
      // From the release and not from the record, so that it agrees with the channel.
      kind: release.prerelease ? "draft" : "stable",
      buildDate: record.buildDate,
      url: record.url,
      size: record.size,
      sha256: record.sha256,
      stateFormat: record.stateFormat,
    })),
  });
}

function writeJson(file, value) {
  const text = `${JSON.stringify(value)}\n`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return Buffer.byteLength(text);
}

const site = process.argv[2];
if (!site) {
  console.error("Usage: npx tsx scripts/feed/build-feed.mjs <folder of the site>");
  process.exit(1);
}
const root = path.join(site, "v1");
// A file of an earlier run would keep a deleted release on the site.
fs.rmSync(root, { recursive: true, force: true });

const builds = await readBuilds();

for (const { release, record } of builds) {
  const { version, url, name, notes, pub_date, size, sha256 } = record;
  writeJson(
    path.join(root, "builds", `${version}.json`),
    BuildFileSchema.parse({ url, name, notes, pub_date, size, sha256 }),
  );
  writeJson(
    path.join(root, "notes", `${version}.json`),
    NotesFileSchema.parse({ version, reviewed: !release.prerelease, body: release.body ?? "" }),
  );
}

const channels = {
  stable: builds.filter(({ release }) => !release.prerelease),
  edge: builds,
};
for (const [channel, channelBuilds] of Object.entries(channels)) {
  const feed = channelFeed(channel, channelBuilds);
  const bytes = writeJson(path.join(root, `${channel}.json`), feed);
  console.log(`${channel}.json: ${feed.builds.length} builds, head ${feed.head ?? "none"}`);
  const fits = bytes <= MAX_FEED_BYTES;
  console.log(
    `Size check of ${channel}.json: ${fits ? "pass" : "fail"} (${bytes} of ${MAX_FEED_BYTES} bytes)`,
  );
  if (!fits) {
    console.error(`::error::${channel}.json has ${bytes} bytes. The limit is ${MAX_FEED_BYTES}.`);
    process.exitCode = 1;
  }
}
