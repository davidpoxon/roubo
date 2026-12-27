import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The state directories of the account, below its home directory: the one of
// the released app and the parent of each dev one (server/services/state.ts).
const ACCOUNT_STATE_DIRS = [".roubo", ".roubo-dev"];

/**
 * The home directory of the account that runs the server, or null when the
 * system does not know it. It comes from the user database and not from `HOME`,
 * so a server that was started with a throwaway `HOME` still knows the home
 * that it must not touch.
 */
export function accountHome(): string | null {
  try {
    return os.userInfo().homedir || null;
  } catch {
    return null;
  }
}

// The path with each link of its longest existing part resolved, so that a
// path through a link to the home of the account is seen as below that home.
// The native call also gives the letter case that the file system holds, so a
// second spelling of the home on a file system that ignores case is seen too.
function realPathOf(target: string): string {
  const resolved = path.resolve(target);
  const rest: string[] = [];
  let existing = resolved;
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(existing), ...rest);
    } catch {
      const parent = path.dirname(existing);
      if (parent === existing) return resolved;
      rest.unshift(path.basename(existing));
      existing = parent;
    }
  }
}

function isAtOrBelow(dir: string, target: string): boolean {
  const rel = path.relative(dir, target);
  if (rel === "") return true;
  // A name that only starts with two dots, such as `..x`, is still below.
  const outside = rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
  return !outside;
}

/** What decides whether an e2e run may wipe the state directory of its server. */
export interface StateWipeContext {
  /** `ROUBO_PRODUCTION` is set, so the state directory is the `~/.roubo` of the released app. */
  production: boolean;
  /**
   * `ROUBO_E2E_PACKAGED` is `1`: the run drives the server of the packaged app
   * (HR-TC-053), whose state belongs in `~/.roubo`. A terminal of the released app
   * hands on `ROUBO_PRODUCTION` (#877), but never this one.
   */
  packagedRun: boolean;
  accountHome: string | null;
}

/** The context of this process. */
export function stateWipeContext(): StateWipeContext {
  return {
    production: Boolean(process.env.ROUBO_PRODUCTION),
    packagedRun: process.env.ROUBO_E2E_PACKAGED === "1",
    accountHome: accountHome(),
  };
}

/**
 * Why an e2e run must not wipe this state directory, or null when it may.
 *
 * `/test/__reset` empties `projects.json` and `state.json`, and removes more from
 * the state directory of the server. So it runs only on a directory that an e2e run
 * made for itself: never on a state directory of the account, which a local e2e run
 * used before #1839, and never on a path that is not a dev state directory.
 *
 * With `ROUBO_PRODUCTION` it runs only for the e2e run of the packaged app, which
 * asks for it by name and starts the server with a throwaway home. That run is also
 * refused when the system does not know the home of the account, because nothing
 * then tells the two homes apart.
 */
export function stateWipeRefusal(
  rouboDir: string,
  { production, packagedRun, accountHome: home }: StateWipeContext,
): string | null {
  if (production && !packagedRun) {
    return "the e2e harness refuses to wipe the state directory when ROUBO_PRODUCTION is set";
  }
  if (production && home === null) {
    return "the e2e harness refuses to wipe the state directory of the packaged app when the home directory of the account is not known";
  }
  if (!production && !rouboDir.includes(`${path.sep}.roubo-dev${path.sep}`)) {
    return `the e2e harness refuses to wipe a non-dev roubo dir: ${rouboDir}`;
  }
  if (home !== null) {
    const target = realPathOf(rouboDir);
    // Each state directory is resolved whole, and not only the home above it:
    // the directory itself can be a link, or be on disk in another letter case.
    if (ACCOUNT_STATE_DIRS.some((name) => isAtOrBelow(realPathOf(path.join(home, name)), target))) {
      return `the e2e harness refuses to wipe the state directory of this account: ${rouboDir}. Start the server of an e2e run with a throwaway home directory, as playwright.config.ts does.`;
    }
  }
  return null;
}
