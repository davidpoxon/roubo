// The two forms of `project.repo` of `.roubo/roubo.yaml` (DCB-WU-029):
//
//   owner/name                          a repository on https://github.com
//   https://<host>/<owner>/<name>       a repository on the forge at <host>,
//                                       such as a GitHub Enterprise host
//
// The forge origin of a project is `https://<host>` of a full URL, and
// https://github.com for `owner/name` or no repo. Each reader that needs
// `owner/name` takes it from here, so a project with a full URL keeps its
// sources, its issue links and its set-up.

/** The forge origin of a project whose `project.repo` is `owner/name` or absent. */
export const DEFAULT_FORGE_ORIGIN = "https://github.com";

// A host name of labels, with an optional port. A label has letters, digits
// and hyphens, with no hyphen at an end.
const HOST =
  "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::[0-9]{1,5})?";
// An owner or a repository name.
const NAME = "[A-Za-z0-9._-]{1,100}";

const ORIGIN_RE = new RegExp(`^https://(${HOST})$`, "i");
const FULL_URL_RE = new RegExp(`^https://(${HOST})/(${NAME})/(${NAME}?)(?:\\.git)?/?$`, "i");

/** True for a name of dots only, which is a step in a path and not a name. */
function isDots(part: string): boolean {
  return /^\.+$/.test(part);
}

/** The host of a forge origin `https://<host>[:port]`, in lower case, or null. */
export function forgeHostOf(origin: string): string | null {
  const host = ORIGIN_RE.exec(origin)?.[1];
  if (host === undefined) return null;
  const port = host.split(":")[1];
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65_535)) return null;
  return host.toLowerCase();
}

export interface ProjectRepo {
  // The forge origin, `https://<host>` with no slash at the end.
  origin: string;
  // `owner/name`, or null when the value names no repository.
  slug: string | null;
}

/**
 * The forge origin and the `owner/name` of a `project.repo`. A value in
 * neither form keeps the origin https://github.com and gives the value as
 * its own slug, as Roubo read it before the full URL form.
 */
export function parseProjectRepo(repo: string | null | undefined): ProjectRepo {
  const value = repo?.trim() ?? "";
  if (value === "") return { origin: DEFAULT_FORGE_ORIGIN, slug: null };
  const full = FULL_URL_RE.exec(value);
  if (full !== null) {
    const [, host = "", owner = "", name = ""] = full;
    const checked = forgeHostOf(`https://${host}`);
    if (checked !== null && !isDots(owner) && !isDots(name)) {
      return { origin: `https://${checked}`, slug: `${owner}/${name}` };
    }
  }
  return { origin: DEFAULT_FORGE_ORIGIN, slug: value };
}

/** The forge origin of a project from its `project.repo`. */
export function forgeOriginOf(repo: string | null | undefined): string {
  return parseProjectRepo(repo).origin;
}

/** The `owner/name` of a project from its `project.repo`, or null with no repo. */
export function repoSlugOf(repo: string | null | undefined): string | null {
  return parseProjectRepo(repo).slug;
}

/**
 * Why a `project.repo` that starts with `https://` is no full URL of a
 * repository, or null. A full URL must be `https://<host>/<owner>/<name>`.
 * Any other value is read as `owner/name`, as before the full URL form.
 */
export function projectRepoProblem(repo: string): string | null {
  const value = repo.trim();
  if (!/^https:\/\//i.test(value)) return null;
  const full = FULL_URL_RE.exec(value);
  const [, host = "", owner = "", name = ""] = full ?? [];
  const valid =
    full !== null && forgeHostOf(`https://${host}`) !== null && !isDots(owner) && !isDots(name);
  return valid ? null : "A full URL must be https://<host>/<owner>/<name>";
}
