import { useState, type ReactNode } from "react";
import { Button as AriaButton } from "react-aria-components";
import { useDismissNotification } from "../../hooks/useBenches";
import { useElapsed } from "../../hooks/useElapsed";
import Button from "../ui/Button";
import { focusRing } from "../ui/focus-ring";
import { withTop, type PileCard } from "./pile-selector";

const STRINGS = {
  pile: "Benches that need a response",
  signalled: "signalled",
  inferred: "inferred",
  dismiss: "Dismiss",
  bench: (benchId: number) => `Bench ${benchId}`,
};

const ROW_CLASS = "flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left text-13";

/** What a title bar says of its bench, the same on the top card and on a lower one. */
function BarText({ card }: { card: PileCard }) {
  const age = useElapsed(card.oldestAt);
  return (
    <>
      <span
        aria-hidden="true"
        className="size-1.5 shrink-0 animate-status-pulse rounded-full bg-status-preparing"
      />
      <span className="truncate text-text-secondary">{card.projectName}</span>{" "}
      <span className="shrink-0 font-medium text-text-primary">{STRINGS.bench(card.benchId)}</span>{" "}
      <span className="min-w-0 flex-1 truncate text-11 text-text-secondary">
        {card.waiting
          .map(
            ({ sessionLabel, origin }) =>
              `${sessionLabel} · ${origin === "hook" ? STRINGS.signalled : STRINGS.inferred}`,
          )
          .join(", ")}
      </span>{" "}
      <span className="shrink-0 font-mono text-12 text-text-secondary">{age}</span>
    </>
  );
}

/** Dismisses the waits that Roubo only inferred. A wait that an agent signalled stays. */
function DismissInferred({ card }: { card: PileCard }) {
  const { mutate: dismiss } = useDismissNotification();
  const inferred = card.waiting.filter(({ origin }) => origin === "quiescence");
  if (inferred.length === 0) return null;
  const { projectId, benchId, projectName } = card;
  return (
    <Button
      size="sm"
      className="mr-3 shrink-0"
      aria-label={`${STRINGS.dismiss} ${projectName} ${STRINGS.bench(benchId)}`}
      onPress={() => {
        for (const notificationId of inferred.flatMap((wait) => wait.notificationIds)) {
          dismiss({ projectId, benchId, notificationId });
        }
      }}
    >
      {STRINGS.dismiss}
    </Button>
  );
}

/**
 * DESIGN.md Pile card: every bench that waits for the user, in place of the dashboard. The top
 * card holds the live bench, which `renderBench` gives. A lower card shows only its title bar,
 * and a press on it raises the card.
 */
export default function NeedsResponsePile({
  cards,
  renderBench,
}: {
  cards: PileCard[];
  renderBench: (card: PileCard) => ReactNode;
}) {
  const [topKey, setTopKey] = useState<string | null>(null);
  const [top, ...lower] = withTop(cards, topKey);
  // The card on top stays there until its bench waits no more, or the user raises another one.
  if (top && top.key !== topKey) setTopKey(top.key);
  if (!top) return null;

  return (
    <ol aria-label={STRINGS.pile} className="flex h-full min-h-0 flex-col gap-1 p-3">
      <li
        key={top.key}
        aria-current="true"
        className="flex min-h-0 flex-1 animate-rise-in flex-col overflow-hidden rounded-card border border-border-strong bg-bg-base"
      >
        <div className="flex items-center border-b-2 border-accent bg-bg-surface">
          <div className={ROW_CLASS}>
            <BarText card={top} />
          </div>
          <DismissInferred card={top} />
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-auto">{renderBench(top)}</div>
      </li>
      {lower.map((card) => (
        <li
          key={card.key}
          className="mx-3 flex shrink-0 items-center overflow-hidden rounded-card border border-border-strong bg-bg-surface"
        >
          <AriaButton
            onPress={() => setTopKey(card.key)}
            className={`${ROW_CLASS} rounded-card transition-colors data-[hovered]:bg-bg-hover data-[pressed]:bg-bg-pressed ${focusRing} focus-visible:ring-inset`}
          >
            <BarText card={card} />
          </AriaButton>
          <DismissInferred card={card} />
        </li>
      ))}
    </ol>
  );
}
