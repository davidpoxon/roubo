import { safeLinkUrl } from "@roubo/shared/delivery-v3/view";

// The link of a PR of the record (DCB-WU-004). The record's `url` passes the
// contract with any scheme, so the link opens only an http or https URL (see
// safeLinkUrl). Any other URL shows the PR by its number as plain text.

export default function PrLink({
  number,
  url,
  label = `#${number}`,
}: {
  number: number;
  url: string | null;
  label?: string;
}) {
  const href = url === null ? null : safeLinkUrl(url);
  if (href === null) return <span data-testid="pr-no-link">PR #{number}</span>;
  return (
    <a href={href} target="_blank" rel="noreferrer" className="text-accent-text underline">
      {label}
    </a>
  );
}
