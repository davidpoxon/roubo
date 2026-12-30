import { useRef, useState, type ReactNode } from "react";
import { Button as AriaButton } from "react-aria-components";
import { useDismissNotification } from "../../hooks/useBenches";
import { useElapsed } from "../../hooks/useElapsed";
import { windowKey } from "../../lib/window-mode";
import BenchDetail from "../BenchDetail";
import Button from "../ui/Button";
import { focusRing } from "../ui/focus-ring";
import { usePileCards, type PileCard } from "./pile-selector";
import { useIsDialogOpen, useIsInUse } from "./useIsInUse";
import { useTopCard } from "./useTopCard";

const STRINGS = {
  pile: "Benches that need a response",
  signalled: "signalled",
  inferred: "inferred",
  dismiss: "Dismiss",
  bench: (benchId: number) => `Bench ${benchId}`,
};

/**
 * The title bar of a card. A press on a lower one raises the card, and a press on the top one
 * gives its terminal the focus. It is one control on both, so a card that comes to the top
 * while its title bar has the focus keeps the focus there.
 */
function TitleBar({
  card,
  isWaiting,
  onPress,
}: {
  card: PileCard;
  /** False for a card that stays for a moment after its bench got its answer. */
  isWaiting: boolean;
  onPress: (card: PileCard) => void;
}) {
  const age = useElapsed(card.oldestAt);
  return (
    <>
      <AriaButton
        onPress={() => onPress(card)}
        className={`flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left text-13 transition-colors data-[hovered]:bg-bg-hover data-[pressed]:bg-bg-pressed ${focusRing} focus-visible:ring-inset`}
      >
        <span
          aria-hidden="true"
          className="size-1.5 shrink-0 animate-status-pulse rounded-full bg-status-preparing"
        />
        <span className="truncate text-text-secondary">{card.projectName}</span>{" "}
        <span className="shrink-0 font-medium text-text-primary">
          {STRINGS.bench(card.benchId)}
        </span>{" "}
        <span className="min-w-0 flex-1 truncate text-11 text-text-secondary">
          {card.waiting
            .map(
              ({ sessionLabel, origin }) =>
                `${sessionLabel} · ${origin === "hook" ? STRINGS.signalled : STRINGS.inferred}`,
            )
            .join(", ")}
        </span>{" "}
        <span className="shrink-0 font-mono text-12 text-text-secondary">{age}</span>
      </AriaButton>
      {isWaiting && <DismissInferred card={card} />}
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

const NO_CARDS: PileCard[] = [];

/**
 * DESIGN.md Pile card: every bench that waits for the user, in place of `children`, which is
 * the dashboard. The top card holds the live bench. A lower card shows only its title bar, and
 * a press on it raises the card. The pile is in the main window only, and with `isOff` it does
 * not show. It waits while a dialog is open and while the user is at work in the dashboard:
 * useIsInUse finds that, and `isHeld` adds what only the dashboard knows.
 *
 * All title bars come before the live bench on the page, because a terminal takes the Tab key
 * for its program, so Tab does not go from it to a control after it.
 */
export default function NeedsResponsePile({
  isOff = false,
  isHeld = false,
  children,
}: {
  isOff?: boolean;
  isHeld?: boolean;
  children: ReactNode;
}) {
  const waiting = usePileCards();
  const cards = isOff || windowKey() !== "main" ? NO_CARDS : waiting;
  const [dashboard, setDashboard] = useState<HTMLElement | null>(null);
  const isInUse = useIsInUse(dashboard);
  const { top, isLeaving, raise, noteTyping, stopTyping } = useTopCard(cards, {
    isDashboardInUse: isInUse || isHeld,
    isDialogOpen: useIsDialogOpen(),
  });
  const liveRef = useRef<HTMLElement>(null);

  if (!top || isOff) {
    return (
      <div ref={setDashboard} className="contents">
        {children}
      </div>
    );
  }

  const { projectId, projectName, benchId } = top.card;
  // The two parts of the top card move as one.
  const motion = isLeaving ? "animate-drop-away" : "animate-rise-in";
  const lower = cards.filter(({ key }) => key !== top.card.key);
  return (
    <div className="flex h-full flex-col p-3">
      <ol aria-label={STRINGS.pile} className="contents">
        {[top.card, ...lower].map((card) => (
          <li
            key={card.key}
            aria-current={card === top.card ? "true" : undefined}
            className={`flex shrink-0 items-center overflow-hidden border border-border-strong bg-bg-surface ${
              card === top.card
                ? `order-1 rounded-t-card border-b-2 border-b-accent ${motion}`
                : "order-3 mx-3 mt-1 animate-slide-under rounded-card"
            }`}
          >
            <TitleBar card={card} isWaiting={cards.includes(card)} onPress={raise} />
          </li>
        ))}
      </ol>
      <section
        key={top.card.key}
        ref={liveRef}
        aria-label={`${projectName} ${STRINGS.bench(benchId)}`}
        className={`order-2 flex min-h-96 flex-1 flex-col overflow-auto rounded-b-card border border-t-0 border-border-strong bg-bg-base ${motion}`}
        onKeyDownCapture={noteTyping}
        onPasteCapture={noteTyping}
        onBlur={() => {
          // The focus can go to another control of the card, and it has none until then.
          setTimeout(() => {
            const isInCard = liveRef.current?.contains(document.activeElement) === true;
            if (!isInCard || !document.hasFocus()) stopTyping();
          });
        }}
      >
        <BenchDetail pile={{ projectId, benchId, sessionId: top.sessionId, raises: top.raises }} />
      </section>
    </div>
  );
}
