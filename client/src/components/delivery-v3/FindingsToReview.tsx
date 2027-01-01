import { useId, useRef, useState } from "react";
import {
  findingsToReview,
  type FindingToReview,
} from "@roubo/shared/delivery-v3/selectors/adjustments";
import type { V3ControlEntry } from "@roubo/shared/delivery-v3/selectors/lifecycle";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { useV3Control, useV3ControlEntries } from "../../hooks/useV3Control";
import Button from "../ui/Button";
import { focusRing } from "../ui/focus-ring";
import FindingControls from "./FindingControls";
import { COUNT, EYEBROW, RAIL_PANEL, RAIL_PANEL_BODY, RAIL_PANEL_HEADER } from "./panel-classes";

// The panel "Findings to review" of the rail (#2326): each finding of an agent that
// is a notice, so nobody decided on it. The panel is not there when none waits. The
// ones that need a person stand first, with what the agent recommends and why, then
// the higher severity, then the newer one (see findingsToReview).
//
// A line has the severity, the title and the place. A press on it opens the whole
// text. Its buttons promote the finding or leave it, and the kernel then takes the
// line out of the list. The list shows a few lines, and one button shows the rest, so
// it stays short. It stands under "Decided for you", so it moves no decision down.

// How many lines the list shows before "Show all".
const SHORT_LIST = 3;

type Control = ReturnType<typeof useV3Control>;
// The last send of a control of one finding.
type Send = Pick<Control, "sending" | "error">;
const NOT_SENT: Send = { sending: false, error: null };

export default function FindingsToReview({
  view,
  projectId,
  benchId,
}: {
  view: Pick<DeliveryV3View, "record" | "controls" | "history">;
  projectId: string;
  benchId: number;
}) {
  const titleId = useId();
  const { record } = view;
  const { send, sent } = useV3Control(projectId, benchId);
  const controls = useV3ControlEntries(view, sent);
  const [allShown, setAllShown] = useState(false);
  // The panel holds the send of each finding by its id, because a newer finding or
  // "Show fewer" can take a line out of the short list. The line then comes back with
  // its failure, and with its buttons off while the send runs.
  const [sends, setSends] = useState<Readonly<Record<string, Send>>>({});
  const note = (finding: string, state: Send) =>
    setSends((current) => ({ ...current, [finding]: state }));
  const controlOf = (finding: string): Pick<Control, "send" | keyof Send> => ({
    ...(sends[finding] ?? NOT_SENT),
    send: async (request) => {
      let error: string | null = null;
      note(finding, { sending: true, error });
      const seq = await send(request, (_code, message) => {
        error = message;
      });
      note(finding, { sending: false, error });
      return seq;
    },
  });
  const findings = findingsToReview(record);
  if (findings.length === 0) return null;
  const listed = allShown ? findings : findings.slice(0, SHORT_LIST);
  return (
    <section aria-labelledby={titleId} data-testid="v3-rail-findings" className={RAIL_PANEL}>
      <header className={RAIL_PANEL_HEADER}>
        <h3 id={titleId} className={`flex items-center gap-2 ${EYEBROW}`}>
          Findings to review{" "}
          <span data-testid="v3-rail-findings-count" className={COUNT}>
            {findings.length}
          </span>
        </h3>
      </header>
      <div className={RAIL_PANEL_BODY}>
        <ul aria-label="Findings to review" className="flex flex-col gap-3">
          {listed.map((finding) => (
            <Finding
              key={finding.id}
              finding={finding}
              record={record}
              control={controlOf(finding.id)}
              controls={controls}
            />
          ))}
        </ul>
        {findings.length > SHORT_LIST && (
          <div>
            <Button
              size="sm"
              aria-expanded={allShown}
              onPress={() => setAllShown((shown) => !shown)}
            >
              {allShown ? "Show fewer" : `Show all ${findings.length}`}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}

function Finding({
  finding,
  record,
  control,
  controls,
}: {
  finding: FindingToReview;
  record: DeliveryV3View["record"];
  control: Pick<Control, "send" | keyof Send>;
  controls: readonly V3ControlEntry[];
}) {
  const textId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const [isOpen, setOpen] = useState(false);
  const { needsPerson } = finding;
  return (
    <li
      data-testid="v3-rail-finding"
      data-adjustment={finding.id}
      className="flex min-w-0 flex-col gap-1.5"
    >
      <button
        ref={toggleRef}
        type="button"
        aria-expanded={isOpen}
        aria-controls={isOpen ? textId : undefined}
        onClick={() => setOpen((open) => !open)}
        className={`flex w-full min-w-0 flex-col items-start gap-1 rounded-sm text-left hover:bg-bg-hover ${focusRing}`}
      >
        <span className="flex max-w-full min-w-0 items-baseline gap-2">
          {finding.severity !== null && <Severity name={finding.severity} />}{" "}
          {finding.place !== null && (
            <span
              className={`min-w-0 font-mono text-11 text-text-secondary ${isOpen ? "break-all" : "truncate"}`}
            >
              {finding.place}
            </span>
          )}
        </span>{" "}
        <span
          className={`min-w-0 max-w-full break-words text-13 font-medium text-text-primary ${isOpen ? "" : "line-clamp-2"}`}
        >
          {finding.title}
        </span>
      </button>
      {isOpen && (
        <p id={textId} className="min-w-0 whitespace-pre-wrap break-words text-12 text-text-body">
          {finding.text ?? "The record has no text for this finding."}
        </p>
      )}
      {needsPerson !== null && (
        <div
          data-testid="v3-rail-finding-action"
          className="flex min-w-0 flex-col gap-0.5 border-l-2 border-accent pl-2 text-12"
        >
          <p className="min-w-0 break-words text-text-primary">
            <span className="font-medium">Needs a person:</span> {needsPerson.action}
          </p>
          {needsPerson.reason !== null && (
            <p className="min-w-0 break-words text-text-secondary">{needsPerson.reason}</p>
          )}
        </div>
      )}
      <FindingControls
        finding={finding.id}
        title={finding.title}
        record={record}
        control={control}
        controls={controls}
        fallbackRef={toggleRef}
      />
    </li>
  );
}

/** The severity of a finding in words. */
export function Severity({ name }: { name: string }) {
  return (
    <span className="shrink-0 rounded-sm bg-bg-hover px-1.5 py-px text-11 text-text-body">
      {name}
    </span>
  );
}
