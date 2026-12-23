#!/usr/bin/env node
// DependencyPinGuard. This repo pins every third-party dependency to an exact
// version, with no `^` or `~` ranges. Until now nothing enforced that, and the
// gap was not theoretical: Dependabot bumps write the new version into the
// workspace's `package.json` as an exact pin but record it in
// `package-lock.json` with a caret. Four such drifts (`electron`,
// `express-rate-limit`, `@codemirror/lang-markdown`, `@codemirror/view`)
// merged green before anyone noticed, because every gate in `pr-check.yml`
// runs `npm ci`, and `npm ci` accepts a lock whose recorded range merely
// SATISFIES the manifest rather than matching it.
//
// The drift also hides itself. A plain `npm install` (which the documented
// bench setup runs) silently rewrites those carets back to exact, so the
// working tree looks clean locally while the committed lock is still drifted.
// A guard that reads the two files and compares them is the only thing that
// sees it.
//
// The cause was npm's default `save-prefix`: Dependabot regenerates the lock
// with `npm install <dep>@<version>`, which records `^<version>`. `.npmrc` now
// sets `save-exact=true`, so the lock records the exact version. This guard
// stays as the backstop for any path that still writes a range.
//
// Four rules:
//
//   1. Unpinned spec. A dependency spec in any first-party `package.json`
//      (root or workspace) that is not an exact `x.y.z`, directly or through
//      an `npm:<name>@x.y.z` alias. This is the "no `^`
//      ranges" rule in CLAUDE.md, enforced at its source.
//
//   2. Lock drift. The lockfile's record of a first-party spec disagrees with
//      the `package.json` it mirrors, in either direction: a differing spec, a
//      dependency the lock omits, or one the lock carries that the manifest
//      dropped. This is the Dependabot defect above.
//
//   3. Lockstep override skew. A root override on a package from a family
//      that releases in lockstep (`@electron-forge/*`) carries a different
//      version from the family's declared pins. Dependabot moves the pins and
//      never the override.
//
//   4. Direct override skew. A top-level root override on a package that a
//      first-party manifest also pins directly carries a different version
//      from that pin. The override wins, so the declared pin is a dead letter
//      until the next lock regeneration records it and `npm ci` then refuses
//      the lock. #1452 moved the client's `react` pins and left the `react`
//      override behind; #1481 then failed `npm ci` on that skew.
//
// Rules 1 and 2 skip the repo's OWN workspace packages (`@roubo/shared`,
// `@roubo/plugin-sdk`). Those are linked, not resolved from the registry, so
// they are declared as `*` or `file:./shared` by design and can carry no
// meaningful version pin. The exempt set is derived by reading each
// workspace's `name`, so it tracks the workspaces list and never needs
// hand-maintaining.
//
// Reading the committed JSON files is the whole check, so this guard needs
// no install and no network. It rides in the existing `lint` job rather than
// paying for a job of its own.
//
// Run with: npm run lint:dep-pins

import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Each folder with a lockfile of its own: the repository, and the mutation tool
// (docs/testing.md).
const INSTALLS = ["", "scripts/mutation/"];

const DEP_KINDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

// An exact version: `1.2.3`, or a prerelease such as `1.2.3-rc.1`. Anything
// else (`^1.2.3`, `~1.2.3`, `>=1.2.3`, `1.x`, `*`, a git or file URL) is a
// range or an alternate protocol, and is not an exact pin.
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

// An npm alias (`npm:<name>@<version>`) swaps in a different package, as an
// override can. It is a pin when its version part is exact:
// `npm:@scope/pkg@1.2.3` passes, `npm:@scope/pkg@^1.2.3` and a bare
// `npm:pkg` do not.
const NPM_ALIAS = /^npm:((?:@[^/@]+\/)?[^/@]+)@(.+)$/;

// Package families that publish every member at one version. An override on a
// member must match the version the workspaces declare for the family (rule 3).
const LOCKSTEP_FAMILIES = ["@electron-forge/"];

/**
 * Whether a spec pins exactly one version, directly or through an npm alias.
 *
 * @param {string} spec
 * @returns {boolean}
 */
function isExactPin(spec) {
  const alias = NPM_ALIAS.exec(spec);
  return EXACT_VERSION.test(alias ? alias[2] : spec);
}

/**
 * The lockfile key mirroring a workspace's manifest. The root manifest is
 * recorded under the empty string; a workspace under its own path.
 *
 * @param {string} workspace - repo-relative workspace path, or "" for root.
 * @returns {string}
 */
function lockKeyFor(workspace) {
  return workspace;
}

/**
 * Human-readable label for a manifest, for use in findings.
 *
 * @param {string} workspace
 * @returns {string}
 */
function manifestPathFor(workspace) {
  return workspace ? `${workspace}/package.json` : "package.json";
}

/**
 * Compare every first-party manifest against the lockfile's record of it.
 *
 * Pure over its inputs so the test can drive it with in-memory fixtures.
 *
 * @param {object} lock - parsed package-lock.json.
 * @param {Record<string, object>} manifests - workspace path (or "" for root)
 *   to that workspace's parsed package.json. Must include "".
 * @returns {{ file: string, dependency: string, kind: string, reason: string }[]}
 */
export function scanPins(lock, manifests) {
  const findings = [];

  // The repo's own workspace packages, derived from the manifests themselves.
  // These are linked rather than fetched, so no version pin applies to them.
  const ownPackages = new Set(
    Object.entries(manifests)
      .filter(([workspace]) => workspace !== "")
      .map(([, manifest]) => manifest.name)
      .filter(Boolean),
  );

  for (const [workspace, manifest] of Object.entries(manifests)) {
    const file = manifestPathFor(workspace);
    const lockEntry = lock.packages?.[lockKeyFor(workspace)];

    if (!lockEntry) {
      findings.push({
        file,
        dependency: "*",
        kind: "*",
        reason:
          "the lockfile has no record of this workspace. Run `npm install` and " +
          "commit the regenerated package-lock.json.",
      });
      continue;
    }

    for (const kind of DEP_KINDS) {
      const declared = manifest[kind] ?? {};
      const locked = lockEntry[kind] ?? {};

      for (const [dependency, spec] of Object.entries(declared)) {
        if (ownPackages.has(dependency)) continue;

        // Rule 1: the manifest itself must carry an exact pin.
        if (!isExactPin(spec)) {
          findings.push({
            file,
            dependency,
            kind,
            reason:
              `spec '${spec}' is not an exact version. This repo pins every ` +
              "third-party dependency exactly, with no `^` or `~` ranges.",
          });
        }

        // Rule 2: the lockfile must record that same spec verbatim.
        const lockedSpec = locked[dependency];
        if (lockedSpec === undefined) {
          findings.push({
            file,
            dependency,
            kind,
            reason:
              `declared as '${spec}' but absent from the lockfile's ${kind} for ` +
              "this workspace. Run `npm install` and commit the regenerated " +
              "package-lock.json.",
          });
        } else if (lockedSpec !== spec) {
          findings.push({
            file,
            dependency,
            kind,
            reason:
              `declared as '${spec}' but the lockfile records '${lockedSpec}'. ` +
              "A lock that merely SATISFIES the manifest still passes `npm ci`, " +
              "so this drift is invisible to every other gate. Run `npm install` " +
              "and commit the regenerated package-lock.json.",
          });
        }
      }

      // Rule 2, other direction: a dependency the lock still carries after the
      // manifest dropped it.
      for (const dependency of Object.keys(locked)) {
        if (ownPackages.has(dependency)) continue;
        if (dependency in declared) continue;
        findings.push({
          file,
          dependency,
          kind,
          reason:
            `recorded in the lockfile's ${kind} but no longer declared here. ` +
            "Run `npm install` and commit the regenerated package-lock.json.",
        });
      }
    }
  }

  // Rule 1 again, over the root `overrides` block. An override is a pin like
  // any other: it forces one version past every declared range, so a range
  // here would let the forced version drift silently. The lockfile does not
  // mirror `overrides`, so only the exact-pin rule applies.
  walkOverrides(manifests[""]?.overrides ?? {}, [], (path, dependency, spec) => {
    if (isExactPin(spec)) return;
    findings.push({
      file: "package.json",
      dependency,
      kind: path.length > 0 ? `overrides.${path.join(".")}` : "overrides",
      reason:
        `override '${spec}' is not an exact version. An override is a pin like ` +
        "any other, and a range here defeats the point of overriding.",
    });
  });

  // Rule 3: an override on a package from a lockstep family must carry the
  // version the workspaces declare for that family. Dependabot bumps the
  // declared pins but never edits `overrides`, so without this the override
  // keeps forcing the old version under the new one and nothing flags it.
  walkOverrides(manifests[""]?.overrides ?? {}, [], (path, dependency, spec) => {
    // npm's self-override form (`{ name: { ".": "1.2.3" } }`) keys the
    // version as ".", so the package is the enclosing override name.
    const overridden = dependency === "." ? (path.at(-1) ?? "") : dependency;
    const family = LOCKSTEP_FAMILIES.find((prefix) => overridden.startsWith(prefix));
    if (!family) return;
    for (const [workspace, manifest] of Object.entries(manifests)) {
      for (const kind of DEP_KINDS) {
        for (const [declared, declaredSpec] of Object.entries(manifest[kind] ?? {})) {
          if (!declared.startsWith(family) || declaredSpec === spec) continue;
          findings.push({
            file: "package.json",
            dependency,
            kind: path.length > 0 ? `overrides.${path.join(".")}` : "overrides",
            reason:
              `override '${spec}' differs from '${declared}@${declaredSpec}' in ` +
              `${manifestPathFor(workspace)}. ${family}* packages release in ` +
              "lockstep, so bump the override in the same commit as the pins.",
          });
          return;
        }
      }
    }
  });

  // Rule 4: a top-level override on a package a workspace pins directly must
  // carry that pin. A nested override applies only beneath its parent, so it
  // can legitimately differ and is left alone. So is a key with a version
  // selector: deciding whether its range covers the pin needs a semver
  // library, and this guard runs on the committed JSON alone. Lockstep
  // families are rule 3's, so one stale override never reports twice.
  walkOverrides(manifests[""]?.overrides ?? {}, [], (path, dependency, spec) => {
    const selfForm = dependency === "." && path.length === 1;
    if (path.length > 0 && !selfForm) return;
    const overridden = selfForm ? path[0] : dependency;
    if (hasVersionSelector(overridden)) return;
    if (ownPackages.has(overridden)) return;
    if (LOCKSTEP_FAMILIES.some((prefix) => overridden.startsWith(prefix))) return;
    for (const [workspace, manifest] of Object.entries(manifests)) {
      for (const kind of DEP_KINDS) {
        const declaredSpec = manifest[kind]?.[overridden];
        if (declaredSpec === undefined || declaredSpec === spec) continue;
        findings.push({
          file: "package.json",
          dependency,
          kind: path.length > 0 ? `overrides.${path.join(".")}` : "overrides",
          reason:
            `override '${spec}' differs from '${overridden}@${declaredSpec}' in ` +
            `${manifestPathFor(workspace)}. The override wins, so the declared pin ` +
            "never installs. Bump the override in the same commit as the pin.",
        });
        return;
      }
    }
  });

  return findings;
}

/**
 * Whether an override key carries a version selector (`react@18`,
 * `@scope/pkg@^1`). npm applies such an override only to specs that
 * intersect the selector, so it may legitimately differ from a direct pin
 * outside that range.
 *
 * @param {string} key
 * @returns {boolean}
 */
function hasVersionSelector(key) {
  return key.lastIndexOf("@") > 0;
}

/**
 * Visit every leaf spec in an `overrides` block. npm allows an override to be
 * either a version string or a nested object scoping further overrides, so
 * recurse rather than assuming the flat shape the repo happens to use today.
 *
 * @param {object} overrides
 * @param {string[]} path - enclosing override names, outermost first.
 * @param {(path: string[], dependency: string, spec: string) => void} visit
 */
function walkOverrides(overrides, path, visit) {
  for (const [dependency, value] of Object.entries(overrides)) {
    if (typeof value === "string") {
      visit(path, dependency, value);
    } else if (value && typeof value === "object") {
      walkOverrides(value, [...path, dependency], visit);
    }
  }
}

/**
 * Read the root manifest, every workspace manifest, and the lockfile.
 *
 * @param {(f: string) => string} readFn
 * @returns {{ lock: object, manifests: Record<string, object> }}
 */
export function loadTree(readFn) {
  const root = JSON.parse(readFn("package.json"));
  const manifests = { "": root };
  for (const workspace of root.workspaces ?? []) {
    manifests[workspace] = JSON.parse(readFn(`${workspace}/package.json`));
  }
  return { lock: JSON.parse(readFn("package-lock.json")), manifests };
}

// Only run the CLI when invoked directly, not when imported by the test.
if (import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const findings = INSTALLS.flatMap((folder) => {
    const { lock, manifests } = loadTree((f) => readFileSync(`${folder}${f}`, "utf8"));
    return scanPins(lock, manifests).map((v) => ({ ...v, file: `${folder}${v.file}` }));
  });

  if (findings.length > 0) {
    console.error(
      `Found ${findings.length} dependency-pin violation(s). Every third-party ` +
        "dependency is pinned to an exact version, and package-lock.json must " +
        "record each spec verbatim.\n",
    );
    for (const v of findings) {
      console.error(`  ${v.file}: ${v.kind}.${v.dependency}`);
      console.error(`    -> ${v.reason}`);
    }
    process.exit(1);
  }

  console.log("No dependency-pin violations found (every spec is exact and matches the lockfile).");
}
