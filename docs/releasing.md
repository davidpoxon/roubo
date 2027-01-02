# Releasing Roubo

This guide walks maintainers through cutting a release. It is reference material; for day-to-day development see [development.md](./development.md).

## What the release workflow does

The release workflow ([`.github/workflows/release.yml`](../.github/workflows/release.yml)) builds on `workflow_dispatch`, for a release that is still a draft on GitHub. It validates the tag format, checks out the commit of the tag, stamps the version and the [build record](#the-build-record), builds via `electron-forge make`, then uploads every `.dmg`, `.zip`, `.deb`, and `.AppImage` it finds to the GitHub release, with the file `roubo-build.json`. macOS builds are signed and notarized when the Apple secrets below are configured, and the workflow then verifies the signature and the notarization of the app before it uploads anything (see [Publishing a public release](#publishing-a-public-release), step 2).

After the build, three jobs put [drafted notes](#the-release-notes) in the body of the release. What comes next depends on the pre-release flag of the release:

- **A draft build** is a pre-release. The workflow publishes it and calls [`feed.yml`](../.github/workflows/feed.yml), which puts it into the edge feed of [the update feed](#the-update-feed). No manual step is needed.
- **A stable release** stays a draft until you publish it. That publish starts `feed.yml`, and it starts `release.yml` again with the job `verify-public-listing` only. This job asserts that the release reached the public releases listing, which the updates of an earlier install depend on and which nothing else fails on. See [Verifying a public release](#verifying-a-public-release).

A published release cannot get new files, so the workflow refuses to build one. Always save a release as a draft first.

Only one matrix entry is active: `macos-latest` / `arm64`. The `macos-latest` / `x64` and `ubuntu-22.04` / `x64` entries are commented out, so a release currently ships two macOS arm64 artifacts and nothing else:

```
Roubo-<version>-arm64.dmg
Roubo-darwin-arm64-<version>.zip
```

[`electron/forge.config.ts`](../electron/forge.config.ts) still configures `deb` and AppImage makers for Linux, but no runner builds them today. Uncomment the matrix rows to ship those platforms.

The `.zip` is the artifact that matters for auto-updates. `update.electronjs.org` only recognises a macOS asset whose filename matches `.*-(mac|darwin|osx).*\.zip$`, and reads the architecture from a `-arm64` or `-universal` segment in that filename. The default `maker-zip` output already satisfies this; renaming the asset would silently break updates.

## How versioning works

The git tag is the single source of truth for the release version. `electron/package.json` on `main` is permanently set to `0.0.0`; do not edit it. When the release workflow runs, it stamps the real version into `electron/package.json` at build time by stripping the `v` prefix from the tag (e.g. tag `v1.2.3` becomes version `1.2.3`). This happens on every matrix runner before `electron-forge make` is called; the change is never committed back.

The tag is also the single source of truth for the commit. It must exist before the workflow starts: the app is built from its commit, and the range of the [notes](#the-release-notes) ends there. So a merge to `main` after the tag is in neither, and it needs no hold on merges. Without the tag the build fails before the checkout.

## The build record

`roubo-build.json` says which build this is. [`scripts/release/stamp-build-record.mjs`](../scripts/release/stamp-build-record.mjs) writes it two times, with one build date:

- Before the packaging, into the app, with the version, the kind (`draft` or `stable`), the build date and the format of the state that the build writes. The app compares this date with the feed.
- After the signature check, as a file of the release. This one also has the address, the size and the SHA-256 of the `.zip`, and the feed job reads it.

An app that is not signed gets no record on its release. No feed then lists the release, and the workflow does not publish a draft build.

## The release notes

A release starts with the list of pull request titles that GitHub generates. After the build, the workflow replaces that list with notes under the headings `New`, `Changed`, `Fixed` and `Needs action`. Each note links its pull requests.

1. **`draft notes`** takes out each pull request that changes only tests, docs or CI, and gives the others to a model. The range of a stable release starts at the last public stable release, and the range of a draft build starts at the last public build of any kind. The summary of this job lists each pull request with no note, each with its reason. The log has the count of the input tokens, and a range with more than 150,000 gets no draft. This job alone [signs in to the Claude API](#the-sign-in-to-the-claude-api).
2. **`check notes`** fails a draft that breaks a rule, and names the rule. Each pull request of the range must be in a note or in the list of those with no note.
3. **`write notes`** writes the body, only while the release is a draft on GitHub. The body ends with a comment that has a digest of its text. When you wrote a body of your own or edited the notes, the job writes nothing, and its log says that it kept an edited body. It does replace the list of titles, also when you removed or changed a title, so edit the body of a stable release only after the run.

When one of these jobs fails, the release keeps its text and the workflow goes on. To get a draft again, run the workflow again for the same tag while the release is a draft. To replace a text that you edited, first clear the body, click **Generate release notes** and save the draft. The release then has the list of titles when the run writes no notes.

Nobody reviews the notes of a draft build, and its page and the app say so. [`scripts/release-notes/instructions.md`](../scripts/release-notes/instructions.md) has the instructions of the model and the version of the model. To see the request without a sign-in and without a call, run `npm ci` and then:

```bash
node scripts/release-notes/collect.mjs --from v1.2.2 --to origin/main --out /tmp/pulls.json
node scripts/release-notes/draft.mjs --input /tmp/pulls.json --request /tmp/request.json
```

## The update feed

Each current install reads `https://updates.roubo.dev/v1/`, a static site on GitHub Pages. [`feed.yml`](../.github/workflows/feed.yml) builds it from the list of releases. Each run builds the whole site again, so a deleted release leaves the feed with the next run. Nobody edits a file of the feed by hand.

These start a run:

- `release.yml` calls it after it publishes a draft build, with that version as the expected one.
- You publish a release.
- You delete a release.
- You start it by hand, with or without an expected version: `gh workflow run feed.yml -f expected_version=v1.2.3`.

An edit of a release, such as of its text or of its pre-release flag, starts no run, so start one by hand after it. One run goes at a time, and each run that waits is kept.

The workflow has two jobs:

1. **`feed`** runs [`scripts/feed/build-feed.mjs`](../scripts/feed/build-feed.mjs) and deploys the site. It lists each published release that has a `roubo-build.json`:

   | File                       | What it holds                                             |
   | -------------------------- | --------------------------------------------------------- |
   | `v1/stable.json`           | The stable releases                                       |
   | `v1/edge.json`             | Each build, so also the draft builds                      |
   | `v1/builds/<version>.json` | What the updater of macOS reads to download one build     |
   | `v1/notes/<version>.json`  | The text of the release, and whether a person reviewed it |

   A build record that is not valid, one whose `name` is not its `version`, or a channel feed of more than 100,000 bytes, fails the job before the deploy, so the public feed stays as it is (see [Old releases](#old-releases)).

2. **`self-check`** runs [`scripts/feed/check-feed.mjs`](../scripts/feed/check-feed.mjs), which reads `stable.json` and `edge.json` with no credential. With an expected version, it fails when `edge.json` does not list it, or when `stable.json` does not list a version with no pre-release part, such as `1.2.3`. It reads again until 8 minutes after the deploy. With no expected version, it fails only when a feed does not load. A publish gives the tag as the expected version only when the release has a build record.

The workflow needs three settings of the repository: GitHub Actions as the source of Pages, the custom domain `updates.roubo.dev`, and an environment `github-pages` that permits the branch `main` and the tags `v*` to deploy. A run that a release event starts has the tag as its ref.

## Packaging dependencies

Before `electron-forge make` runs on each matrix runner, the `make` script inside `electron/package.json` performs a nested `npm install` (`--omit=dev --no-save --package-lock=false --workspaces=false --install-strategy=nested`). This populates `electron/node_modules/` with the production deps that npm workspaces otherwise hoist to the repo root. `electron-packager`'s dependency walker (`flora-colossus`) cannot follow the hoist, so without this step the packaging phase fails with `Failed to locate module "mssql" …`. The install is idempotent, adds 10–30 s per matrix job, and does not modify any tracked files.

## App Bundle Identifier

The bundle ID is set at [`electron/forge.config.ts`](../electron/forge.config.ts) line 30:

```
appBundleId: 'dev.roubo.desktop'
```

The format is reverse-DNS: the organisation domain (`roubo.dev`) reversed to `dev.roubo`, then the app name appended. This value is load-bearing:

- macOS keys user settings (`~/Library/Preferences/dev.roubo.desktop.plist`), keychain entries, TCC permission grants (microphone, full-disk access, etc.), and Launch Services registration to it.
- `codesign` and `notarytool` bind signatures and notarization tickets to it; the Developer ID cert (`APPLE_IDENTITY`) must cover this identifier.
- The updater of macOS installs a build only when its signature matches the one of the app that runs, and that signature names this identifier.

**Do not change it on a shipped app without a migration plan.** A new bundle ID is effectively a new app to macOS and to Apple's notarization service.

### Changing the bundle ID (if ever required)

1. Update `appBundleId` in `electron/forge.config.ts`.
2. Confirm the Developer ID Application cert covers the new identifier. Apple certs are team-scoped (not bundle-ID-scoped), but verify with `security find-identity -v -p codesigning` and do a test sign before releasing.
3. The first post-change release starts a fresh notarization history. Apple treats it as a new app; factor in notarization latency for the initial submission.
4. Existing users' settings (`~/Library/Preferences/<old-id>.plist`), keychain entries, and TCC permission grants will not carry over. Either migrate them on first launch or accept the reset and communicate clearly in release notes.
5. The updater will not bridge installs from the old bundle ID to the new one; users on the old build must manually download the new release. Note this prominently in release notes.
6. Update any URL-scheme, UTI, Sparkle feed URL (if introduced), or analytics identifiers that reference the bundle ID.

## Prerequisites

- Apple Developer Program membership (for signing certificates and notarization)
- Repo admin access (to set GitHub Actions secrets)
- macOS with Keychain Access (to export the `.p12` certificate)

## Draft build from one command

`npm run release:draft` sends the latest code to each user on the edge release channel. It computes the next version, creates the release, and dispatches the build workflow, which does the rest.

```bash
npm run release:draft
```

It bumps the patch version. For another level, use `npm run release:draft -- minor` or `npm run release:draft -- major`.

What it does, in order:

1. Reads the latest published release (the one GitHub marks as `Latest`) and bumps it by the level. Drafts and existing pre-releases are ignored.
2. Fetches `origin/main` and appends a SemVer pre-release identifier (per [spec item 9](https://semver.org/#spec-item-9)) built from that commit's short sha: `-rc.<short-sha>`. For example, a `patch` bump off a `v0.1.2` base at commit `a1b2c3d` becomes `v0.1.3-rc.a1b2c3d`. SemVer refuses a number with a leading zero, so a sha that starts with `0` and has only digits gets more characters, up to its first letter.
3. Creates the GitHub release as `--draft --prerelease` with `--generate-notes`, on a tag that it creates first at the `origin/main` HEAD commit. The tag must exist before the workflow publishes, because GitHub refuses a new tag to the token of a workflow when the commit and `main` differ in a workflow file. The tag always names the latest pushed code regardless of your local checkout, and the build uses the commit of the tag.
4. Dispatches `release.yml` with the matching `tag_name`. The workflow builds and signs the app, drafts its notes, publishes the pre-release, and calls `feed.yml`, whose self-check fails the run when the public edge feed does not list the version.

Flags:

- `--dry-run`: print the resolved base, the computed tag, and the exact `gh` commands, then exit without making any changes. Use this to preview the tag.
- `--no-dispatch`: create the draft release but do not trigger the build workflow. The command prints the `gh workflow run` line to run later.

Requirements:

- An authenticated GitHub CLI. Check with `gh auth status`; run `gh auth login` if needed.

The workflow replaces the list that `--generate-notes` makes with [drafted notes](#the-release-notes). Nobody reviews the notes of a draft build, and the update page marks them `notes not reviewed`.

A draft build is public as soon as its workflow is done. Only an install on the edge release channel gets it: the stable feed does not list it, and `update.electronjs.org` serves no pre-release. Do not turn a draft build into a stable release, because its build record says `draft`. Make a stable release as [Publishing a public release](#publishing-a-public-release) says.

## Checking the install before a release

When a change since the last release touches the updater or Electron, run the install harness before you make the release. It needs a Mac with Apple silicon and a signing identity in your keychain, so no CI job runs it. Run it from the root of the repository, after `npm ci`:

```bash
node electron/scripts/install-harness/run.mjs all
```

It installs a small signed app with the real updater of macOS and the updater code of Roubo, from a feed on your Mac. It does not touch an installed Roubo. Its scenarios are:

- an update with a restart, and an update at a quit that waits for the server
- a build with another signature, and a build with a changed byte, which must not install
- a return to an earlier build, a quit while the target of a return downloads, and a return that does not take place
- a release that you delete while it is ready, or while it downloads, which must not install

A run with several scenarios can use about 2 GB in `electron/out/install-harness`, and that folder stays after the run. Look at the free space of the disk first (`df -h .`), because a full disk looks like a failed install. Delete the folder when you have read the results.

The command ends with the exit code 0 when each scenario has the result `PASS`. It does not cover the window of Roubo, its server, its real state files, the public feed or the notarized app. After the publish, step 6 of the next section checks an update of the real app from the public feed, but with the updater of the previous release. No check installs a return of the real app. Tests cover the steps that take its state files back.

## Publishing a public release

This is the full path for a stable release, which reaches each user.

Do not stop at step 4. A release can be published, correctly signed, and still invisible to an updater; the jobs of step 5 catch that, and it has happened in production (see [Troubleshooting](#troubleshooting-a-published-release-is-not-offered-to-users)).

1. **Create the tag, then a draft release on it.** The tag has the prefix `v`, and names the commit to release. This is the commit that the app is built from:

   ```bash
   git fetch origin main
   gh api repos/davidpoxon/roubo/git/refs -f ref=refs/tags/v1.2.3 -f sha="$(git rev-parse origin/main)"
   ```

   Then create the release with the `gh` CLI. `--verify-tag` stops the command when the tag does not exist:

   ```bash
   gh release create v1.2.3 --verify-tag --draft --title "v1.2.3" --generate-notes
   ```

   Or create it in the GitHub web UI:
   1. Go to the repo on GitHub → **Releases** → **Draft a new release**
   2. Click **Choose a tag** and select the tag from the list. Do not select **Create new tag**: GitHub then creates it at the publish only, and the build fails
   3. Set the release title to match the tag (e.g. `v1.2.3`)
   4. Click **Generate release notes**. The release keeps this list when the workflow cannot draft its [notes](#the-release-notes)
   5. Leave **Set as a pre-release** off. The workflow publishes a pre-release by itself, as a draft build
   6. Click **Save draft**, not **Publish release**. A published release cannot get its files

   A later merge to `main` changes neither the tag, nor the app, nor the range of the notes. One thing still comes from `main`: the workflow itself, as it is when you start it, while the scripts that it runs for the build come from the tag. So when a merge changes `release.yml` before you start it, make the draft again. To release a later commit, [give up the draft](#giving-up-a-draft-release) and do this step again.

2. **Trigger the build manually.** GitHub does not fire `release` events for draft releases, so the workflow must be dispatched:

   ```bash
   gh workflow run release.yml -f tag_name=v1.2.3
   ```

   The workflow validates the tag format, checks out the commit of the tag, stamps `electron/package.json` at build time, then runs the build matrix (one macOS arm64 job today). macOS artifacts are signed and notarized when the Apple secrets are configured. Allow 8–15 minutes for the build; macOS notarization is its slowest step. The three notes jobs follow. Wait for `write notes` to end before you publish, because it writes to a draft only.

   The job checks the app that it built, before the upload. With the signing secrets set, the step `Verify the signature and the notarization of the app` fails the job when a notarize value is not set, when `Roubo.app` is not signed with a Developer ID Application certificate, or when the app has no notarization ticket. The packager turns a failed code signature into a warning, and the build skips the notarization with no message when a notarize value is empty. So the package step can pass with an app that Gatekeeper refuses, and this step stops it before the upload. The check is [`scripts/verify-macos-signature.sh`](../scripts/verify-macos-signature.sh), and you can run it on a downloaded app:

   ```bash
   VERIFY_NOTARIZATION=1 scripts/verify-macos-signature.sh /path/to/Roubo.app
   ```

   With a signing secret absent, the step warns and passes, and the artifact is not signed. So confirm that the run raised no such warning. The annotations of the run show the warnings that the run raised. Do not search the log for the text: each step echoes its own script, so the text is in the log of a signed build too.

   ```bash
   gh run view <run-id>
   ```

3. **Review the draft release.** Confirm that it has both expected macOS arm64 files and `roubo-build.json`, and that the `.zip` filename still matches the pattern in [What the release workflow does](#what-the-release-workflow-does). A release with no `roubo-build.json` is in no feed. Then review its notes, as [Notes of a stable release](#notes-of-a-stable-release) says.

4. **Publish the release.** `update.electronjs.org` serves no draft and no pre-release, and the update feed lists no draft; publishing is what makes the release eligible for users. Via the GitHub UI, open the draft and click **Publish release**. Or via the `gh` CLI:

   ```bash
   gh release edit v1.2.3 --draft=false --latest
   ```

5. **Read the result of the two jobs.** The publish starts `feed.yml` and the job `verify-public-listing`, which read what a user reads. See [Verifying a public release](#verifying-a-public-release).

6. **Check the update on a Mac that has the previous release.** No automated test covers the install itself: `PU-TC-012` in [`electron/src/main-start.test.ts`](../electron/src/main-start.test.ts) runs the updater on a fake Electron. The [install harness](#checking-the-install-before-a-release) runs the real updater, but no CI job can run it, and it installs a small app from a local feed and not Roubo. Use an Apple silicon Mac with the previous public release in `/Applications`. The updater that runs is the one of the previous release, so a change to the updater itself shows only in the check of the release after it.
   1. Wait until the updater of the previous release can find the new version. One that logs to `~/.roubo/logs/updates.log` reads the update feed, which has the version when the job `self-check` passed. An earlier one reads `update.electronjs.org`, which can take about 15 minutes more: see [Verifying a public release](#verifying-a-public-release).
   2. Open Roubo, confirm the old version in **Roubo → About Roubo**, then start a bench and open a terminal in it. Roubo checks for an update when it starts and then each hour, and downloads it with no prompt to quit.
   3. Wait until `updates.log` has a `download` line and then a `ready` line, both with the new version. No dialog must open. An earlier updater has no such log and opens a dialog with **Restart** and **Later**: click **Later**.
   4. Keep working for five minutes. Roubo must not relaunch, and the bench and the terminal must stay up.
   5. Quit with **Roubo → Quit Roubo**. Roubo stops its server, installs the build and starts on it, and `updates.log` has an `apply` line. After an earlier updater, wait a few seconds and open Roubo again. **Roubo → About Roubo** must show the new version.

   When a step differs, file an issue that names `PU-TC-012`, the step, what you expected and what you saw.

7. **Confirm rollout expectations.** Clients poll on the interval set in [`electron/src/updater-controller.ts`](../electron/src/updater-controller.ts) (currently one hour) and only while the app is running, so uptake is gradual. Users who checked for updates before the release went live are not re-prompted until their next poll.

## Giving up a draft release

Delete the draft release, and then its tag. This is for a release that was never published, so the version stays free, and you can use the same tag at another commit. No Mac has its download, because the feed lists no draft release. To withdraw a published release, see [Old releases](#old-releases).

First look for a run that still builds it, whose title has the tag, and cancel that one with `gh run cancel <run-id>`. Then make sure that the release is a draft. The second command must print `true`:

```bash
gh run list --workflow release.yml --event workflow_dispatch --limit 3
gh release view v1.2.3 --json isDraft --jq .isDraft
```

Then delete both:

```bash
gh release delete v1.2.3
gh api -X DELETE repos/davidpoxon/roubo/git/refs/tags/v1.2.3
```

When your checkout has the tag, delete it there too, with `git tag -d v1.2.3`.

Do not leave the tag. A later release of the same version would then be built from its old commit. Never move or delete the tag of a published release.

## Notes of a stable release

The text of a release is its notes. The feed copies it into `v1/notes/<version>.json`, and the update page shows it. For a stable release the copy says that a person reviewed it. So review the [drafted notes](#the-release-notes) while the release is still a draft, because your publish is what marks them.

Wait for `write notes` to end. Then read the list of the pull requests with no note in the summary of the run, and correct the notes in the body. Edit the body on GitHub and save the draft, or use the `gh` CLI:

```bash
gh release view v1.2.3 --json body --jq .body > notes.md
# edit notes.md
gh release edit v1.2.3 --notes-file notes.md
```

When the body still has the list of titles, the log of the job that failed says why. When no job failed, the log of `write notes` says why. Then write the notes yourself:

- Put each note in a list under a heading `New`, `Changed`, `Fixed` or `Needs action`, because the app shows only what is below one of these headings.
- Say what changes for the user, and leave out what changes no behaviour of the app.
- Say under `Needs action` when the user cannot return to an earlier release. That is so when [`schema/state-format.json`](../schema/state-format.json) has a new step with a `oneWay` reason: `git diff v1.2.2 v1.2.3 -- schema/state-format.json`, with the tags of the previous release and of this one, after a `git fetch --tags`.

Roubo gets the notes of a version one time and keeps them. So a change after the publish does not reach an install that already has them. To correct the notes for each other install, edit the release and start the feed again: `gh workflow run feed.yml`.

## Old releases

Each check for an update downloads a channel feed, so the feed job fails when one is more than 100,000 bytes. That is room for about 300 builds, and each draft build adds one to the edge feed. Delete old releases by hand. No tool does it.

```bash
gh release delete v1.2.3-rc.a1b2c3d
```

The deletion starts `feed.yml`, which builds the feed without that build and its notes. No install can then download it, and no user can return to it.

An install that already has the download deletes it at its next check, which comes each hour while Roubo runs, and goes on with the build that the feed offers. So you withdraw a bad release in the same way. This holds for each deleted release, because the feed does not say why one is gone. When a user chose to return to that release, the update page says that Roubo no longer installs it. A deletion does not reach an install that already runs the release. An install that quits before its next check still installs the download, and so does one that runs a version older than this behaviour (#2386).

When an install has state that the deleted build wrote, its recovery window offers the newest build that reads that state, if there is one. So delete old draft builds before stable releases.

When the size limit stopped the feed of a new version, delete releases first. Then run `gh workflow run feed.yml -f expected_version=v1.2.3` with that version, so that `self-check` confirms it.

## Verifying a public release

No check of the public listing or of the feed by hand follows a publish. Two jobs read what a user reads, with no credential, and a job that fails is the signal. The jobs do not install the release, so step 6 of [Publishing a public release](#publishing-a-public-release) stays.

| Job                     | Workflow                                          | What must be true                                                         | Who depends on it                                                            |
| ----------------------- | ------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `self-check`            | [`feed.yml`](../.github/workflows/feed.yml)       | The public update feed lists the new version                              | Each current install                                                         |
| `verify-public-listing` | [`release.yml`](../.github/workflows/release.yml) | The public list of releases has the new tag, first of the stable releases | An install with an earlier updater, which has no `~/.roubo/logs/updates.log` |

A stable release runs both. A draft build runs `self-check` only, inside the run of `release.yml` that published it.

The second job exists because an earlier updater reads `update.electronjs.org`, and that service resolves the latest version from exactly one endpoint:

```
GET https://api.github.com/repos/davidpoxon/roubo/releases?per_page=100
```

It walks that list in order, skips drafts and pre-releases, and takes the **first** release carrying an asset that matches the platform. It never calls `releases/latest`. A release that is missing from this one listing is invisible to each of those installs, even when the release page, the tag, `releases/latest`, and the asset downloads all work. Because the service takes the first match rather than the highest version, a new release that is listed below an older one leaves them on the older build.

The job makes two checks:

1. **The listing.** It polls for two minutes, to absorb ordinary propagation lag, and fails when the tag is missing or not first.
2. **The update service.** It asks whether the service offers an update to the release before. It only warns when the service does not yet, because the service caches its answer for about 15 minutes. To make both checks again, run the job again.

Neither job reads with a token, and do not check the listing with `gh`: an authenticated read can see a release that the public cannot.

```bash
gh run list --workflow release.yml --event release --limit 1
gh run list --workflow feed.yml --event release --limit 1
```

When `verify-public-listing` fails, go to [Troubleshooting](#troubleshooting-a-published-release-is-not-offered-to-users), which has the command that reads the listing as the public does. When `self-check` fails, its log says what the feed lacks. Read the log of the `feed` job of the same run, correct the cause, and run `gh workflow run feed.yml -f expected_version=v1.2.3`.

When the `feed` job itself fails with `Deployment failed, try again later.`, GitHub Pages refused the deploy. Run that job again, and `self-check` follows it: `gh run rerun --job <job-id>`. `gh run view <run-id>` shows the id of the job. In a run of `release.yml`, do not use `--failed`, because it also runs a notes job again that failed.

## Troubleshooting: a published release is not offered to users

**Symptom.** The release page looks correct and the artifacts download, but installs with an earlier updater are never prompted to update. The job `verify-public-listing` fails because the tag is missing from the public listing, while `gh release list` shows it normally.

This has happened in production. Release `v0.2.1` was published, signed, notarized, and reachable via `releases/latest`, its tag, and its asset URLs, yet it was absent from the public `releases` listing for over a day. Users on `v0.2.0` were told they were up to date, and users on older builds were offered `v0.2.0`. Nothing distinguished it from the release before it: same workflow, same draft-then-publish sequence, identical `draft`, `prerelease`, and `target_commitish` fields. It was a GitHub-side indexing inconsistency, where the release record read as published but the public list index behaved as though it were still a draft.

**Diagnosis.** Confirm the split between the authenticated and public views:

```bash
gh api "repos/davidpoxon/roubo/releases?per_page=100" --jq '.[].tag_name'   # shows the tag
curl -s "https://api.github.com/repos/davidpoxon/roubo/releases?per_page=100" | jq -r '.[].tag_name'   # omits it
```

If the first command lists the tag and the second does not, the release record is fine and the listing index is stale.

**Fix.** Toggling the pre-release flag rewrites the listing row and forces a reindex:

```bash
gh release edit v1.2.3 --prerelease
gh release edit v1.2.3 --prerelease=false --latest
```

Then run the failed job again, with `gh run rerun <run-id> --failed`. The tag should appear immediately. The job can still warn about the update service until its cache has the new answer.

Releases report `immutable: true`, which locks published assets but does not block these metadata edits. Marking the release as a pre-release briefly is safe: the updater already ignores it in that state, which is the state it was effectively stuck in anyway.

Last, start the update feed again with the version. A feed run that read the list between the two edits leaves the release out of the stable feed, and the edits start no run:

```bash
gh workflow run feed.yml -f expected_version=v1.2.3
```

Its job `self-check` fails while `stable.json` does not list the release. Then start the feed again.

**If the toggle does not take.** Cut the next patch version and abandon the stuck tag. Do not delete the release to create it again: GitHub permits no new release on the tag of a deleted immutable release.

## Environment Variables

These values must be set in the repo (**Settings → Secrets and variables → Actions**) to produce signed and notarized macOS artifacts. The workflow reads three of them as repository secrets and three as repository variables. Set each one on the tab that the table names: a value on the other tab reaches the build as an empty string.

| Name                          | Tab      | Purpose                                              |
| ----------------------------- | -------- | ---------------------------------------------------- |
| `CSC_LINK`                    | Secret   | Base64-encoded `.p12` certificate for code signing   |
| `CSC_KEY_PASSWORD`            | Secret   | Password for the `.p12` certificate                  |
| `APPLE_IDENTITY`              | Variable | Full `Developer ID Application: …` identity string   |
| `APPLE_ID`                    | Variable | Apple Developer account email used for notarization  |
| `APPLE_APP_SPECIFIC_PASSWORD` | Secret   | App-specific password generated at appleid.apple.com |
| `APPLE_TEAM_ID`               | Variable | 10-character Apple Developer Team ID                 |

Signing (`CSC_LINK` + `CSC_KEY_PASSWORD`) must be enabled for notarization to run; Apple rejects unsigned binaries. When signing secrets are absent, notarization is automatically skipped. When they are set, the three notarize values (`APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`) must be set too: the release job fails on an app that is signed and not notarized.

The workflow also reads four repository variables for the [release notes](#the-release-notes) only. They are ids and not secrets, and no key of the Claude API is stored. Without one of them, each release keeps the list of titles, and the log of the job `draft notes` names the missing variable.

| Name                           | Tab      | Purpose                                                        |
| ------------------------------ | -------- | -------------------------------------------------------------- |
| `ANTHROPIC_FEDERATION_RULE_ID` | Variable | The federation rule that accepts the job, `fdrl_...`           |
| `ANTHROPIC_ORGANIZATION_ID`    | Variable | The organization in the Claude Console, a UUID                 |
| `ANTHROPIC_SERVICE_ACCOUNT_ID` | Variable | The service account that the job acts as, `svac_...`           |
| `ANTHROPIC_WORKSPACE_ID`       | Variable | The workspace that pays for the calls of the job, `wrkspc_...` |

### Provisioning Each Value

#### The sign-in to the Claude API

The job `draft notes` signs in with [workload identity federation](https://platform.claude.com/docs/en/manage-claude/wif-providers/github-actions): GitHub gives the job a short-lived identity token, and the Claude API exchanges it for an access token.

1. On the [Workload identity](https://platform.claude.com/keys/workload-identity) page of the Claude Console, click **Connect workload** and select **GitHub Actions**. This makes the issuer, a service account and a federation rule. Use a service account and a workspace for this workflow alone. Make the service account a member of the workspace, and give the workspace a spend limit.
2. Limit the rule to `main` of this repository. Without this limit, a workflow on another branch can sign in too. The rule must accept only a token with:
   - the audience `https://api.anthropic.com`
   - the claim `repository` with the value `davidpoxon/roubo`
   - the claim `ref` with the value `refs/heads/main`
3. Set the four variables of the table above. The [Organization](https://platform.claude.com/settings/organization) page has the id of the organization.

`npm run release:draft` starts the workflow on `main`. The Claude API refuses a run that you start on another branch. The job `draft notes` then fails, and the release keeps the list of titles. The **History** tab of the Workload identity page gives the reason of a refusal.

The Claude API takes each identity token one time only, so the job gets a new one just before it calls the model. The model that the instructions name is not available to an organization with zero data retention.

#### `APPLE_ID`

Your Apple Developer account email address, the account enrolled in the Apple Developer Program. This is used by `notarytool` to authenticate with Apple's notarization service.

#### `APPLE_TEAM_ID`

The 10-character team identifier assigned to your Apple Developer account.

1. Sign in at [developer.apple.com](https://developer.apple.com/account)
2. Go to **Membership details**
3. Copy the **Team ID** value (e.g. `AB12CD34EF`)

#### `APPLE_APP_SPECIFIC_PASSWORD`

An app-specific password that allows `notarytool` to sign in to your Apple ID without your main password.

1. Sign in at [appleid.apple.com](https://appleid.apple.com)
2. Go to **Sign-In and Security → App-Specific Passwords**
3. Click **+** and generate a new password with a label like `roubo-notarization`
4. Copy the generated password immediately; it is not shown again

If this password is leaked, revoke it from the same page and generate a new one.

#### `APPLE_IDENTITY`

The full identity string for your Developer ID Application certificate (e.g. `Developer ID Application: Acme Inc (AB12CD34EF)`). This is the identity passed to `codesign`.

First, generate a Certificate Signing Request (CSR):

1. Open **Keychain Access** on macOS.
2. **Deselect any certificate first**: in the main list, click an empty area so nothing is highlighted. This is important: if a certificate is selected, the menu item becomes **Request a Certificate … With `<hash>`** and the request will fail with _"The specified item could not be found in the keychain."_
3. From the menu bar: **Keychain Access → Certificate Assistant → Request a Certificate From a Certificate Authority…** (confirm the menu item has no "With …" suffix).
4. Fill in the dialog:
   - **User Email Address**: your Apple Developer account email (the `APPLE_ID` value)
   - **Common Name**: a descriptive name, e.g. `Roubo Developer ID`
   - **CA Email Address**: leave blank
   - **Request is**: select **Saved to disk**
5. Click **Continue** and save the `.certSigningRequest` file somewhere memorable (e.g. `~/Desktop/roubo.certSigningRequest`).
6. Keychain Access creates a matching private key in your **login** keychain; the eventual `.p12` export will use it, so do not delete it.

Then create the certificate using the CSR:

1. Go to [developer.apple.com](https://developer.apple.com/account) → **Certificates, Identifiers & Profiles → Certificates**
2. Click **+** and choose **Developer ID Application**
3. When prompted, upload the `.certSigningRequest` file generated above
4. Download the resulting `.cer` file
5. Double-click the `.cer` to install it into your login keychain

Then find the identity string:

```bash
security find-identity -v -p codesigning
```

Copy the full quoted string next to your Developer ID Application entry.

#### `CSC_LINK` and `CSC_KEY_PASSWORD`

`CSC_LINK` is the base64-encoded `.p12` bundle containing your Developer ID Application certificate and its private key. `CSC_KEY_PASSWORD` is the password you set when exporting it.

1. Open **Keychain Access** on macOS and select the **login** keychain.
2. Click the **My Certificates** tab at the top of the window. This view only lists certificates that have a matching private key in the keychain, which is what enables `.p12` export. If you select the certificate from **All Items** instead, the export dialog will only offer `.cer` (public key only).
3. Select your **Developer ID Application** certificate.
4. Right-click it → **Export** → in the **File Format** dropdown choose **Personal Information Exchange (.p12)** and save the file.
5. Set a strong password when prompted; this becomes `CSC_KEY_PASSWORD`.
6. Base64-encode and copy the file:

   ```bash
   base64 -i /path/to/cert.p12 | pbcopy
   ```

7. Paste the result as `CSC_LINK`.

Delete the `.p12` file from your machine once the secrets are stored.
