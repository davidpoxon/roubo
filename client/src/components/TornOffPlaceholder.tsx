import { useEffect, useState } from "react";
import Button from "./ui/Button";

const STRINGS = {
  message: (label: string) => `${label} is in its own window`,
  return: "Return",
};

/** How long a window can take to close. One with an unsaved form stays open and says nothing. */
const CLOSE_TIMEOUT_MS = 3_000;

/** Stands in the bench view for a terminal that has a window of its own. */
export default function TornOffPlaceholder({
  label,
  onReturn,
}: {
  label: string;
  /** Close the window of the terminal. This goes away once that window has closed. */
  onReturn: () => Promise<unknown>;
}) {
  const [isClosing, setIsClosing] = useState(false);
  useEffect(() => {
    if (!isClosing) return;
    const timer = setTimeout(() => setIsClosing(false), CLOSE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [isClosing]);
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-3 rounded-control border border-border bg-bg-surface p-6">
      <p className={`text-13 text-text-secondary ${isClosing ? "opacity-40" : ""}`}>
        {STRINGS.message(label)}
      </p>
      <Button
        isHeld={isClosing}
        onPress={() => {
          setIsClosing(true);
          onReturn().catch(() => setIsClosing(false));
        }}
      >
        {STRINGS.return}
      </Button>
    </div>
  );
}
