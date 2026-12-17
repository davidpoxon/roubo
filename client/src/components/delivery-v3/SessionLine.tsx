import { useMemo } from "react";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { selectSessionLine } from "@roubo/shared/delivery-v3/selectors/session-line";
import { useViewClock } from "../../hooks/useViewClock";
import StatusIndicator from "../ui/StatusIndicator";

// The line "Main session" of the v3 Delivery tab (DCB-WU-004): the state of
// the host session and its permission mode, each piece of work with its age,
// what the kernel waits for, and the last sign of life of the host (see
// selectors/session-line.ts for the rules). Each state shows as text, so the
// line reads the same with each color set to gray (DCB-TC-021).
//
// The line stays on the `unit` screen too, above the timeline of the unit.
//
// A host that asks for a permission (DCB-FR-054) pulses its dot, as DESIGN.md
// gives for the state "asks": it can do no new work until the operator
// answers in the terminal. Each other state keeps a still dot.
//
// The line counts on from the `now` of the view each second (see
// useViewClock), so a host that stops beating shows as stopped between two
// reads of the view. `countOn` false keeps the `now` of the view.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";

export default function SessionLine({
  view,
  countOn = true,
}: {
  view: DeliveryV3View;
  countOn?: boolean;
}) {
  const now = useViewClock(view.now, countOn);
  const line = useMemo(
    () => selectSessionLine(view.record, view.session, now),
    [view.record, view.session, now],
  );
  return (
    <section
      data-region="main-session"
      data-state={line.state}
      aria-label="Main session"
      className="flex min-w-0 flex-col gap-1 rounded-control border border-border bg-bg-surface px-3 py-2 text-12"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
        <h3 className={EYEBROW}>Main session</h3>
        <StatusIndicator
          tone={line.tone}
          label={line.stateText}
          pulse={line.state === "asks"}
          data-testid="session-state"
        />
        {line.permissionMode !== null && (
          <span data-testid="session-permission-mode" className="font-mono text-text-secondary">
            <span className="sr-only">permission mode </span>
            {line.permissionMode}
          </span>
        )}
        <ul aria-label="Work" className="flex min-w-0 flex-wrap gap-x-3 gap-y-1">
          {line.work.length === 0 ? (
            <li data-testid="session-work-none" className="text-text-secondary">
              no agent runs
            </li>
          ) : (
            line.work.map((work) => (
              <li
                key={work.dispatch}
                data-testid="session-work"
                data-work-unit={work.unit ?? ""}
                data-kind={work.kind}
                className="text-text-body"
              >
                <span className="font-mono">{work.agent}</span>
                {work.kind === "lost" && <span className="text-danger-text"> · lost</span>}
                {work.age !== null && work.since !== null && (
                  <>
                    {" · "}
                    <time dateTime={work.since} className="text-text-secondary">
                      {work.age}
                    </time>
                  </>
                )}
              </li>
            ))
          )}
        </ul>
        <span data-testid="session-seen" data-seen-at={line.seen.at} className="ml-auto">
          <time
            dateTime={line.seen.at}
            className={line.stopped ? "text-danger-text" : "text-text-secondary"}
          >
            {line.seen.text}
          </time>
        </span>
      </div>
      <p data-testid="session-waits" className="min-w-0 break-words text-text-secondary">
        <span className="text-text-body">Kernel waits for </span>
        {line.waitsNothing && <span>nothing</span>}
        {line.yield !== null && <span data-testid="session-yield">{line.yield.text}</span>}
        {line.waits.map((wait, index) => (
          <span key={wait.reason} data-testid="session-wait" data-reason={wait.reason}>
            {index > 0 || line.yield !== null ? "; " : ""}
            <span className="font-mono">{wait.units.join(", ")}</span> {wait.text}
          </span>
        ))}
      </p>
      {line.yield?.warning != null && (
        <p
          role="status"
          data-testid="session-yield-warning"
          className="flex min-w-0 items-start gap-2 text-text-body"
        >
          <StatusIndicator tone="preparing" label="warning" pulse={false} className="shrink-0" />
          <span className="min-w-0 break-words">{line.yield.warning}</span>
        </p>
      )}
    </section>
  );
}
