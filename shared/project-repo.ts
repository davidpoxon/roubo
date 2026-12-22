// The two forms of `project.repo` of `.roubo/roubo.yaml` (DCB-WU-029):
//
//   owner/name                          a repository on https://github.com
//   https://<host>/<owner>/<name>       a repository on the forge at <host>,
//                                       such as a GitHub Enterprise host
//
// A full URL can be longer than that. Subgroups are parts of the name of the
// repository (https://<host>/<group>/<subgroup>/<name>), and the path of a page
// of the repository (such as /tree/main) is dropped. A URL does not say where
// the repository ends, so `repoPartCount` decides it.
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
// An owner, a subgroup or a repository name.
const NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;

const ORIGIN_RE = new RegExp(`^https://(${HOST})$`, "i");
// The host and the path of a full URL, with no query and no fragment.
// `forgeHostOf` checks the host and `repoPartsOf` checks the path.
const FULL_URL_RE = /^https:\/\/([^/]+)\/([^\s?#\\]+)$/i;

// The first part of the path of a page of a repository on a GitHub host, after
// `<owner>/<name>`. A third part that is none of these is part of the name of
// the repository.
const PAGE_WORDS = new Set([
  "actions",
  "activity",
  "archive",
  "blame",
  "blob",
  "branches",
  "commit",
  "commits",
  "compare",
  "deployments",
  "discussions",
  "edit",
  "find",
  "forks",
  "graphs",
  "issues",
  "labels",
  "milestone",
  "milestones",
  "network",
  "new",
  "packages",
  "projects",
  "pull",
  "pulls",
  "pulse",
  "raw",
  "releases",
  "security",
  "settings",
  "stargazers",
  "tags",
  "tree",
  "upload",
  "watchers",
  "wiki",
]);

/** What the schema says of a `project.repo` that it refuses. */
export const PROJECT_REPO_FORMS =
  "Must be owner/name or a full URL https://<host>/<owner>/<name>. A full URL can also have subgroups before the name or the path of a page after it, but no user, query or fragment";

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

// github.com as the host of a URL, also with `www.` or a port.
const GITHUB_COM_RE = /^(?:www\.)?github\.com(?::[0-9]+)?$/;

/**
 * How many parts at the start of the path of a full URL name the repository.
 * On github.com it is always two. On another host, "/-/" ends the name (as in
 * the URL of a GitLab page), then a page word in the third place does, and
 * with neither of them the whole path is the name.
 */
function repoPartCount(host: string, parts: string[]): number {
  if (GITHUB_COM_RE.test(host)) return 2;
  const separator = parts.indexOf("-", 2);
  if (separator !== -1) return separator;
  return PAGE_WORDS.has(parts[2] ?? "") ? 2 : parts.length;
}

/** The parts of the repository in the path of a full URL, or null. */
function repoPartsOf(host: string, path: string): string[] | null {
  const parts = path.replace(/\/$/, "").split("/");
  if (parts.length < 2 || parts.some((part) => part === "" || isDots(part))) return null;
  const repo = parts.slice(0, repoPartCount(host, parts));
  const name = (repo.pop() ?? "").replace(/(.)\.git$/i, "$1");
  repo.push(name);
  return isDots(name) || !repo.every((part) => NAME_RE.test(part)) ? null : repo;
}

/** The origin and the repository of a full URL, or null for any other value. */
function parseFullUrl(value: string): { origin: string; slug: string } | null {
  const [, rawHost = "", path = ""] = FULL_URL_RE.exec(value) ?? [];
  const host = forgeHostOf(`https://${rawHost}`);
  if (host === null) return null;
  const parts = repoPartsOf(host, path);
  return parts === null ? null : { origin: `https://${host}`, slug: parts.join("/") };
}

export interface ProjectRepo {
  // The forge origin, `https://<host>` with no slash at the end.
  origin: string;
  // `owner/name`, with each subgroup between the two, or null when the value
  // names no repository.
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
  return parseFullUrl(value) ?? { origin: DEFAULT_FORGE_ORIGIN, slug: value };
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
 * Whether a `project.repo` can name a repository: `owner/name`, also with
 * subgroups between the two, or the full URL of a repository. A value that a
 * user has not finished, such as `owner` or `owner/`, cannot.
 * `repoSlugOf` is no such check: it gives a value in neither form as its own
 * slug.
 */
export function namesARepository(repo: string | null | undefined): boolean {
  const parts = repoSlugOf(repo)?.split("/") ?? [];
  return parts.length >= 2 && parts.every((part) => NAME_RE.test(part) && !isDots(part));
}

/**
 * Why a `project.repo` that starts with `https://` is no full URL of a
 * repository, or null.
 * Any other value is read as `owner/name`, as before the full URL form.
 */
export function projectRepoProblem(repo: string): string | null {
  const value = repo.trim();
  if (!/^https:\/\//i.test(value)) return null;
  return parseFullUrl(value) === null ? PROJECT_REPO_FORMS : null;
}
