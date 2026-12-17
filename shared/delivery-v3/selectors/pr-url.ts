// The URL of the pull request that the button "Merge on GitHub" opens
// (DCB-WU-029, DCB-TC-123).
//
// The forge origin of the project comes from `project.repo` of
// `.roubo/roubo.yaml`, not from the record (see ../../project-repo.ts):
// `https://<host>` of a full URL, else https://github.com. The record's
// `pr.url` passes the contract with any scheme, any host and any path, so the
// button opens it only when it has the form
//
//   <forge origin>/<owner>/<name>/pull/<number>
//
// with nothing before or after it: no other scheme or host, no user, no
// query, no fragment and no other path. Any other value, also an empty text
// or no URL, gives no button.
//
// The URL that the button opens is not the text of the record: it is built
// from `https://`, the host of the forge origin and the owner, the name and
// the number that passed the check, and the URL parser checks it once more.

import { DEFAULT_FORGE_ORIGIN, forgeHostOf } from "../../project-repo";

// An owner or a repository name. A name of dots only is a step in a path, not
// a name, so it fails below.
const NAME = "[A-Za-z0-9._-]{1,100}";

const PR_PATH_RE = new RegExp(`^(${NAME})/(${NAME})/pull/([1-9][0-9]{0,9})$`);

export interface PrUrlParts {
  // The URL that the button opens, built from the forge origin and the parts.
  url: string;
  owner: string;
  name: string;
  number: number;
}

/** True for a name of dots only, which is a step in a path and not a name. */
function isDots(part: string): boolean {
  return /^\.+$/.test(part);
}

/**
 * The parts of a valid URL of a pull request on the forge at `origin`, or
 * null. An origin that is not `https://<host>[:port]` gives null for each URL.
 */
export function parsePrUrl(url: unknown, origin: string = DEFAULT_FORGE_ORIGIN): PrUrlParts | null {
  if (typeof url !== "string") return null;
  const host = forgeHostOf(origin);
  if (host === null) return null;
  const prefix = `https://${host}/`;
  if (url.slice(0, prefix.length).toLowerCase() !== prefix) return null;
  const match = PR_PATH_RE.exec(url.slice(prefix.length));
  if (match === null) return null;
  const [, owner, name, digits] = match;
  if (owner === undefined || name === undefined || digits === undefined) return null;
  if (isDots(owner) || isDots(name)) return null;
  const number = Number(digits);

  // The URL parser must read the built URL as this host and this path, with
  // no user, query or fragment.
  const isValidPrHref = (href: string): boolean => {
    let parsed: URL;
    try {
      parsed = new URL(href);
    } catch {
      return false;
    }
    return (
      parsed.protocol === "https:" &&
      parsed.host === host.replace(/:443$/, "") &&
      parsed.username === "" &&
      parsed.password === "" &&
      parsed.search === "" &&
      parsed.hash === "" &&
      parsed.pathname === `/${owner}/${name}/pull/${number}`
    );
  };
  const href = `https://${host}/${owner}/${name}/pull/${number}`;
  return isValidPrHref(href) ? { url: href, owner, name, number } : null;
}

/**
 * The URL that the button opens for a `pr.url` on the forge at `origin`, or
 * null when the record gives no valid URL.
 */
export function mergeUrlOf(url: unknown, origin: string = DEFAULT_FORGE_ORIGIN): string | null {
  return parsePrUrl(url, origin)?.url ?? null;
}
