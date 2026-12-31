import type { DeliveryV3Activity } from "@roubo/shared/delivery-v3/activity";
import { selectAgentNow, type AgentWork } from "@roubo/shared/delivery-v3/selectors/agent-work";
import { durationText } from "@roubo/shared/delivery-v3/selectors/session-line";
import { STATUS_DOT_CLASSES } from "../ui/styles";

// What one agent does, for the card of its place in the panel "Agents" and for
// the layer of its unit on the stack board. Both cards draw these lines, so they
// always say the same (DCB-FR-080). From the top:
//
//   - the role with its model and its effort, in one line with the full text in its
//     `title`, and how long the agent has run;
//   - what it does, `Writes the code, round 1 of 3`, with a dot that pulses
//     while the agent works;
//   - what it does right now, `Runs the tests`, with the time that counts up;
//   - the start of its last message, at most two lines, with the full text in
//     its `title`.
//
// The last two show only while the activity tells them (see selectAgentNow).
// They change every few seconds, so they are no live region: a screen reader
// reads them when the operator goes there.

export default function AgentWorkLines({
  work,
  activity,
  now,
}: {
  work: AgentWork;
  activity: DeliveryV3Activity | null;
  now: string;
}) {
  const current = selectAgentNow(work, activity, now);
  const setting = work.setting === null ? work.role : `${work.role} · ${work.setting}`;
  return (
    <span
      data-testid="agent-work"
      data-works={work.works}
      className="flex min-w-0 flex-col gap-0.5 text-12"
    >
      <span className="flex min-w-0 items-baseline gap-2 text-text-secondary">
        <span data-testid="agent-setting" title={setting} className="min-w-0 truncate">
          {setting}
        </span>
        {work.since !== null && (
          <time dateTime={work.since} className="ml-auto shrink-0 font-mono text-11">
            {durationText(work.since, now)}
          </time>
        )}
      </span>
      <span className="flex min-w-0 items-baseline gap-1.5 text-text-body">
        <span
          aria-hidden="true"
          className={`inline-block h-2 w-2 shrink-0 rounded-full ${
            work.works
              ? `${STATUS_DOT_CLASSES.active} animate-status-pulse`
              : STATUS_DOT_CLASSES.idle
          }`}
        />
        <span data-testid="agent-does" className="min-w-0 break-words">
          {work.does}
        </span>
      </span>
      {current !== null && (
        <span data-testid="agent-now" className="flex min-w-0 flex-col gap-0.5 pl-3.5">
          <span className="min-w-0 break-words text-text-primary">
            {current.text} ·{" "}
            <time dateTime={current.since} className="text-text-secondary">
              {current.age}
            </time>
          </span>
          {current.said !== null && (
            <span
              data-testid="agent-said"
              title={current.said}
              className="line-clamp-2 break-words text-text-secondary"
            >
              {current.said}
            </span>
          )}
        </span>
      )}
    </span>
  );
}
