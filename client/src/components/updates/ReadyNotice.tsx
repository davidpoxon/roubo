import { useRef, useState } from "react";
import { X } from "lucide-react";
import { useMatch, useNavigate } from "react-router";
import type { ReadyBuildNotice } from "../../hooks/useReadyNotice";
import Button from "../ui/Button";
import Callout from "../ui/Callout";
import IconButton from "../ui/IconButton";
import ApplyConfirm from "./ApplyConfirm";

function Notice({ notice }: { notice: ReadyBuildNotice }) {
  const { version, close, sessions } = notice;
  const navigate = useNavigate();
  const [isConfirming, setIsConfirming] = useState(false);
  // What had the focus before the user came to the notice.
  const cameFrom = useRef<HTMLElement>(null);
  return (
    <>
      <div
        data-region="ready-notice"
        className="animate-rise-in rounded-control shadow-elevation-0"
        onFocus={({ currentTarget, relatedTarget }) => {
          if (relatedTarget instanceof HTMLElement && !currentTarget.contains(relatedTarget)) {
            cameFrom.current = relatedTarget;
          }
        }}
      >
        <Callout
          variant="neutral"
          title={
            <span className="flex items-center gap-2">
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                Roubo <span className="font-mono">{version}</span> is ready
              </span>
              <IconButton
                label="Close"
                className="shrink-0"
                onPress={() => {
                  close();
                  // The close button leaves the page with the focus.
                  cameFrom.current?.focus({ preventScroll: true });
                }}
              >
                <X size={14} />
              </IconButton>
            </span>
          }
        >
          <p>It applies when you select Apply now or quit.</p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <Button variant="primary" size="sm" onPress={() => setIsConfirming(true)}>
              Apply now
            </Button>
            <Button size="sm" onPress={() => void navigate("/updates")}>
              See what changes
            </Button>
          </div>
        </Callout>
      </div>
      {isConfirming && (
        <ApplyConfirm
          version={version}
          fixture={sessions}
          onClose={() => setIsConfirming(false)}
          onApply={() => void window.roubo?.updates.applyNow().catch(() => undefined)}
        />
      )}
    </>
  );
}

/**
 * Says on each page but the update page that a build is ready (PU-FR-012). It takes no focus
 * and is no dialog, and a dialog of the page covers it.
 */
export default function ReadyNotice({ notice }: { notice: ReadyBuildNotice | null }) {
  const isOnUpdatePage = useMatch("/updates") !== null;
  const isShown = notice !== null && !notice.isClosed && !isOnUpdatePage;
  return (
    // Always on the page, because a screen reader announces only what comes into a live region
    // that it knows. The parts in it have no live role, so it announces them one time.
    <div
      aria-live="polite"
      className="fixed right-6 bottom-6 z-40 w-[340px] max-w-[calc(100%-3rem)]"
    >
      {isShown && <Notice key={notice.version} notice={notice} />}
    </div>
  );
}
