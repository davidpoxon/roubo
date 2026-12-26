import type { ReactNode } from "react";
import Button from "../ui/Button";
import { focusRing } from "../ui/focus-ring";

// The back control and the title of a unit (its id and its title), above the
// columns of the unit view and the merge view (DCB-WU-029, the `unit` screen
// of the prototype). `children` stand after the title, such as the state of
// the layer in the merge view. The title takes the focus as the screen opens
// (see focusScreen in V3DeliveryTab).

export default function UnitTitle({
  unit,
  title,
  onBack,
  children,
}: {
  unit: string;
  title: string | null;
  onBack: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-start gap-3">
      <Button size="sm" onPress={onBack}>
        Back to the board
      </Button>
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2
          data-testid="unit-title"
          data-screen-start
          tabIndex={-1}
          className={`flex min-w-0 items-baseline gap-3 rounded-sm ${focusRing}`}
        >
          <span className="shrink-0 font-mono text-13 text-text-secondary">{unit}</span>
          {title !== null && (
            <span className="min-w-0 break-words text-16 font-semibold text-text-primary">
              {title}
            </span>
          )}
        </h2>
        {children}
      </div>
    </div>
  );
}
