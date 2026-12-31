// Cut a draft build of the latest code: create its release and dispatch the build.
//
// Computes the next patch/minor/major version from the latest published
// release, appends a "-rc.<short-sha>" pre-release identifier built from
// origin/main HEAD (SemVer item 9), creates the tag and the draft + pre-release
// with generated notes, then triggers the workflow release.yml. That workflow
// builds the app, publishes the pre-release and sends it to the edge feed.
//
// Usage:
//   node scripts/draft-release.mjs [patch|minor|major] [--dry-run] [--no-dispatch]
//
// With no level, it bumps the patch version.
//
// Requires an authenticated GitHub CLI (`gh auth status`).

import { execFileSync } from "node:child_process";

import { pickLatestPublishedTag, resolveNextTag } from "./release-version.mjs";

const USAGE =
  "Usage: node scripts/draft-release.mjs [patch|minor|major] [--dry-run] [--no-dispatch]";
const LEVELS = ["patch", "minor", "major"];

/** Run a command and return its trimmed stdout. Throws on non-zero exit. */
function capture(cmd, args) {
  return execFileSync(cmd, args, { encoding: "utf8" }).trim();
}

/** Run a command for its exit status only, suppressing output. Returns true on success. */
function succeeds(cmd, args) {
  try {
    execFileSync(cmd, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function fail(message) {
  console.error(`\nError: ${message}`);
  process.exit(1);
}

function main() {
  const argv = process.argv.slice(2);
  const level = argv.find((a) => !a.startsWith("-")) ?? "patch";
  const dryRun = argv.includes("--dry-run");
  const noDispatch = argv.includes("--no-dispatch");

  if (!LEVELS.includes(level)) {
    console.error(USAGE);
    process.exit(1);
  }

  // Preflight: gh auth and a git repo.
  if (!succeeds("gh", ["auth", "status"])) {
    fail("GitHub CLI is not authenticated. Run `gh auth login` first.");
  }
  if (!succeeds("git", ["rev-parse", "--git-dir"])) {
    fail("Not inside a git repository.");
  }

  // Always release the latest pushed code, independent of local checkout.
  console.log("Fetching origin/main ...");
  execFileSync("git", ["fetch", "origin", "main"], { stdio: "ignore" });
  const fullSha = capture("git", ["rev-parse", "origin/main"]);
  let shortSha = capture("git", ["rev-parse", "--short=7", "origin/main"]);
  // SemVer refuses a number with a leading zero, so take digits up to the first letter.
  while (/^0\d+$/.test(shortSha) && shortSha.length < fullSha.length) {
    shortSha = fullSha.slice(0, shortSha.length + 1);
  }

  // Resolve the base version from the latest published GitHub release.
  let releases;
  try {
    releases = JSON.parse(
      capture("gh", [
        "release",
        "list",
        // The list has 30 entries, and the draft builds would push each stable release out of it.
        "--exclude-pre-releases",
        "--exclude-drafts",
        "--json",
        "tagName,isLatest,isDraft,isPrerelease",
      ]) || "[]",
    );
  } catch {
    fail("Could not parse `gh release list` output.");
  }
  const baseTag = pickLatestPublishedTag(releases);

  let tag;
  try {
    tag = resolveNextTag({ baseTag, level, shortSha });
  } catch (err) {
    fail(err.message);
  }

  // Guard against re-running on the same commit + bump level.
  if (succeeds("gh", ["release", "view", tag])) {
    fail(
      `A release already exists for tag ${tag}. origin/main has not advanced ` +
        `since the last ${level} draft for this commit. Push new commits or pick a different bump level.`,
    );
  }

  console.log("");
  console.log(`Base release:  ${baseTag ?? "(none, defaulting to v0.0.0)"}`);
  console.log(`Bump level:    ${level}`);
  console.log(`origin/main:   ${fullSha} (${shortSha})`);
  console.log(`New tag:       ${tag}`);
  console.log("");

  // The tag comes first, and the release names no target. Without the tag, the publish of the
  // workflow creates it, and GitHub refuses that to the token of a workflow when the commit and
  // `main` differ in a workflow file.
  const tagArgs = [
    "api",
    "repos/{owner}/{repo}/git/refs",
    "-f",
    `ref=refs/tags/${tag}`,
    "-f",
    `sha=${fullSha}`,
  ];
  const createArgs = [
    "release",
    "create",
    tag,
    "--title",
    tag,
    "--draft",
    "--prerelease",
    "--generate-notes",
  ];
  const dispatchArgs = ["workflow", "run", "release.yml", "-f", `tag_name=${tag}`];

  if (dryRun) {
    console.log("Dry run. No changes made. Would run:");
    console.log(`  gh ${tagArgs.join(" ")}`);
    console.log(`  gh ${createArgs.join(" ")}`);
    if (!noDispatch) {
      console.log(`  gh ${dispatchArgs.join(" ")}`);
    }
    process.exit(0);
  }

  // The tag can be there from a run that stopped before it created the release.
  if (!succeeds("gh", ["api", `repos/{owner}/{repo}/git/ref/tags/${tag}`])) {
    console.log("Creating the tag ...");
    capture("gh", tagArgs);
  }

  console.log("Creating draft release ...");
  const releaseUrl = capture("gh", createArgs);
  console.log(`Draft release created: ${releaseUrl}`);

  if (noDispatch) {
    console.log("\n--no-dispatch set; skipping build workflow trigger.");
    console.log(`Trigger it later with: gh ${dispatchArgs.join(" ")}`);
  } else {
    console.log("Dispatching release build workflow ...");
    execFileSync("gh", dispatchArgs, { stdio: "inherit" });
    console.log("Build workflow dispatched. Watch it with: gh run list --workflow release.yml");
    console.log("It publishes the draft build as a pre-release and sends it to the edge feed.");
  }

  console.log("\nDone.");
  console.log(`  Tag:     ${tag}`);
  console.log(`  Release: ${releaseUrl}`);
}

main();
