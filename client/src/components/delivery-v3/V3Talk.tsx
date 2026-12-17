import { useId, useState } from "react";
import type { DeliveryV3Control, DeliveryV3Record } from "@roubo/shared/delivery-v3/contract";
import { controlAvailability } from "@roubo/shared/delivery-v3/selectors/controls";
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
import { FIELD_ERROR_CLASS, FIELD_LABEL_CLASS, INPUT_CLASS } from "../ui/styles";

// The talk with the agent of a delivery of contract 3 (DCB-WU-010), after the
// Discussion thread of DESIGN.md. It shows the `thread` of the record, oldest
// first: the operator's messages on the card ground, the agent's replies on
// the inset ground, each with its author, its time and the decision it is
// about. A message goes to the kernel as a `thread.message` whose target is
// the decision the talk is about, or null for the delivery. Until the kernel
// handles it, the message shows as sent under the thread, and the talk says
// that it arrives at the next yield; a refused one shows the reason.
//
// `target` comes from the Discuss action of a decision card. An empty
// message sends no control. With `region`, the talk is a region of the screen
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
      className="flex min-w-0 flex-col gap-2"
    >
      <h3 id={titleId} className={EYEBROW}>
        Talk with the agent
      </h3>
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
        <label htmlFor={fieldId} className={FIELD_LABEL_CLASS}>
          {target === null
            ? "Message about the delivery"
            : `Message about ${about === undefined ? target : decisionName(about)}`}
        </label>
        <textarea
          id={fieldId}
          data-testid="talk-text"
          rows={2}
          value={text}
          disabled={!availability.available}
          aria-describedby={error !== null ? errorId : undefined}
          onChange={(event) => setText(event.target.value)}
          className={INPUT_CLASS}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            data-testid="talk-send"
            isDisabled={sending || !availability.available}
          >
            Send
          </Button>
          {target !== null && onClearTarget !== undefined && (
            <Button data-testid="talk-clear-target" onPress={onClearTarget}>
              Ask about the delivery
            </Button>
          )}
        </div>
        {!availability.available && (
          <p className="text-12 text-text-secondary">{availability.reason}</p>
        )}
        {error !== null && (
          <p id={errorId} role="alert" data-testid="talk-error" className={FIELD_ERROR_CLASS}>
            {error}
          </p>
        )}
      </form>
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
