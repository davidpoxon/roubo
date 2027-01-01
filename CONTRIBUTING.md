# Contributing to Roubo

Thanks for your interest in contributing to Roubo. This document covers how to
report issues, set up your development environment, and submit changes.

## Code of conduct

Be respectful. Engage with the work, not the person. Disagreements about
direction are normal; treat them as a way to find the better answer, not a
contest to win.

## Reporting issues

Before opening an issue, search existing issues to avoid duplicates. When
filing a new issue, include:

- What you were trying to do.
- What happened instead.
- Your environment (OS, Node.js version, Roubo version).
- Reproduction steps, if possible.

For security issues, do not open a public issue. Email <security@roubo.dev>
directly.

## Suggesting changes

Open an issue describing the change you'd like to make before starting
significant work. This avoids the situation where a PR arrives that
doesn't fit Roubo's direction and has to be turned away after you've
already done the work.

Small fixes (typos, obvious bugs, documentation polish) don't need a
prior issue. Just open the PR.

## Development setup

See [docs/development.md](docs/development.md) for setup, build, and
dev-server instructions. See [docs/architecture.md](docs/architecture.md)
for how Roubo is put together. [docs/development.md](docs/development.md)
also carries the working conventions enforced in review; [CLAUDE.md](CLAUDE.md)
holds the CI gates and repo gotchas that are not visible from the code.
Before opening a PR:

```bash
npm run lint
npm run format:check
npm run typecheck
npm test
```

These match what CI runs. Failing any of them locally means CI will fail
too.

## Changing the shape of a state file

Roubo keeps its state in files that an older build can have written, and a
user can return to an older build. So each change to the shape of a covered
state file ships with a numbered step that changes the files on disk. The
covered files are in
[shared/state-model/covered-files.ts](shared/state-model/covered-files.ts),
each with its zod schema. An added optional field is a change too.
`npm run lint:state-format` fails when the shape changed and no new step
names the file.

1. **Change the schema** of the file, and its fixture in
   `shared/state-model/__fixtures__/`, which holds the file as the new build
   writes it.
2. **Add the step** in `shared/state-steps/step-<n>.ts`, where `<n>` is the
   next number, and put it at the end of `STEPS` in
   [registry.ts](shared/state-steps/registry.ts).
   [step.ts](shared/state-steps/step.ts) describes each field:
   - `to` is the number of the step, and `title` says what it changes. The
     user reads the title when the step fails.
   - `root` is `roubo` for `~/.roubo`, or `userData` for the data folder of
     the desktop app.
   - `touches` names each file or folder that the step reads or changes, by
     its path below the root.
   - `up` takes a map from the path of each file that `touches` names to its
     parsed content, and returns the map after the change. It is a pure
     function: it does not read or write a file, and it does not change its
     input. Return the files that it does not change too, because a file that
     is not in the result is removed. A user can have edited a file by hand, so
     leave content of a form that you do not expect as it is.
3. **Add the way back, or say why there is none.** Give the step one of these:
   - A `down`, the pure function that gives the older shape back, with
     `drops`: one text for each thing that the user loses in a return, or an
     empty list. The user reads each text after "loses", so write it like
     `the saved layout of each bench window`, with no file name and no field
     name.
   - A `oneWay` reason, when no `down` is possible. No user can then return to
     a build from before the step, so prefer a `down`.
4. **Add a fixture** `shared/state-steps/__fixtures__/step-<n>-<what it shows>.json`
   with the state before the step: `files` is a record from the path of each
   file to its content. The tests run the `up` and then the `down` on it and
   expect the same content back. When a loss makes that impossible, `dropped`
   lists the place of each lost field, and `drops` must name the loss. A
   one-way step needs a fixture too. Test the rules of a larger `up` in
   `step-<n>.test.ts`.
5. **Write the ledger**: run `npm run generate:state-format`, and commit
   `schema/state-format.json` and the files in `schema/state-format/` with the
   step.
6. **Check it**: run `npm run lint:state-format` and
   `npx vitest run shared/`. The guard compares your branch with the commit
   where it left `origin/main`, so first bring the branch up to date with the
   `main` of this repository. In a fork, update the `main` of the fork too,
   and then run `git fetch origin`.

A step that is on `main` never changes, because users already ran it. To
correct one, add another step. Until your step is on `main`, you can change
it. When another pull request takes its number first, give yours the next one.

## Brand and vocabulary

Roubo uses a specific vocabulary: bench, project, component, tool,
jig, workspace. UI text, error messages, and
user-facing documentation must use these terms. See
[docs/brand.md](docs/brand.md) for the full guide. Contributions that
introduce competing vocabulary will be asked to align before merging.

## Developer Certificate of Origin (DCO)

Every commit in a pull request must be signed off under the [Developer
Certificate of Origin](https://developercertificate.org/) (DCO). This is a
lightweight declaration that you wrote the change, or have the right to
contribute it under Roubo's licence (Apache 2.0). The full text is below.

The DCO is enforced automatically. A pull request with any unsigned
commits will be blocked from merging until every commit is signed off.

When you run `npm install` in your clone, Roubo configures a local
`commit-msg` git hook that rejects commits missing a `Signed-off-by:`
line matching the commit's author email. If a commit is rejected, re-commit
with `git commit -s` or amend with `git commit --amend --signoff`. The
hook is the same check the PR-time workflow runs, just earlier.

### How to sign off

Add the `-s` flag to your commit command. Git will append a
`Signed-off-by:` line to the commit message using your configured name and
email:

```bash
git commit -s -m "Brief description of the change"
```

The line looks like:

```
Signed-off-by: Your Name <you@example.com>
```

If you commit through an IDE or tool that doesn't surface the `-s` flag,
the equivalent is to append a `Signed-off-by:` line to the commit message
yourself, matching the email on the commit. The git CLI does this for you
when you pass `-s`.

### Maintainer setup (one-time)

The DCO workflow is the gate, but it only matters if GitHub treats it as
required. On the `main` branch protection rule, add `DCO sign-off` (the
job name in `.github/workflows/dco.yml`) to the list of required status
checks. Without this, the check can go red and a maintainer can still
click merge; with it, the merge button stays disabled until every commit
is signed off.

### Bot exemption

Two bots are exempt from the per-commit sign-off requirement: Dependabot,
and `poxon-agent[bot]`, the maintainer's GitHub App, which authors commits
and pull requests for the maintainer to review. The DCO is an attestation
of human authorship; a bot cannot meaningfully attest to that. For an
app-authored pull request the maintainer gives that attestation when
merging it: the squash commit ends with the maintainer's `Signed-off-by:`
line. The allowlist of exempt author emails lives in
[.github/workflows/dco-reusable.yml](.github/workflows/dco-reusable.yml),
and the local hook in `scripts/git-hooks/commit-msg` carries the same list.
A change to one list goes with the same change to the other.

### If you forgot to sign off

The DCO check on your pull request will fail with the specific commits
that are missing sign-off. Fix it with one of the following.

**For the most recent commit only:**

```bash
git commit --amend --no-edit --signoff
git push --force-with-lease
```

**For multiple commits in the pull request:**

```bash
git rebase --signoff origin/main
git push --force-with-lease
```

Replace `origin/main` with whatever the base branch of your pull request
is, if different.

Force-pushing to a pull request branch is expected and safe. It
re-triggers CI and the DCO check.

### Full DCO text

```
Developer Certificate of Origin
Version 1.1

Copyright (C) 2004, 2006 The Linux Foundation and its contributors.

Everyone is permitted to copy and distribute verbatim copies of this
license document, but changing it is not allowed.


Developer's Certificate of Origin 1.1

By making a contribution to this project, I certify that:

(a) The contribution was created in whole or in part by me and I
    have the right to submit it under the open source license
    indicated in the file; or

(b) The contribution is based upon previous work that, to the best
    of my knowledge, is covered under an appropriate open source
    license and I have the right under that license to submit that
    work with modifications, whether created in whole or in part
    by me, under the same open source license (unless I am
    permitted to submit under a different license), as indicated
    in the file; or

(c) The contribution was provided directly to me by some other
    person who certified (a), (b) or (c) and I have not modified
    it.

(d) I understand and agree that this project and the contribution
    are public and that a record of the contribution (including all
    personal information I submit with it, including my sign-off) is
    maintained indefinitely and may be redistributed consistent with
    this project and the open source license(s) involved.
```

## Pull request process

1. Fork the repository and create a feature branch from `main`.
2. Make your changes, with tests where applicable. Roubo's CI enforces
   80% coverage on lines, functions, branches, and statements.
3. Sign off each commit (see DCO above).
4. Run the local checks listed under [Development setup](#development-setup).
5. Open a pull request against `main`. Fill in the PR template.
6. Address review feedback. Force-pushes to update the PR branch are
   expected.
7. A maintainer will merge once CI passes and the change has been
   approved.

Commits and PR bodies credit no AI coding agent. Do not add a
`Co-Authored-By:` trailer that credits an AI coding agent, or a
"Generated with ..." attribution footer. The `no-ai-coauthorship` check
fails the PR if any commit in the range, or the PR body, carries one.
The denylist is in `scripts/check-ai-coauthorship.mjs`.

If you use the Cursor CLI, turn off its attribution before you commit.
Otherwise it adds `Co-authored-by: Cursor <cursoragent@cursor.com>` to
each commit, and the check rejects it. Set both of these to `false` in
`~/.cursor/cli-config.json`:

```json
{
  "attribution": {
    "attributeCommitsToAgent": false,
    "attributePRsToAgent": false
  }
}
```

Roubo never writes that global file, so only you can change it.

Roubo follows a "main is always green" policy: every commit on `main`
must pass CI. PRs are merged via squash by default, with the PR title as
the squash commit message.

## Licensing of contributions

By submitting a contribution, you agree that it is licensed under the
[Apache License, Version 2.0](LICENSE), the same licence that covers
Roubo's existing source. You retain copyright in your contribution. The
DCO sign-off is your assertion that you have the right to make this
licensing grant.

The name "Roubo" and the Roubo logomark are trademarks and are governed
by [TRADEMARK.md](TRADEMARK.md), not by the Apache 2.0 licence.

## Questions

For anything not covered here, open an issue or email
<contributing@roubo.dev>.
