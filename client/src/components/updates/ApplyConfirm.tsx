import { useId } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import type { RunningSession } from "@roubo/shared";
import { useRunningSessions, type RunningWork } from "../../hooks/useRunningSessions";
import { lossesText, type ReadyReturn } from "../../hooks/useUpdatesState";
import { stampAriaModal } from "../../lib/aria-modal";
import Button from "../ui/Button";
import Callout from "../ui/Callout";
import {
  DIALOG_ACTIONS_CLASS,
  DIALOG_FRAME_CLASS,
  DIALOG_OVERLAY_CLASS,
  DIALOG_TITLE_CLASS,
} from "../ui/Dialog";
import StatusIndicator from "../ui/StatusIndicator";

const KIND_LABELS: Record<RunningSession["kind"], string> = {
  agent: "agent session",
  terminal: "terminal",
};

/** The sessions of each bench, in the order of the list. */
function byBench(sessions: RunningSession[]): RunningSession[][] {
  const benches = new Map<string, RunningSession[]>();
  for (const session of sessions) {
    const key = `${session.projectId}/${session.benchId}`;
    benches.set(key, [...(benches.get(key) ?? []), session]);
  }
  return [...benches.values()];
}

const count = (number: number, one: string, more = `${one}s`) =>
  `${number} ${number === 1 ? one : more}`;

/** The work in one line, such as `3 agent sessions and 2 terminals in 2 benches.` */
function summaryOf(sessions: RunningSession[], benches: number): string {
  const kinds = (["agent", "terminal"] as const).flatMap((kind) => {
    const number = sessions.filter((session) => session.kind === kind).length;
    return number > 0 ? [count(number, KIND_LABELS[kind])] : [];
  });
  return `${kinds.join(" and ")} in ${count(benches, "bench", "benches")}.`;
}

function WorkList({ sessions }: { sessions: RunningSession[] }) {
  const id = useId();
  const benches = byBench(sessions);
  return (
    <>
      <p id={`${id}-title`}>The restart ends this work:</p>
      <ul
        aria-labelledby={`${id}-title`}
        // A tab stop, because the list scrolls and holds no control: without it the keyboard
        // cannot reach the work below the first rows.
        tabIndex={0}
        className="max-h-[50vh] divide-y divide-border overflow-y-auto rounded-control border border-border outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        {benches.map((bench, index) => {
          const [{ projectId, projectName, benchId, benchName }] = bench;
          return (
            <li key={`${projectId}/${benchId}`} className="flex flex-col gap-1 px-3 py-2">
              <p
                id={`${id}-${index}`}
                className="font-medium text-text-primary [overflow-wrap:anywhere]"
              >
                {projectName} / {benchName}
              </p>
              <ul aria-labelledby={`${id}-${index}`} className="flex flex-col gap-1">
                {bench.map(({ sessionId, kind, label }) => (
                  <li key={sessionId} className="flex items-center gap-2">
                    <StatusIndicator
                      tone="active"
                      label={KIND_LABELS[kind]}
                      className="shrink-0 whitespace-nowrap"
                    />
                    <span className="min-w-0 font-mono text-12 text-text-primary [overflow-wrap:anywhere]">
                      {label}
                    </span>
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
      <p className="text-12 text-text-secondary">{summaryOf(sessions, benches.length)}</p>
    </>
  );
}

function Work({ work }: { work: RunningWork }) {
  if (work.status === "pending") return <p>Roubo reads the running work.</p>;
  if (work.status === "failed") {
    return (
      <Callout variant="neutral" title="Roubo could not read the running work">
        <p>The restart ends each agent session and each terminal that runs.</p>
      </Callout>
    );
  }
  if (work.sessions.length > 0) return <WorkList sessions={work.sessions} />;
  return <p>No agent session and no terminal runs. Roubo restarts and opens again.</p>;
}

/**
 * The confirm of an apply. It names each agent session and terminal that the restart ends,
 * bench by bench (PU-FR-016), and what a return loses. No other dialog asks: the app quits at
 * once after it.
 */
export default function ApplyConfirm({
  version,
  readyReturn,
  fixture,
  onClose,
  onApply,
}: {
  version: string;
  /** The build when it is a return, and null for an update. */
  readyReturn: ReadyReturn | null;
  /** The running work of a screen fixture. Undefined to ask the server. */
  fixture?: RunningSession[] | null | undefined;
  onClose: () => void;
  onApply: () => void;
}) {
  const title = `Restart Roubo to ${readyReturn ? "return to" : "apply"} ${version}?`; // restart-guard: allow: only a restart installs a build
  const losses = readyReturn?.losses;
  const work = useRunningSessions(fixture);
  const hasWork = work.status === "known" && work.sessions.length > 0;
  return (
    <ModalOverlay
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      className={DIALOG_OVERLAY_CLASS}
    >
      <Modal className="animate-rise-in mx-4 w-full max-w-[480px]">
        <Dialog
          ref={stampAriaModal}
          data-region="dialog"
          className={`${DIALOG_FRAME_CLASS} flex flex-col gap-3 p-5 text-13 text-text-body`}
        >
          <Heading slot="title" className={`${DIALOG_TITLE_CLASS} [overflow-wrap:anywhere]`}>
            {title}
          </Heading>
          {losses && <p>This return loses {lossesText(losses)}.</p>}
          {/* The work comes after the dialog opened, so a screen reader hears it too. */}
          <div aria-live="polite" className="flex flex-col gap-3">
            <Work work={work} />
          </div>
          <div className={`${DIALOG_ACTIONS_CLASS} mt-2`}>
            <Button autoFocus onPress={onClose}>
              Not now
            </Button>
            <Button
              // The restart also ends work when Roubo does not know which.
              variant={hasWork || work.status === "failed" ? "danger" : "primary"}
              isHeld={work.status === "pending"}
              onPress={() => {
                onClose();
                onApply();
              }}
            >
              {hasWork ? "End them and restart" : "Restart now"}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
