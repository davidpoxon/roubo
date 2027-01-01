import { useState } from "react";
import { useMatch, useNavigate } from "react-router";
import type { ReadyBuildNotice } from "../../hooks/useReadyNotice";
import Button from "../ui/Button";
import ApplyConfirm from "./ApplyConfirm";
import FloatingNotice from "./FloatingNotice";

const WHEN_IT_APPLIES = "It applies when you select Apply now or quit.";

function Notice({ notice }: { notice: ReadyBuildNotice }) {
  const { version, readyReturn, close, sessions } = notice;
  const navigate = useNavigate();
  const [isConfirming, setIsConfirming] = useState(false);
  return (
    <>
      <FloatingNotice
        label="Update notice"
        region="ready-notice"
        title={
          <>
            {readyReturn ? "The return to" : "Roubo"} <span className="font-mono">{version}</span>{" "}
            is ready
          </>
        }
        onClose={close}
      >
        <p>{WHEN_IT_APPLIES}</p>
        <div className="mt-2.5 flex flex-wrap gap-2">
          <Button variant="primary" size="sm" onPress={() => setIsConfirming(true)}>
            Apply now
          </Button>
          <Button size="sm" onPress={() => void navigate("/updates")}>
            See what changes
          </Button>
        </div>
      </FloatingNotice>
      {isConfirming && (
        <ApplyConfirm
          version={version}
          readyReturn={readyReturn}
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
  const shown = notice && !notice.isClosed && !isOnUpdatePage ? notice : null;
  const version = shown?.version ?? null;
  // The notice comes back after a visit to the update page. A screen reader heard it before.
  const [announced, setAnnounced] = useState<string | null>(null);
  const [announcing, setAnnouncing] = useState<string | null>(null);
  if (version !== null && version !== announced) {
    setAnnounced(version);
    setAnnouncing(version);
  } else if (version === null && announcing !== null) {
    setAnnouncing(null);
  }
  return (
    <>
      {/* Always on the page, because a screen reader announces only what comes into a live
          region that it knows. A build that gets ready below an open dialog is not announced:
          the dialog hides the rest of the page. */}
      <div aria-live="polite" className="sr-only">
        {announcing !== null &&
          `${notice?.readyReturn ? "The return to" : "Roubo"} ${announcing} is ready. ${WHEN_IT_APPLIES}`}
      </div>
      {shown && <Notice key={shown.version} notice={shown} />}
    </>
  );
}
