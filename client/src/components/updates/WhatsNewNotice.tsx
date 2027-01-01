import { Button as AriaButton } from "react-aria-components";
import { useNavigate } from "react-router";
import type { WhatsNew } from "../../hooks/useWhatsNew";
import { focusRing } from "../ui/focus-ring";
import FloatingNotice from "./FloatingNotice";

const WHAT_HAPPENED = "The update is applied, and your state is updated.";

/**
 * Says one time after an update which version runs now, and opens its notes (PU-FR-059). It
 * takes no focus and is no dialog.
 */
export default function WhatsNewNotice({ whatsNew }: { whatsNew: WhatsNew | null }) {
  const navigate = useNavigate();
  const shown = whatsNew?.isClosed ? null : whatsNew;
  return (
    <>
      {/* Always on the page, because a screen reader announces only what comes into a live
          region that it knows. */}
      <div aria-live="polite" className="sr-only">
        {shown && `Roubo is now ${shown.version}. ${WHAT_HAPPENED}`}
      </div>
      {shown && (
        <FloatingNotice
          label="What is new"
          region="whats-new-notice"
          title={
            <>
              Roubo is now <span className="font-mono">{shown.version}</span>
            </>
          }
          onClose={shown.close}
        >
          <p>{WHAT_HAPPENED}</p>
          <AriaButton
            className={`mt-1.5 self-start rounded-control font-medium text-accent-text data-[hovered]:underline ${focusRing}`}
            onPress={() => {
              shown.close();
              void navigate("/updates", { state: { release: shown.version } });
            }}
          >
            See what is new
          </AriaButton>
        </FloatingNotice>
      )}
    </>
  );
}
