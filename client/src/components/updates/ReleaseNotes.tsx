import { useState } from "react";
import { Button as AriaButton } from "react-aria-components";
import type { Note, NoteBand, NoteLink } from "../../lib/release-notes";
import Callout from "../ui/Callout";
import { focusRing } from "../ui/focus-ring";

/** A note with more pull requests than this shows them on demand (PU-FR-061). */
const MOST_OPEN_LINKS = 5;

/** The new window of a link is the browser of the user: the desktop app opens none itself. */
function NoteAnchor({ link, className }: { link: NoteLink; className: string }) {
  return (
    <a
      href={link.url}
      target="_blank"
      rel="noopener noreferrer"
      className={`rounded-chip hover:text-accent-text hover:underline ${focusRing} ${className}`}
    >
      {link.label}
    </a>
  );
}

function PullRequests({ pulls }: { pulls: NoteLink[] }) {
  const isFoldable = pulls.length > MOST_OPEN_LINKS;
  const [isOpen, setIsOpen] = useState(!isFoldable);
  return (
    <>
      {isFoldable && (
        <AriaButton
          aria-expanded={isOpen}
          onPress={() => setIsOpen(!isOpen)}
          className={`ml-1.5 rounded-chip px-1 text-11 text-text-secondary transition-colors data-[hovered]:bg-bg-hover data-[pressed]:bg-bg-pressed ${focusRing}`}
        >
          {pulls.length} pull requests
        </AriaButton>
      )}
      {isOpen && pulls.length > 0 && (
        <span className="ml-1.5 inline-flex flex-wrap gap-x-1.5 gap-y-0.5">
          {pulls.map((link) => (
            <NoteAnchor
              key={link.url}
              link={link}
              className="font-mono text-11 text-text-secondary"
            />
          ))}
        </span>
      )}
    </>
  );
}

function NoteList({ notes, labelledBy }: { notes: Note[]; labelledBy: string }) {
  return (
    <ul
      aria-labelledby={labelledBy}
      className="flex max-w-[75ch] list-disc flex-col gap-2 pl-4 text-14 text-text-body marker:text-text-secondary"
    >
      {notes.map(({ content, pulls }, index) => (
        <li key={index} className="[overflow-wrap:anywhere]">
          <span>
            {content.map((part, position) =>
              typeof part === "string" ? (
                part
              ) : (
                <NoteAnchor key={position} link={part} className="underline" />
              ),
            )}
          </span>
          <PullRequests pulls={pulls} />
        </li>
      ))}
    </ul>
  );
}

const Count = ({ notes }: { notes: Note[] }) => (
  <span className="text-12 font-normal text-text-secondary">{notes.length}</span>
);

/** What the user must do for a release. It scrolls by itself, so that the notes keep their place. */
export function NeedsAction({ band, id }: { band: NoteBand; id: string }) {
  return (
    <Callout
      variant="neutral"
      className="max-h-36 overflow-y-auto"
      title={
        <span id={id}>
          {band.kind} <Count notes={band.notes} />
        </span>
      }
    >
      <NoteList notes={band.notes} labelledBy={id} />
    </Callout>
  );
}

/** One band for each kind: its name and its count, and its notes beside them. */
export default function ReleaseNotes({ bands, id }: { bands: NoteBand[]; id: string }) {
  return (
    <div className="flex flex-col divide-y divide-border">
      {bands.map(({ kind, notes }) => (
        <section
          key={kind}
          className="grid grid-cols-[7rem_minmax(0,1fr)] gap-4 py-4 first:pt-0 last:pb-0"
        >
          <h4
            id={`${id}-${kind}`}
            className="flex items-baseline gap-1.5 text-13 font-semibold text-text-primary"
          >
            {kind} <Count notes={notes} />
          </h4>
          <NoteList notes={notes} labelledBy={`${id}-${kind}`} />
        </section>
      ))}
    </div>
  );
}
