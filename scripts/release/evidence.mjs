// Decides a spec case that needs a step by hand, or a change of the repository, and so has no test:
//
//   node scripts/release/evidence.mjs PU-TC-061
//   node scripts/release/evidence.mjs PU-TC-073 --run <run id> --app <path of the installed app>
//   node scripts/release/evidence.mjs PU-TC-074 --run <first run id> --run <second run id>
//   node scripts/release/evidence.mjs PU-TC-075 --run <run id> --deleted <version>
//   node scripts/release/evidence.mjs PU-TC-077 --run <run id> --app <path of the installed app>
//
// It prints one line with PASS or FAIL for each observation of the case, and what it found.
// Exit code 0: each line has PASS. 1: a line has FAIL. 2: the arguments are wrong, and no check ran.
// A line whose read failed also has FAIL, and names the error. Run `npm ci` before the command.
//
// It only reads: it starts no workflow and changes no release. PU-TC-061 changes a temporary
// copy of the commit that is checked out, so a change with no commit is not in the check.
//
// It reads the runs and their logs through `gh`, because GitHub gives no log without a login.
// It reads the releases, the feed and the update service with no credential, by design: the
// check must see what each user sees.

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs, stripVTControlCharacters } from "node:util";

import semver from "semver";
import YAML from "yaml";

import { UPDATE_FEED_BASE_URL } from "../verify-public-release.mjs";

const REPOSITORY = "davidpoxon/roubo";
const RELEASES_URL = `https://api.github.com/repos/${REPOSITORY}/releases`;
const FEED_URL = "https://updates.roubo.dev/v1";
// The name in shared/build-record.ts, which plain Node cannot import.
const BUILD_RECORD = "roubo-build.json";
const REQUEST_TIMEOUT_MS = 30_000;
const PAGE_SIZE = 100;
const SELF_CHECK_LIMIT_MINUTES = 10;
const BUILD_FIELDS = ["version", "kind", "buildDate", "url", "size", "sha256", "stateFormat"];

const repoRoot = path.resolve(import.meta.dirname, "../..");

/**
 * What one observation of a case expects. `find` gives whether it holds, and what it found.
 *
 * @typedef {{ step: number, expect: string, find: () => Promise<[boolean, unknown]> }} Observation
 */

/** Runs `read` at the first call only. A failure stays too, so each line that needs it fails. */
function once(read) {
  let result;
  return () => (result ??= (async () => read())());
}

const is = (found, expected) => [found === expected, found];

/* What GitHub knows of a run. */

function gh(...args) {
  return execFileSync("gh", args, {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** The run with its jobs. A run of another workflow is no evidence, so it is an error. */
function readRun(id, workflow) {
  const run = JSON.parse(gh("api", `repos/${REPOSITORY}/actions/runs/${id}`));
  if (run.path.split("@")[0] !== `.github/workflows/${workflow}`) {
    throw new Error(`the run ${id} is a run of ${run.path} and not of ${workflow}`);
  }
  const { jobs } = JSON.parse(
    gh("api", `repos/${REPOSITORY}/actions/runs/${id}/jobs?per_page=${PAGE_SIZE}`),
  );
  return { ...run, jobs };
}

/** A job of a called workflow has the name of the calling job before its own: `feed / self-check`. */
function jobOf(run, name) {
  const job = run.jobs.find((each) => each.name === name || each.name.endsWith(` / ${name}`));
  if (!job) throw new Error(`the run ${run.id} has no job ${name}`);
  return job;
}

// Not `gh api`, which refuses to give a text with the colour codes of a log.
const readLog = (job) => gh("run", "view", "--repo", REPOSITORY, "--job", String(job.id), "--log");

/** The version that a run of `release.yml` is for. The API does not give the input of a run. */
function versionOf(run) {
  const tag = /Release tag format valid: v(\S+)/.exec(readLog(jobOf(run, "validate version")));
  if (!tag) throw new Error(`the log of the run ${run.id} names no release tag`);
  return tag[1];
}

function endedInTime(job, start) {
  const minutes = (Date.parse(job.completed_at) - Date.parse(start)) / 60_000;
  return [
    minutes >= 0 && minutes <= SELF_CHECK_LIMIT_MINUTES,
    `${minutes.toFixed(2)} minutes, from ${start} to ${job.completed_at}`,
  ];
}

/* What the public sees. */

/** Give this function no credential. See the top of the file. */
async function get(url) {
  const response = await fetch(url, {
    headers: { "user-agent": "roubo-release-evidence" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await response.text();
  return {
    status: response.status,
    json: () => {
      if (response.status !== 200) {
        throw new Error(`${url} answers with the status ${response.status}`);
      }
      return JSON.parse(text);
    },
  };
}

/** Each public release that has a build record. */
async function listReleasesWithRecord() {
  const releases = [];
  let page;
  do {
    const number = releases.length / PAGE_SIZE + 1;
    page = (await get(`${RELEASES_URL}?per_page=${PAGE_SIZE}&page=${number}`)).json();
    releases.push(...page);
  } while (page.length === PAGE_SIZE);
  return releases.flatMap((release) => {
    const record = release.assets.find(({ name }) => name === BUILD_RECORD);
    if (release.draft || !record) return [];
    return [
      {
        version: release.tag_name.replace(/^v/, ""),
        isStable: !release.prerelease,
        recordUrl: record.browser_download_url,
      },
    ];
  });
}

const latest = (builds) =>
  builds.toSorted((a, b) => Date.parse(b.buildDate) - Date.parse(a.buildDate))[0];

const versionsIn = (list) => list.map(({ version }) => version).toSorted();
const listed = (versions) => (versions.length > 0 ? versions.join(", ") : "no version");

function sameVersions(feed, releases) {
  const [inFeed, inReleases] = [versionsIn(feed.builds), versionsIn(releases)];
  return [
    inFeed.join() === inReleases.join(),
    `the feed has ${listed(inFeed)}, the releases page has ${listed(inReleases)}`,
  ];
}

function readAppVersion(app) {
  const plist = path.join(app, "Contents/Info.plist");
  // The file can be binary, and `plutil` reads both forms.
  return execFileSync(
    "plutil",
    ["-extract", "CFBundleShortVersionString", "raw", "-o", "-", plist],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}

/* The cases. */

const GUARD = "npm run lint:state-format";

// The covered state file that PU-TC-061 changes. `field` is one that its schema does not have.
const CHANGED = {
  name: "auth.json",
  source: "shared/state-model/auth-file.ts",
  schema: "export const PersistedAuthSchema = z.object({",
  field: "evidenceOfTheGuard",
  fixture: { githubToken: "fixture-token" },
};

/** The commit that is checked out, in a new folder, with the `origin/main` of this repository. */
function copyRepository(folder) {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: "pipe" }).trim();
  const modules = path.join(repoRoot, "node_modules");
  git("clone", "--quiet", "--shared", "--single-branch", "--no-tags", repoRoot, folder);
  // A clone takes the local `main` for `origin/main`, and the guard compares with the real one.
  const main = "refs/remotes/origin/main";
  git("-C", folder, "fetch", "--quiet", "--no-tags", "origin", `+${main}:${main}`);
  fs.symlinkSync(modules, path.join(folder, "node_modules"));
  return git("-C", folder, "rev-parse", "--short", "HEAD");
}

function edit(file, pattern, replacement) {
  const text = fs.readFileSync(file, "utf8");
  const changed = text.replace(pattern, replacement);
  if (changed === text) throw new Error(`${file} has no ${pattern}. Correct this script.`);
  fs.writeFileSync(file, changed);
}

/** @returns {Observation[]} */
function stateFormatGuard(_, folder) {
  const copy = path.join(folder, "roubo");
  const inCopy = (file) => path.join(copy, file);
  const npmRun = (script) => {
    // `CI` as in the workflow: the guard then fails when it cannot compare with `main`.
    const { status, stdout, stderr, error } = spawnSync("npm", ["run", script], {
      cwd: copy,
      encoding: "utf8",
      env: { ...process.env, CI: "true" },
    });
    if (error) throw error;
    return { status, output: `${stdout}\n${stderr}` };
  };
  const runGuard = () => npmRun("lint:state-format");
  const writeStep = (to, change) =>
    fs.writeFileSync(
      inCopy(`shared/state-steps/step-${to}.ts`),
      `export const step${to} = {\n  to: ${to},\n  title: "a field of the evidence",\n` +
        `  root: "roubo",\n  touches: ["${CHANGED.name}"],\n  up: (files) => files,\n${change}};\n`,
    );

  const unchanged = once(() => {
    const commit = copyRepository(copy);
    return { commit, ...runGuard() };
  });
  const withField = once(async () => {
    await unchanged();
    edit(
      inCopy(CHANGED.source),
      CHANGED.schema,
      `${CHANGED.schema}\n  ${CHANGED.field}: z.string().optional(),`,
    );
    return runGuard();
  });
  const withoutDown = once(async () => {
    await withField();
    const to = JSON.parse(fs.readFileSync(inCopy("schema/state-format.json"), "utf8")).head + 1;
    writeStep(to, "");
    const registry = inCopy("shared/state-steps/registry.ts");
    edit(registry, /(const STEPS: readonly Step\[\] = \[[^\]]*?),?\s*\]/, `$1, step${to}]`);
    edit(registry, /^/, `import { step${to} } from "./step-${to}.js";\n`);
    return { to, ...runGuard() };
  });
  const complete = once(async () => {
    const { to } = await withoutDown();
    writeStep(to, `  down: (files) => files,\n  drops: ["The field of the evidence."],\n`);
    fs.writeFileSync(
      inCopy(`shared/state-steps/__fixtures__/step-${to}-evidence.json`),
      JSON.stringify({
        files: { [CHANGED.name]: CHANGED.fixture },
        dropped: [[CHANGED.name, CHANGED.field]],
      }),
    );
    const { status, output } = npmRun("generate:state-format");
    if (status !== 0) throw new Error(`generate:state-format failed: ${output}`);
    return runGuard();
  });

  const lineWith = ({ output }, pattern) => {
    const line = output.split("\n").find((each) => pattern.test(each));
    return [line !== undefined, line?.trim() ?? "no such line"];
  };

  return [
    {
      step: 1,
      expect: "With no change, the exit code of the guard is 0",
      find: async () => {
        const { status, commit } = await unchanged();
        return [status === 0, `${status}, at the commit ${commit}`];
      },
    },
    {
      step: 2,
      expect: "With a new field and no step, the exit code of the guard is 1",
      find: async () => is((await withField()).status, 1),
    },
    {
      step: 2,
      expect: `The output has the name of the covered state file, ${CHANGED.name}`,
      find: async () =>
        lineWith(await withField(), new RegExp(`(^|\\s)${RegExp.escape(CHANGED.name)}\\b`)),
    },
    {
      step: 3,
      expect: "With a step that has no down and no oneWay reason, the exit code of the guard is 1",
      find: async () => is((await withoutDown()).status, 1),
    },
    {
      step: 3,
      expect: "The output has the number of that step",
      find: async () => {
        const result = await withoutDown();
        // The step has no fixture either, and that line does not show this rule.
        return lineWith(result, new RegExp(`\\bstep ${result.to}\\b.*\\bdown\\b`));
      },
    },
    {
      step: 4,
      expect: "With a down, drops, a fixture and a new ledger, the exit code of the guard is 0",
      find: async () => is((await complete()).status, 0),
    },
    {
      step: 5,
      expect: `The run line of one step of pr-check.yml is \`${GUARD}\``,
      find: async () => {
        await unchanged();
        const workflow = YAML.parse(
          fs.readFileSync(inCopy(".github/workflows/pr-check.yml"), "utf8"),
        );
        const jobs = Object.entries(workflow.jobs)
          .filter(([, { steps = [] }]) => steps.some(({ run }) => run?.trim() === GUARD))
          .map(([name]) => name);
        return [jobs.length > 0, jobs.length > 0 ? `in the job ${jobs.join(", ")}` : "no step"];
      },
    },
  ];
}

/** @returns {Observation[]} */
function draftBuild({ runs, app }) {
  const run = once(() => readRun(runs[0], "release.yml"));
  const version = once(async () => versionOf(await run()));
  const release = once(async () => get(`${RELEASES_URL}/tags/v${await version()}`));
  const edge = once(() => get(`${FEED_URL}/edge.json`));
  const stable = once(() => get(`${FEED_URL}/stable.json`));
  // `head` names the version of a build. The build itself is in `builds`.
  const buildInEdge = async (wanted) =>
    (await edge()).json().builds.find((build) => build.version === wanted);

  return [
    {
      step: 1,
      expect: "The conclusion of the run is success",
      find: async () => is((await run()).conclusion, "success"),
    },
    {
      step: 1,
      expect: "run_attempt of the run is 1",
      find: async () => is((await run()).run_attempt, 1),
    },
    {
      step: 1,
      expect:
        "The self-check job has the conclusion success, and it ended at most " +
        `${SELF_CHECK_LIMIT_MINUTES} minutes after published_at of the release`,
      find: async () => {
        const job = jobOf(await run(), "self-check");
        const [inTime, time] = endedInTime(job, (await release()).json().published_at);
        return [job.conclusion === "success" && inTime, `${job.conclusion}, ${time}`];
      },
    },
    {
      step: 2,
      expect: "The status of the release of the tag is 200",
      find: async () => {
        const { status } = await release();
        return [status === 200, `${status} for v${await version()}`];
      },
    },
    {
      step: 2,
      expect: "draft is false and prerelease is true",
      find: async () => {
        const { draft, prerelease } = (await release()).json();
        return [draft === false && prerelease === true, `draft ${draft}, prerelease ${prerelease}`];
      },
    },
    {
      step: 2,
      expect: `assets has one file with the name ${BUILD_RECORD}`,
      find: async () => {
        const names = (await release()).json().assets.map(({ name }) => name);
        return [names.filter((name) => name === BUILD_RECORD).length === 1, names.join(", ")];
      },
    },
    {
      step: 3,
      expect: "The status of edge.json is 200",
      find: async () => is((await edge()).status, 200),
    },
    {
      step: 3,
      expect: "The head of the edge feed is the version of the draft build",
      find: async () => {
        const { head } = (await edge()).json();
        return [head === (await version()), `${head}, and the draft build is ${await version()}`];
      },
    },
    {
      step: 3,
      expect: "The kind of the head of the edge feed is draft",
      find: async () => is((await buildInEdge((await edge()).json().head))?.kind, "draft"),
    },
    {
      step: 3,
      expect: `The entry of builds with that version has ${BUILD_FIELDS.join(", ")}`,
      find: async () => {
        const build = await buildInEdge(await version());
        if (!build) return [false, "no entry"];
        const missing = BUILD_FIELDS.filter((field) => (build[field] ?? null) === null);
        return [missing.length === 0, missing.length > 0 ? `no ${missing.join(", ")}` : "each one"];
      },
    },
    {
      step: 4,
      expect: "The status of stable.json is 200",
      find: async () => is((await stable()).status, 200),
    },
    {
      step: 4,
      expect:
        "The head of the stable feed is the stable release with the latest build date, " +
        "or builds is empty when no stable release has a build record",
      find: async () => {
        const { head, builds } = (await stable()).json();
        const releases = (await listReleasesWithRecord()).filter(({ isStable }) => isStable);
        if (releases.length === 0) {
          return [
            builds.length === 0,
            `${builds.length} builds, and no stable release has a record`,
          ];
        }
        const records = await Promise.all(
          releases.map(async ({ recordUrl }) => (await get(recordUrl)).json()),
        );
        const newest = latest(records).version;
        return [head === newest, `${head}, and the latest stable release is ${newest}`];
      },
    },
    {
      step: 4,
      expect: "No entry of builds of the stable feed has the kind draft",
      find: async () => {
        const drafts = (await stable()).json().builds.filter(({ kind }) => kind === "draft");
        return [drafts.length === 0, `${drafts.length} draft builds`];
      },
    },
    {
      step: 5,
      expect: "CFBundleShortVersionString of the installed app is the version of the draft build",
      find: async () => {
        const installed = readAppVersion(app);
        const expected = await version();
        return [installed === expected, `${installed}, and the draft build is ${expected}`];
      },
    },
  ];
}

/** @returns {Observation[]} */
function feedSelfCheck({ runs }) {
  const MISSING_VERSION = "9.9.9";
  const first = once(() => readRun(runs[0], "feed.yml"));
  const second = once(() => readRun(runs[1], "feed.yml"));
  const conclusion = (step, run, job, expected) => ({
    step,
    expect: `The ${job} job of the ${step === 1 ? "first" : "second"} run has the conclusion ${expected}`,
    find: async () => is(jobOf(await run(), job).conclusion, expected),
  });

  return [
    conclusion(1, first, "feed", "success"),
    conclusion(1, first, "self-check", "failure"),
    {
      step: 1,
      expect: `The self-check job ended at most ${SELF_CHECK_LIMIT_MINUTES} minutes after the end of the feed job`,
      find: async () =>
        endedInTime(jobOf(await first(), "self-check"), jobOf(await first(), "feed").completed_at),
    },
    {
      step: 1,
      expect: `The log of the self-check job has the text ${MISSING_VERSION}`,
      find: async () => {
        const has = readLog(jobOf(await first(), "self-check")).includes(MISSING_VERSION);
        return [has, has ? "the text" : "no such text"];
      },
    },
    conclusion(2, second, "feed", "success"),
    {
      ...conclusion(2, second, "self-check", "success"),
      find: async () => {
        const job = jobOf(await second(), "self-check");
        // With no expected version, the job only reads the feed, and that shows nothing here.
        const version = /The public feed has the version (\S+)\./.exec(readLog(job))?.[1];
        return [
          job.conclusion === "success" && version !== undefined,
          `${job.conclusion}, ${version ? `for the version ${version}` : "and it found no expected version"}`,
        ];
      },
    },
    {
      step: 3,
      expect: "The self-check job in feed.yml has no secrets. and no github.token expression",
      find: async () => {
        const { head_sha: commit } = await second();
        const text = gh(
          "api",
          "-H",
          "Accept: application/vnd.github.raw+json",
          `repos/${REPOSITORY}/contents/.github/workflows/feed.yml?ref=${commit}`,
        );
        const job = YAML.parse(text).jobs["self-check"];
        if (!job) throw new Error(`feed.yml has no job self-check at the commit ${commit}`);
        // An expression can also have the form `secrets['NAME']`.
        const [expression] =
          /\bsecrets\s*[.[]|\bgithub\s*(\.\s*token\b|\[\s*'token')/i.exec(JSON.stringify(job)) ??
          [];
        return [!expression, `${expression ?? "no such expression"}, at the commit ${commit}`];
      },
    },
  ];
}

/** @returns {Observation[]} */
function deletedBuild({ runs, deleted }) {
  const run = once(() => readRun(runs[0], "feed.yml"));
  const stable = once(async () => (await get(`${FEED_URL}/stable.json`)).json());
  const edge = once(async () => (await get(`${FEED_URL}/edge.json`)).json());
  const releases = once(listReleasesWithRecord);

  return [
    {
      step: 1,
      expect: "The event of the run is release",
      find: async () => {
        // A publish also gives this event, so show the tag of the run.
        const { event, head_branch: ref } = await run();
        return [event === "release", `${event}, on ${ref}`];
      },
    },
    {
      step: 1,
      expect: "The conclusion of the run is success",
      find: async () => is((await run()).conclusion, "success"),
    },
    {
      step: 2,
      expect: "The stable feed has the version of each stable release with a record, and no other",
      find: async () =>
        sameVersions(
          await stable(),
          (await releases()).filter(({ isStable }) => isStable),
        ),
    },
    {
      step: 2,
      expect: "The edge feed has the version of each release with a record, and no other",
      find: async () => sameVersions(await edge(), await releases()),
    },
    {
      step: 2,
      expect: "The head of each feed is the version of its build with the latest buildDate",
      find: async () => {
        const found = [await stable(), await edge()].map(({ channel, head, builds }) => ({
          channel,
          head,
          newest: latest(builds)?.version ?? null,
        }));
        return [
          found.every(({ head, newest }) => head === newest),
          found
            .map(({ channel, head, newest }) => `${channel}: head ${head}, latest build ${newest}`)
            .join("; "),
        ];
      },
    },
    {
      step: 3,
      expect: `builds of the edge feed has no entry with the version ${deleted}`,
      find: async () => {
        const has = versionsIn((await edge()).builds).includes(deleted);
        return [!has, has ? "an entry" : "no entry"];
      },
    },
    {
      step: 3,
      expect: `The status of builds/${deleted}.json is 404`,
      find: async () => is((await get(`${FEED_URL}/builds/${deleted}.json`)).status, 404),
    },
  ];
}

/** @returns {Observation[]} */
function firstRelease({ runs, app }) {
  const run = once(() => readRun(runs[0], "release.yml"));
  const version = once(async () => versionOf(await run()));
  const job = async () => jobOf(await run(), "verify public listing");
  const offer = once(() => get(`${UPDATE_FEED_BASE_URL}/0.5.0`));

  return [
    {
      step: 1,
      expect: "The event of the run is release",
      find: async () => is((await run()).event, "release"),
    },
    {
      step: 1,
      expect: "The job verify-public-listing has the conclusion success",
      find: async () => is((await job()).conclusion, "success"),
    },
    {
      step: 1,
      expect: "The log of the job shows that it checked the public listing, with no skip",
      find: async () => {
        // The last line of scripts/verify-public-release.mjs after a check that passed.
        const text = `v${await version()} is the first entry in the public releases listing.`;
        const has = readLog(await job()).includes(text);
        return [has, has ? text : `no text "${text}"`];
      },
    },
    {
      step: 2,
      expect: "The status of the update service for the version 0.5.0 is 200",
      find: async () => is((await offer()).status, 200),
    },
    {
      step: 2,
      expect: "url has the version of the new release",
      find: async () => {
        const { url } = (await offer()).json();
        const expected = await version();
        // The tag is one part of the address, so 0.6.1 does not pass for 0.6.10.
        return [
          url.split("/").includes(`v${expected}`),
          `${url}, and the new release is ${expected}`,
        ];
      },
    },
    {
      step: 3,
      expect: "CFBundleShortVersionString of the installed app is the version of the new release",
      find: async () => {
        const installed = readAppVersion(app);
        const expected = await version();
        return [installed === expected, `${installed}, and the new release is ${expected}`];
      },
    },
  ];
}

const CASES = {
  "PU-TC-061": { observe: stateFormatGuard, args: "", runs: 0 },
  "PU-TC-073": { observe: draftBuild, args: "--run <run id> --app <path>", runs: 1, app: true },
  "PU-TC-074": {
    observe: feedSelfCheck,
    args: "--run <first run id> --run <second run id>",
    runs: 2,
  },
  "PU-TC-075": {
    observe: deletedBuild,
    args: "--run <run id> --deleted <version>",
    runs: 1,
    deleted: true,
  },
  "PU-TC-077": { observe: firstRelease, args: "--run <run id> --app <path>", runs: 1, app: true },
};

/** Gives the case and its arguments, or throws when they are not the ones that the case takes. */
function readArguments() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      run: { type: "string", multiple: true, default: [] },
      app: { type: "string" },
      deleted: { type: "string" },
    },
  });
  const [id] = positionals;
  if (positionals.length !== 1 || !Object.hasOwn(CASES, id)) {
    throw new Error("Name one case that this command checks.");
  }
  const { runs, app = false, deleted = false } = CASES[id];
  if (
    values.run.length !== runs ||
    Boolean(values.app) !== app ||
    Boolean(values.deleted) !== deleted
  ) {
    throw new Error(`${id} takes ${CASES[id].args || "no argument"}.`);
  }
  if (!values.run.every((run) => /^[1-9]\d*$/.test(run)) || new Set(values.run).size !== runs) {
    throw new Error("Each run id is a number, and each one is of another run.");
  }
  const version = values.deleted?.replace(/^v/, "");
  // A version with a typing error is not on the feed site, and the case would pass.
  if (deleted && semver.valid(version) !== version) {
    throw new Error(`${values.deleted} is not a version.`);
  }
  return { id, runs: values.run, app: values.app, deleted: version };
}

let input;
try {
  input = readArguments();
} catch (error) {
  console.error(`${error.message}\n\nUsage:`);
  for (const [id, { args }] of Object.entries(CASES)) {
    console.error(`  node scripts/release/evidence.mjs ${id} ${args}`.trimEnd());
  }
  process.exit(2);
}

const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roubo-evidence-")));
try {
  for (const { step, expect, find } of CASES[input.id].observe(input, folder)) {
    let passed = false;
    let found;
    try {
      [passed, found] = await find();
    } catch (error) {
      const cause = error.cause ? ` (${error.cause.message})` : "";
      found = `an error: ${error.message}${cause}`;
    }
    // One line for each observation, also when an error has more.
    const text = stripVTControlCharacters(String(found)).replace(/\s+/g, " ").trim().slice(0, 400);
    console.log(`${passed ? "PASS" : "FAIL"}  ${input.id} step ${step}: ${expect}. Found: ${text}`);
    if (!passed) process.exitCode = 1;
  }
} finally {
  fs.rmSync(folder, { recursive: true, force: true });
}
