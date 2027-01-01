import { useState } from "react";
import { Button as AriaButton } from "react-aria-components";
import type { Note, NoteBand, NoteLink } from "../../lib/release-notes";
import Callout from "../ui/Callout";
import { focusRing } from "../ui/focus-ring";
import StatusIndicator from "../ui/StatusIndicator";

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

function NoteText({ note: { content, pulls } }: { note: Note }) {
  return (
    <>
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
    </>
  );
}

function NoteList({
  notes,
  labelledBy,
  className = "list-disc pl-4 text-14 marker:text-text-secondary",
}: {
  notes: Note[];
  labelledBy: string;
  className?: string;
}) {
  return (
    <ul
      aria-labelledby={labelledBy}
      className={`flex max-w-[75ch] flex-col gap-2 text-text-body ${className}`}
    >
      {notes.map((note, index) => (
        <li key={index} className="[overflow-wrap:anywhere]">
          <NoteText note={note} />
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

/** What the panel says while Roubo gets the notes. */
export function NotesLoading({ version }: { version: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <StatusIndicator tone="preparing" label="loading" />
      <p className="min-w-0 break-words text-13 text-text-secondary">
        Roubo gets the notes of {version}.
      </p>
    </div>
  );
}

/** What the panel says for a release whose notes Roubo does not have. */
export function NotesMissing({ noun }: { noun: string }) {
  return (
    <p className="text-13 text-text-secondary">
      The notes of this {noun} are not on this Mac yet. Roubo gets them at the next check with a
      network.
    </p>
  );
}

/**
 * What the panel shows for a text that nobody drafted: the titles of the pull requests, else
 * its paragraphs, else that the release has no notes.
 */
export function UndraftedNotes({
  titles,
  paragraphs,
  noun,
  id,
}: {
  titles: Note[];
  paragraphs: Note[];
  noun: string;
  id: string;
}) {
  if (titles.length > 0) {
    return (
      <div className="flex flex-col gap-2">
        <p id={id} className="text-13 text-text-secondary">
          Roubo has no drafted notes for this {noun}. These are the titles of its pull requests.
        </p>
        <NoteList notes={titles} labelledBy={id} className="font-mono text-12" />
      </div>
    );
  }
  if (paragraphs.length === 0) {
    return <p className="text-13 text-text-secondary">This {noun} has no notes.</p>;
  }
  return (
    <div className="flex max-w-[75ch] flex-col gap-2 text-14 text-text-body">
      {paragraphs.map((note, index) => (
        <p key={index} className="[overflow-wrap:anywhere]">
          <NoteText note={note} />
        </p>
      ))}
    </div>
  );
}
