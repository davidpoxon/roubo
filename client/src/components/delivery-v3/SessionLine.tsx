import { useMemo } from "react";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import { selectHost } from "@roubo/shared/delivery-v3/selectors/host";
import {
  selectSessionLine,
  type SessionLineModel,
} from "@roubo/shared/delivery-v3/selectors/session-line";
import { useViewClock } from "../../hooks/useViewClock";
import Button from "../ui/Button";
import { STATUS_DOT_CLASSES } from "../ui/styles";

// The line "Main session" of the v3 Delivery tab (DCB-WU-004), one line: the
// permission mode of each agent, the state of the host session as a sentence,
// one chip for each piece of work with its unit, its role and its age, what
// the state means and what the kernel waits for, the last sign of life of the
// host, and the action that the bench has for the host (see
// selectors/session-line.ts for the rules). Each state shows as text, so the
// line reads the same with each color set to gray (DCB-TC-021).
//
// The note and the waits of the kernel stay on one line: a long text is cut
// at the width of the line and keeps its full text in the `title` of the
// line. On a narrow tab the parts wrap under each other.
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
//
// The line offers what the bench can do for the host (DCB-WU-011, see
// selectors/host.ts): the terminal of a live session in Roubo, or the relaunch
// of a stopped host in place of the terminal. A host outside Roubo shows as
// such, with no terminal and no relaunch, and so does a host whose session in
// Roubo ended while its beats are still fresh. The error of a relaunch shows here
// while the strip, which shows it otherwise, is not on the tab.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";

export default function SessionLine({
  view,
  countOn = true,
  onOpenTerminal,
  onRelaunch,
  isRelaunching = false,
  relaunchError = null,
}: {
  view: DeliveryV3View;
  countOn?: boolean;
  // Opens the terminal of the session of the bench.
  onOpenTerminal?: (() => void) | undefined;
  // Starts the host again (see useHostRelaunch).
  onRelaunch?: (() => void) | undefined;
  isRelaunching?: boolean;
  // The error of the last relaunch, when no other region of the tab shows it.
  relaunchError?: string | null;
}) {
  const now = useViewClock(view.now, countOn);
  const line = useMemo(
    () => selectSessionLine(view.record, view.session, now),
    [view.record, view.session, now],
  );
  const host = selectHost(view.record, view.session, now);
  const waits = line.showsWaits ? waitsText(line) : null;
  // The warning of a long yield is the note of the long state: the state says
  // how long, and the full text of the warning is the `title` of the note. In
  // another state the warning has a line of its own.
  const yieldWarning = line.state === "long" ? (line.yield?.warning ?? null) : null;
  return (
    <section
      data-region="main-session"
      data-state={line.state}
      data-host={host.place}
      aria-label="Main session"
      className="flex min-w-0 flex-col gap-1 rounded-control border border-border bg-bg-surface px-3 py-1.5 text-12"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className={EYEBROW}>Main session</h3>
        {line.permissionMode !== null && (
          <span
            data-testid="session-permission-mode"
            title="Permission mode of each agent"
            className="shrink-0 rounded-sm bg-bg-hover px-1.5 py-px text-11 text-text-body"
          >
            <span className="sr-only">permission mode </span>
            {line.permissionMode}
          </span>
        )}
        <span data-testid="session-state" className="flex shrink-0 items-center gap-1.5">
          <span
            aria-hidden="true"
            className={`inline-block h-2 w-2 shrink-0 rounded-full ${STATUS_DOT_CLASSES[line.tone]} ${
              line.state === "asks" ? "animate-status-pulse" : ""
            }`}
          />
          <span className="font-medium text-text-primary">{line.stateText}</span>
        </span>
        {line.work.length > 0 && (
          <ul aria-label="Work" className="flex min-w-0 flex-wrap gap-x-2 gap-y-1">
            {line.work.map((work) => (
              <li
                key={work.dispatch}
                data-testid="session-work"
                data-work-unit={work.unit ?? ""}
                data-kind={work.kind}
                title={work.agent}
                className="inline-flex items-center gap-1.5 rounded-sm border border-border-strong bg-bg-surface px-2 py-px text-11 text-text-body"
              >
                {work.unit !== null && (
                  <span className="font-mono">
                    {work.gate && <span className="font-sans">gate </span>}
                    {work.unit}
                  </span>
                )}{" "}
                <span>{work.role ?? "agent"}</span>{" "}
                {work.kind === "lost" && <span className="text-danger-text">lost </span>}
                {work.waits && <span>waits </span>}
                {work.age !== null && work.since !== null && (
                  <time dateTime={work.since} className="text-text-secondary">
                    {work.age}
                  </time>
                )}
              </li>
            ))}
          </ul>
        )}
        <p
          data-testid="session-note"
          title={[line.note, waits].filter(Boolean).join(". ")}
          className="min-w-0 flex-1 basis-40 truncate text-text-secondary"
        >
          {line.note !== null && (
            <span
              role={line.state === "long" ? "status" : undefined}
              title={yieldWarning ?? undefined}
              data-testid={
                yieldWarning !== null
                  ? "session-yield-warning"
                  : line.state === "long"
                    ? "session-long-warning"
                    : "session-state-note"
              }
              className={line.state === "long" ? "text-text-body" : undefined}
            >
              {line.state === "long" && <span className="sr-only">warning </span>}
              {line.note}
            </span>
          )}
          {waits !== null && (
            <span data-testid="session-waits">
              {line.note !== null && " · "}
              {(line.yield !== null || line.waitsNothing) && "Kernel waits for "}
              {line.waitsNothing && "nothing"}
              {line.yield !== null && <span data-testid="session-yield">{line.yield.text}</span>}
              {line.waits.map((wait, index) => (
                <span key={wait.text} data-testid="session-wait" data-reason={wait.reason}>
                  {index > 0 || line.yield !== null ? "; " : ""}
                  <span className="font-mono">{wait.units.join(", ")}</span> {wait.text}
                </span>
              ))}
            </span>
          )}
        </p>
        <span data-testid="session-seen" data-seen-at={line.seen.at} className="shrink-0">
          <time
            dateTime={line.seen.at}
            className={line.stopped ? "text-danger-text" : "text-text-secondary"}
          >
            {line.seen.text}
          </time>
        </span>
        {host.place === "outside" && (
          <span data-testid="session-outside" className="shrink-0 text-text-secondary">
            runs outside Roubo
          </span>
        )}
        {host.place === "ended" && (
          <span data-testid="session-ended" className="shrink-0 text-text-secondary">
            the session in Roubo ended
          </span>
        )}
        {host.offersTerminal && onOpenTerminal !== undefined && (
          <Button
            onPress={onOpenTerminal}
            data-testid="session-terminal"
            size="sm"
            className="shrink-0"
          >
            Open the terminal
          </Button>
        )}
        {host.offersRelaunch && onRelaunch !== undefined && (
          <Button
            onPress={onRelaunch}
            isHeld={isRelaunching}
            data-testid="session-relaunch"
            size="sm"
            className="shrink-0"
          >
            Start the host again
          </Button>
        )}
      </div>
      {line.showsWaits && line.yield?.warning != null && yieldWarning === null && (
        <p
          role="status"
          data-testid="session-yield-warning"
          className="min-w-0 break-words text-text-body"
        >
          {line.yield.warning}
        </p>
      )}
      {relaunchError !== null && (
        <p role="alert" data-testid="session-relaunch-error" className="text-danger-text">
          {relaunchError}
        </p>
      )}
    </section>
  );
}

// What the kernel waits for, as the line shows it, for the `title` of the line.
function waitsText(line: SessionLineModel): string {
  const units = line.waits.map((wait) => `${wait.units.join(", ")} ${wait.text}`);
  if (line.yield === null)
    return units.length === 0 ? "Kernel waits for nothing" : units.join("; ");
  return [`Kernel waits for ${line.yield.text}`, ...units].join("; ");
}
