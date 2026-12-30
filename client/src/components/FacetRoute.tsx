import { useEffect, useRef } from "react";
import type { BenchNotification } from "@roubo/shared";
import { useBenchDetail } from "../hooks/useBenches";
import { useDismissSeenNotifications } from "../hooks/useDismissSeenNotifications";
import { useTerminalSessions } from "../hooks/useTerminal";
import { useToast } from "../hooks/useToast";
import { endAsk, useAskedSession } from "../lib/asked-session";
import { waitingNotificationId } from "../lib/notifications";
import { benchWindowKey } from "../lib/window-mode";
import Terminal from "./Terminal";
import TitleBar from "./TitleBar";
import Button from "./ui/Button";

const STRINGS = {
  return: "Return",
  notReturned: "The terminal could not be returned",
  refused: (cap: number) => `Roubo allows up to ${cap} windows. Close one to return the terminal.`,
  gone: "This terminal session is closed",
};

const NO_NOTIFICATIONS: BenchNotification[] = [];

/** The page of a window that holds one terminal session of a bench, and nothing else. */
export default function FacetRoute({
  facet: { projectId, benchId, sessionId },
  benchName,
}: {
  facet: RouboSessionRef;
  benchName: string;
}) {
  const { addToast } = useToast();
  const { data: sessions } = useTerminalSessions(projectId, benchId);
  const { data: bench } = useBenchDetail(projectId, benchId);
  const notifications = bench?.notifications ?? NO_NOTIFICATIONS;
  const session = sessions?.find(({ id }) => id === sessionId);
  // A session that ended stays in the list, and its terminal shows its last output, also
  // after a relaunch. One that the user closed is not in the list.
  const isGone = sessions !== undefined && !session;
  const isShown = session !== undefined;

  // A tab leaves out the name of the bench in the same way.
  const name = session ? `${session.label.split(" - ")[0]}, ${benchName}` : benchName;
  useEffect(() => {
    const before = document.title;
    document.title = name;
    return () => void (document.title = before);
  }, [name]);

  useDismissSeenNotifications(projectId, benchId, isShown ? sessionId : null, notifications);

  useEffect(() => {
    // The last window of Roubo cannot close, and then this one stays.
    if (isGone) window.roubo?.closeWindow().catch(() => undefined);
  }, [isGone]);

  const returnRef = useRef<HTMLButtonElement>(null);
  const terminalRef = useRef<HTMLDivElement>(null);
  // xterm reads the keys from a text area.
  const focusTerminal = () => terminalRef.current?.querySelector("textarea")?.focus();
  useEffect(() => {
    if (isShown) focusTerminal();
  }, [isShown]);
  const asked = useAskedSession(projectId, benchId);
  useEffect(() => {
    if (!asked || !isShown) return;
    focusTerminal();
    endAsk(asked);
  }, [asked, isShown]);

  const returnToBench = async () => {
    const { roubo } = window;
    if (!roubo) return;
    const { keys } = await roubo.listWindows();
    // The terminal needs a window to go back to.
    if (!keys.includes("main") && !keys.includes(benchWindowKey(projectId, benchId))) {
      const { status, cap } = await roubo.openBenchWindow(projectId, benchId);
      if (status === "refused") return addToast(STRINGS.refused(cap));
    }
    await roubo.closeWindow();
  };

  return (
    <div className="flex h-screen flex-col">
      <TitleBar projectName={name}>
        <Button
          ref={returnRef}
          size="sm"
          onPress={() => void returnToBench().catch(() => addToast(STRINGS.notReturned))}
        >
          {STRINGS.return}
        </Button>
      </TitleBar>
      <main className="flex min-h-0 flex-1 flex-col">
        {isShown && (
          <div ref={terminalRef} className="min-h-0 flex-1 overflow-hidden bg-terminal-ground">
            <Terminal
              sessionId={sessionId}
              active
              waitingNotificationId={waitingNotificationId(notifications, sessionId)}
              // This window has no tabs. Return is its one control outside the terminal.
              onLeave={() => returnRef.current?.focus()}
            />
          </div>
        )}
        {isGone && <p className="m-auto text-13 text-text-secondary">{STRINGS.gone}</p>}
      </main>
    </div>
  );
}
