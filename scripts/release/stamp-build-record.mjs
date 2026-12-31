// Writes `roubo-build.json`, the build record, in two steps. The workflow `release.yml` runs both:
//
//   npx tsx scripts/release/stamp-build-record.mjs app <tag> <draft|stable>
//   npx tsx scripts/release/stamp-build-record.mjs release <zip of the app> <folder>
//
// `app` runs before the app is packaged. It takes the time of the build and writes the record
// into `electron/resources/`, which goes into the app.
//
// `release` runs after the signature check. It adds what only the finished zip has, and writes
// the record into the folder, as a file of the release. It reads the record of the app and takes
// no time of its own, so the app and the release have the same build date.
//
// GITHUB_REPOSITORY  the repository of the release, as `owner/name`. For `release` only.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import semver from "semver";

import { BUILD_RECORD_FILENAME } from "../../shared/build-record.ts";
import { HEAD_FORMAT } from "../../shared/state-steps/registry.ts";
import { BuildRecordSchema } from "../../shared/update-contracts.ts";

const APP_RECORD = path.join(
  import.meta.dirname,
  "../../electron/resources",
  BUILD_RECORD_FILENAME,
);

/** What is known before the app is packaged. */
const AppRecordSchema = BuildRecordSchema.pick({
  recordFormat: true,
  version: true,
  kind: true,
  buildDate: true,
  stateFormat: true,
});

function write(file, record) {
  fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`${file}:\n${JSON.stringify(record, null, 2)}`);
}

function stampApp(tag, kind) {
  const version = tag.replace(/^v/, "");
  // The feed job refuses each other version, and one refused record stops the whole feed.
  if (semver.valid(version) !== version) {
    throw new Error(`The tag ${tag} has no valid version. Use a tag such as v1.2.3.`);
  }
  const buildDate = new Date().toISOString();
  write(
    APP_RECORD,
    AppRecordSchema.parse({ recordFormat: 1, version, kind, buildDate, stateFormat: HEAD_FORMAT }),
  );
}

function stampRelease(zip, folder) {
  const repository = process.env.GITHUB_REPOSITORY;
  if (!repository) throw new Error("GITHUB_REPOSITORY is not set.");
  const app = AppRecordSchema.parse(JSON.parse(fs.readFileSync(APP_RECORD, "utf8")));
  const asset = path.basename(zip);
  if (!asset.includes(app.version)) {
    throw new Error(`${asset} is not a zip of the version ${app.version}.`);
  }
  const bytes = fs.readFileSync(zip);
  const record = BuildRecordSchema.parse({
    ...app,
    // The address after the publish. The files of a draft release have another one.
    url: `https://github.com/${repository}/releases/download/v${app.version}/${asset}`,
    name: app.version,
    // The feed has the notes in a file of their own, from the text of the release.
    notes: "",
    pub_date: app.buildDate,
    size: bytes.length,
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
  });
  write(path.join(folder, BUILD_RECORD_FILENAME), record);
}

const [step, first, second] = process.argv.slice(2);
if (step === "app" && first && second) {
  stampApp(first, second);
} else if (step === "release" && first && second) {
  stampRelease(first, second);
} else {
  console.error(
    "Usage: npx tsx scripts/release/stamp-build-record.mjs app <tag> <draft|stable>\n" +
      "       npx tsx scripts/release/stamp-build-record.mjs release <zip of the app> <folder>",
  );
  process.exit(1);
}
