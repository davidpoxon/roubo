import { useEffect, useState } from "react";
import { onWindowAnswer } from "../lib/window-mode";
import Callout from "./ui/Callout";

/** How long the notice stays while the user looks at its window. */
const NOTICE_TIMEOUT_MS = 8_000;

/** The answers that the user must hear about. */
const isNotice = ({ status }: RouboWindowOpened) => status === "warned" || status === "refused";

/**
 * Says that many windows are open, or that the cap refused one. It is in the window that
 * asked, and takes no pointer event, so what is under it stays usable.
 */
export default function WindowCapNotice() {
  const [answer, setAnswer] = useState<RouboWindowOpened | null>(null);
  useEffect(() => onWindowAnswer((next) => isNotice(next) && setAnswer(next)), []);

  useEffect(() => {
    if (!answer) return;
    const dismiss = () => setAnswer(null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pause = () => clearTimeout(timer);
    const run = () => {
      pause();
      timer = setTimeout(dismiss, NOTICE_TIMEOUT_MS);
    };
    // The window that opened can cover this one, so the time runs only with the focus.
    if (document.hasFocus()) run();
    window.addEventListener("focus", run);
    window.addEventListener("blur", pause);
    // The number is no longer right after a window opened or closed.
    const stop = window.roubo?.onWindowsChanged(dismiss);
    return () => {
      pause();
      window.removeEventListener("focus", run);
      window.removeEventListener("blur", pause);
      stop?.();
    };
  }, [answer]);

  if (!answer) return null;
  return (
    // Below the title bar, which holds the window controls on Linux and Windows.
    <div className="fixed top-14 right-4 z-[90] max-w-sm pointer-events-none">
      <Callout
        variant="neutral"
        role="status"
        className="shadow-elevation-0"
        title={
          answer.status === "refused"
            ? "The window did not open"
            : `${answer.open} windows are open`
        }
      >
        {answer.status === "refused"
          ? `Roubo allows up to ${answer.cap} windows. Close one to open another.`
          : `Roubo allows up to ${answer.cap}.`}
      </Callout>
    </div>
  );
}
