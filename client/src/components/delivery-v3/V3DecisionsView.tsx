import { useEffect, useRef, useState } from "react";
import { selectDecisionCards } from "@roubo/shared/delivery-v3/selectors/decisions";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import Button from "../ui/Button";
import { focusRing } from "../ui/focus-ring";
import DecisionCard from "./DecisionCard";
import V3Talk from "./V3Talk";

// The `decisions` screen of the v3 Delivery tab (DCB-WU-010): the card of each
// decision in the `decisions` region, under the header and the line "Main
// session", with the talk beside it. The open decisions come first, the
// oldest first, then the closed ones, so a card stays in sight with its
// answer and its author once the kernel applies the answer.
//
// The decision item of the strip and the decision of the rail open this
// screen on their decision: its card comes into view and holds the one
// primary action of the view. With no decision named, the oldest open card
// holds it. Discuss on a card points the talk at that decision. The cards and
// the talk each scroll inside their own panel, so the tab panel grows no
// scrollbar of its own.

export default function V3DecisionsView({
  view,
  projectId,
  benchId,
  decision = null,
  onBack,
}: {
  view: DeliveryV3View;
  projectId: string;
  benchId: number;
  // The decision the screen opens on, or null.
  decision?: string | null;
  onBack: () => void;
}) {
  const { record, controls } = view;
  const cards = selectDecisionCards(record);
  const [target, setTarget] = useState<string | null>(null);
  const opened = useRef<HTMLLIElement | null>(null);
  const focus = decision ?? cards.open[0]?.id ?? null;

  useEffect(() => {
    opened.current?.scrollIntoView?.({ block: "nearest" });
  }, [decision]);

  const all = [...cards.open, ...cards.closed];
  return (
    <div className="flex min-h-0 flex-1 flex-col items-stretch gap-4 lg:flex-row lg:items-start">
      <section
        data-region="decisions"
        aria-labelledby="v3-decisions-title"
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 self-stretch overflow-auto rounded-control border border-border bg-bg-surface p-4"
      >
        <header className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <h3 id="v3-decisions-title" className="text-14 font-semibold text-text-primary">
            Decisions{" "}
            <span className="font-mono text-12 font-medium text-text-secondary">
              {cards.open.length} open
            </span>
          </h3>
          <Button onPress={onBack} data-testid="v3-decisions-back">
            Back to the stacks
          </Button>
        </header>
        {all.length === 0 ? (
          <p className="text-13 text-text-secondary">The delivery has no decision.</p>
        ) : (
          <ol aria-label="Decisions" className="flex min-w-0 flex-col gap-3">
            {all.map((card) => (
              <li
                key={card.id}
                ref={card.id === focus ? opened : undefined}
                data-opened={card.id === focus}
              >
                <DecisionCard
                  card={card}
                  record={record}
                  controls={controls}
                  projectId={projectId}
                  benchId={benchId}
                  primary={card.id === focus}
                  onAsk={setTarget}
                />
              </li>
            ))}
          </ol>
        )}
      </section>
      <aside
        aria-label="Talk"
        tabIndex={0}
        className={`flex w-full shrink-0 flex-col gap-3 rounded-control border border-border bg-bg-surface p-3 lg:max-h-full lg:w-80 lg:overflow-y-auto ${focusRing}`}
      >
        <V3Talk
          record={record}
          controls={controls}
          projectId={projectId}
          benchId={benchId}
          target={target}
          onClearTarget={() => setTarget(null)}
          region
        />
      </aside>
    </div>
  );
}
