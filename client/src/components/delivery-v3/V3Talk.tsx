import { useId, useState } from "react";
import type { DeliveryV3Control, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { controlAvailability } from "@roubo/shared/delivery-v3/selectors/controls";
import { phaseLabel } from "@roubo/shared/delivery-v3/view";
import {
  TALK_PENDING_TEXT,
  decisionName,
  selectTalk,
  threadMessageRequest,
  type SentMessage,
  type TalkEntry,
} from "@roubo/shared/delivery-v3/selectors/decisions";
import { useV3Control } from "../../hooks/useV3Control";
import Button from "../ui/Button";
import { FIELD_ERROR_CLASS, INPUT_CLASS } from "../ui/styles";
import { RAIL_PANEL, RAIL_PANEL_BODY, RAIL_PANEL_HEADER } from "./panel-classes";

// The talk with the host session of a delivery of contract 3 (DCB-WU-010),
// after the Discussion thread of DESIGN.md. It shows the `thread` of the
// record, oldest first: the operator's messages on the card ground, the
// agent's replies on the inset ground, each with its author, its time and the
// decision it is about. A message goes to the kernel as a `thread.message`
// whose target is the decision the talk is about, or null for the delivery.
// The field says that a message arrives at the next yield. Until the kernel
// handles it, the message shows as sent under the thread; a refused one shows
// the reason.
//
// `target` comes from the Discuss action of a decision card, and the talk
// names that decision above the field. An empty message sends no control. In
// a phase that takes no message, the field is off and the talk says so. With `region`, the talk is a region of the screen
// of its own (the `talk` beside the cards of the `decisions` screen); in the
// rail it is a part of the `rail` region.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";

/** The time of an entry to the minute, as `09:41`, in the time zone of the bench. */
function timeText(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at;
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

export default function V3Talk({
  record,
  controls,
  projectId,
  benchId,
  target = null,
  onClearTarget,
  region = false,
}: {
  record: Pick<DeliveryV3Record, "phase" | "thread" | "decisions" | "controls">;
  controls: readonly DeliveryV3Control[];
  projectId: string;
  benchId: number;
  // The decision the next message is about, or null for the delivery.
  target?: string | null;
  onClearTarget?: (() => void) | undefined;
  region?: boolean;
}) {
  const titleId = useId();
  const fieldId = useId();
  const noteId = useId();
  const errorId = useId();
  const { send, sending, error, setError, sent } = useV3Control(projectId, benchId);
  const [text, setText] = useState("");
  // The messages that the bench sent, kept by the tab, so a refused one still
  // shows in the talk of the other screen.
  const own: SentMessage[] = sent.flatMap((control) =>
    control.request.kind === "thread.message" && typeof control.request.data.text === "string"
      ? [{ seq: control.seq, text: control.request.data.text, target: control.request.target }]
      : [],
  );

  const entries = selectTalk(record, controls, own);
  const availability = controlAvailability(record.phase, "thread.message");
  const about = target === null ? undefined : record.decisions.find((entry) => entry.id === target);
  const aboutName = about === undefined ? (target ?? "") : decisionName(about);

  async function submit() {
    const built = threadMessageRequest(text, target);
    if (!built.ok) {
      setError(built.error);
      return;
    }
    const seq = await send(built.request);
    if (seq === null) return;
    setText("");
  }

  return (
    <section
      data-region={region ? "talk" : undefined}
      data-testid="v3-talk"
      aria-labelledby={titleId}
      className={RAIL_PANEL}
    >
      <header className={RAIL_PANEL_HEADER}>
        <h3 id={titleId} className={`flex flex-wrap items-baseline gap-x-2 ${EYEBROW}`}>
          Talk{" "}
          <span className="font-sans text-12 font-normal normal-case tracking-normal">
            with the host session
          </span>
        </h3>
      </header>
      <div className={RAIL_PANEL_BODY}>
        {entries.length === 0 ? (
          <p className="text-13 text-text-secondary">No message yet.</p>
        ) : (
          <ol aria-label="Messages" className="flex min-w-0 flex-col gap-2">
            {entries.map((entry) => (
              <TalkMessage key={entry.key} entry={entry} />
            ))}
          </ol>
        )}
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {target !== null && (
            <p
              data-testid="talk-target"
              className="min-w-0 break-words text-12 text-text-secondary"
            >
              About {aboutName}
            </p>
          )}
          <textarea
            id={fieldId}
            data-testid="talk-text"
            rows={2}
            value={text}
            disabled={!availability.available}
            aria-label={target === null ? "Message" : `Message about ${aboutName}`}
            aria-describedby={error !== null ? `${noteId} ${errorId}` : noteId}
            placeholder="Write to the agent"
            onChange={(event) => setText(event.target.value)}
            className={INPUT_CLASS}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p id={noteId} data-testid="talk-note" className="min-w-0 text-11 text-text-secondary">
              {availability.available
                ? "Arrives at the next yield"
                : `The delivery is ${phaseLabel(record.phase)}. It takes no message.`}
            </p>
            <span className="flex flex-wrap items-center gap-2">
              {target !== null && onClearTarget !== undefined && (
                <Button size="sm" data-testid="talk-clear-target" onPress={onClearTarget}>
                  Ask about the delivery
                </Button>
              )}
              <Button
                type="submit"
                size="sm"
                data-testid="talk-send"
                isDisabled={sending || !availability.available}
              >
                Send
              </Button>
            </span>
          </div>
          {error !== null && (
            <p id={errorId} role="alert" data-testid="talk-error" className={FIELD_ERROR_CLASS}>
              {error}
            </p>
          )}
        </form>
      </div>
    </section>
  );
}

function TalkMessage({ entry }: { entry: TalkEntry }) {
  const reply = entry.from === "agent";
  return (
    <li
      data-testid="talk-entry"
      data-from={entry.from}
      data-state={entry.state}
      data-decision={entry.decision?.id ?? ""}
      className={`flex min-w-0 flex-col gap-0.5 rounded-control border border-border px-2 py-1.5 ${reply ? "bg-bg-base" : "bg-bg-surface"}`}
    >
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 font-mono text-11 text-text-secondary">
        <span className="font-medium">{reply ? "agent" : "you"}</span>
        {entry.at !== null && <time dateTime={entry.at}>{timeText(entry.at)}</time>}
      </span>
      {entry.decision !== null && (
        <span data-testid="talk-entry-decision" className="break-words text-12 text-text-secondary">
          about {entry.decision.name}
        </span>
      )}
      <p className="whitespace-pre-wrap break-words text-13 text-text-body">{entry.text}</p>
      {entry.state === "sent" && (
        <p data-testid="talk-entry-pending" className="text-12 text-text-secondary">
          {TALK_PENDING_TEXT}
        </p>
      )}
      {entry.state === "refused" && (
        <p data-testid="talk-entry-refused" className="text-12 text-danger-text">
          The kernel refused the message: {entry.reason}
        </p>
      )}
    </li>
  );
}
