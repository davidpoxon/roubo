#!/usr/bin/env node
// RecordedFeedGuard (DCB-TC-002, issue #1892). The folder
// shared/delivery-v3/fixtures/real-feed holds the feed of a real delivery, as
// it was recorded on the machine of a maintainer. This repository is public,
// so each path of a home folder, name of a user, e-mail address and name of a
// host in the feed was replaced before the commit. This guard fails when a
// file of the folder holds one again, as it would after a new recording that
// was not cleaned.
//
// The check was a test until #1892. Its subject is two committed files, and
// not what the app does, so it runs in the `lint` job.
//
// Run with: npm run lint:recorded-feed

import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const FEED_DIR = "shared/delivery-v3/fixtures/real-feed";

// The one owner that a pull request URL of the feed may name.
const OWNER = "demo";

const PRIVATE = [
  { what: "a path of a home folder", pattern: /(?:^|[\s"'(])(?:\/Users|\/home|\/root)\// },
  { what: "an e-mail address", pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/ },
  {
    what: "a name of a host of the local network",
    pattern: /(?<![A-Za-z0-9-])[A-Za-z0-9-]+\.(?:local|lan|internal)(?![A-Za-z0-9_])/,
  },
];

/**
 * The private names in one file of the feed.
 *
 * @param {string} file the path of the file, for the report
 * @param {string} text its contents
 * @returns {string[]} one line per problem
 */
export function privateNamesIn(file, text) {
  const problems = [];
  text.split("\n").forEach((line, index) => {
    for (const { what, pattern } of PRIVATE) {
      const match = pattern.exec(line);
      if (match) problems.push(`${file}:${index + 1} holds ${what}: ${match[0].trim()}`);
    }
    for (const match of line.matchAll(/https:\/\/github\.com\/([^/\s"]+)\//g)) {
      if (match[1] !== OWNER) {
        problems.push(
          `${file}:${index + 1} names the owner "${match[1]}" in a GitHub URL. The feed names "${OWNER}" only.`,
        );
      }
    }
  });
  return problems;
}

// Only run the CLI when invoked directly.
if (import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const files = readdirSync(FEED_DIR)
    .filter((name) => name.endsWith(".json"))
    .map((name) => join(FEED_DIR, name));
  const problems = files.flatMap((file) => privateNamesIn(file, readFileSync(file, "utf8")));

  if (files.length === 0) {
    console.error(`${FEED_DIR} holds no recorded feed.`);
    process.exit(1);
  }
  if (problems.length > 0) {
    console.error(
      `Found ${problems.length} private name(s) in the recorded feed. ` +
        "Replace each one before the feed is committed.\n",
    );
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }

  console.log(`The ${files.length} file(s) of ${FEED_DIR} hold no private name.`);
}
