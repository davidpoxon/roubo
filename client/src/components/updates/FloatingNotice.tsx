import { useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import Callout from "../ui/Callout";
import IconButton from "../ui/IconButton";

/** A notice of the updater, which floats over the page and blocks nothing until the user closes it. */
export default function FloatingNotice({
  label,
  region,
  title,
  onClose,
  children,
}: {
  /** The name of the notice for a screen reader. */
  label: string;
  region: string;
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  // What had the focus before the user came to the notice.
  const cameFrom = useRef<HTMLElement>(null);
  return (
    <section
      aria-label={label}
      data-region={region}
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
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{title}</span>
            <IconButton
              label="Close"
              className="shrink-0"
              onPress={() => {
                onClose();
                // The close button leaves the page with the focus.
                cameFrom.current?.focus({ preventScroll: true });
              }}
            >
              <X size={14} />
            </IconButton>
          </span>
        }
      >
        {children}
      </Callout>
    </section>
  );
}
