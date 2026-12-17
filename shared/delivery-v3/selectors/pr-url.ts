// The URL of the pull request that the button "Merge on GitHub" opens
// (DCB-WU-029, DCB-TC-123).
//
// The record's `pr.url` passes the contract with any scheme and any path, so
// the button opens it only when it has the form
//
//   https://<host>/<owner>/<name>/pull/<number>
//
// with nothing before or after it: no other scheme, no user, no query, no
// fragment and no other path. The host can be any forge host, such as a
// GitHub Enterprise host, with an optional port. Any other value, also an
// empty text or no URL, gives no button.

// A label of a host name: letters, digits and hyphens, with no hyphen at an end.
const HOST_LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
// An owner or a repository name. A name of dots only is a step in a path, not
// a name, so it fails below.
const NAME = "[A-Za-z0-9._-]{1,100}";

const PR_URL_RE = new RegExp(
  `^https://(${HOST_LABEL}(?:\\.${HOST_LABEL})*)(?::([0-9]{1,5}))?/(${NAME})/(${NAME})/pull/([1-9][0-9]{0,9})$`,
  "i",
);

export interface PrUrlParts {
  url: string;
  host: string;
  owner: string;
  name: string;
  number: number;
}

/** The parts of a valid URL of a pull request, or null. */
export function parsePrUrl(url: unknown): PrUrlParts | null {
  if (typeof url !== "string") return null;
  const match = PR_URL_RE.exec(url);
  if (match === null) return null;
  const [, host, port, owner, name, number] = match;
  if (host === undefined || owner === undefined || name === undefined || number === undefined) {
    return null;
  }
  if (/^\.+$/.test(owner) || /^\.+$/.test(name)) return null;
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65_535)) return null;
  return { url, host: host.toLowerCase(), owner, name, number: Number(number) };
}

/** The URL that the button opens, or null when the record gives no valid URL. */
export function mergeUrlOf(url: unknown): string | null {
  return parsePrUrl(url)?.url ?? null;
}
