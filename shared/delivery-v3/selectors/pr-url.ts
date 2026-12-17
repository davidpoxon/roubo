// The URL of the pull request that the button "Merge on GitHub" opens
// (DCB-WU-029, DCB-TC-123).
//
// The record's `pr.url` passes the contract with any scheme, any host and any
// path, so the button opens it only when it has the form
//
//   https://github.com/<owner>/<name>/pull/<number>
//
// with nothing before or after it: no other scheme, no user, no port, no
// query, no fragment and no other path. The forge of the delivery core is
// GitHub, so a URL of another host would send the operator to a site that the
// record names, and it gives no button. Any other value, also an empty text or
// no URL, gives no button too.
//
// The URL that the button opens is not the text of the record: it is the
// fixed origin `https://github.com/` and the owner, the name and the number
// that passed the check.

// An owner or a repository name. A name of dots only is a step in a path, not
// a name, so it fails below.
const NAME = "[A-Za-z0-9._-]{1,100}";

const PR_URL_RE = new RegExp(
  `^https://github\\.com/(${NAME})/(${NAME})/pull/([1-9][0-9]{0,9})$`,
  "i",
);

export interface PrUrlParts {
  // The URL that the button opens, built from the fixed origin and the parts.
  url: string;
  owner: string;
  name: string;
  number: number;
}

/** The parts of a valid URL of a pull request, or null. */
export function parsePrUrl(url: unknown): PrUrlParts | null {
  if (typeof url !== "string") return null;
  const match = PR_URL_RE.exec(url);
  if (match === null) return null;
  const [, owner, name, digits] = match;
  if (owner === undefined || name === undefined || digits === undefined) return null;
  if (/^\.+$/.test(owner) || /^\.+$/.test(name)) return null;
  const number = Number(digits);
  return {
    // The literal origin, not a value of the record, starts the URL.
    url: `https://github.com/${owner}/${name}/pull/${number}`,
    owner,
    name,
    number,
  };
}

/** The URL that the button opens, or null when the record gives no valid URL. */
export function mergeUrlOf(url: unknown): string | null {
  return parsePrUrl(url)?.url ?? null;
}
