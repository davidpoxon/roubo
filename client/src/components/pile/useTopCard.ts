import { useCallback, useEffect, useRef, useState } from "react";
import type { PileCard } from "./pile-selector";

/** How long an answered card stays while the user types in it. Each key starts it again. */
export const TYPING_HOLD_MS = 3_000;
/** How long a card takes to leave: `duration.fast`, which `drop-away` runs for. */
export const LEAVE_MS = 150;

/** The card on top of the pile, with the terminal that it shows. */
export interface TopCard {
  card: PileCard;
  sessionId: string;
  /** How many times the user raised the card. */
  raises: number;
}

const topOf = (card: PileCard): TopCard => ({
  card,
  sessionId: card.waiting[0].sessionId,
  raises: 0,
});

/**
 * Which card is on top. It stays there until its bench waits no more or the user raises
 * another one, so that the terminal in use does not change under the user. Then the longest
 * wait is on top.
 *
 * The first key of an answer ends the wait on the server. So the card and its terminal also
 * stay while the user types in the card, and while a dialog is open, which can be one of the
 * card. A dialog also keeps a first card away, as `isDashboardInUse` does.
 */
export function useTopCard(
  cards: PileCard[],
  { isDashboardInUse, isDialogOpen }: { isDashboardInUse: boolean; isDialogOpen: boolean },
) {
  const [top, setTop] = useState<TopCard | null>(null);
  const [isTyping, setIsTyping] = useState(false);
  // The top card whose time to leave is over.
  const [gone, setGone] = useState<TopCard | null>(null);

  const current = cards.find(({ key }) => key === top?.card.key);
  const isCardInUse = isTyping || isDialogOpen;
  const isLeaving = top !== null && !current && !isCardInUse;

  let next = top;
  if (top && current) {
    const keepsTerminal =
      isCardInUse || current.waiting.some(({ sessionId }) => sessionId === top.sessionId);
    if (current !== top.card || !keepsTerminal) {
      const sessionId = keepsTerminal ? top.sessionId : current.waiting[0].sessionId;
      next = { ...top, card: current, sessionId };
    }
  } else if (top ? isLeaving && gone === top : !isDashboardInUse && !isDialogOpen) {
    next = cards.length > 0 ? topOf(cards[0]) : null;
  }
  if (next !== top) setTop(next);

  useEffect(() => {
    if (!isLeaving) return;
    // Not the end of the animation: with reduced motion there is none.
    const timer = setTimeout(() => setGone(top), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [isLeaving, top]);

  const typingTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(typingTimer.current), []);

  const stopTyping = useCallback(() => {
    clearTimeout(typingTimer.current);
    setIsTyping(false);
  }, []);
  const noteTyping = useCallback(() => {
    clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => setIsTyping(false), TYPING_HOLD_MS);
    setIsTyping(true);
  }, []);

  /** Put a card on top, on the terminal that has waited longest, and give that one the focus. */
  const raise = useCallback(
    (card: PileCard) => {
      stopTyping();
      setTop((before) => ({
        ...topOf(card),
        raises: (before?.card.key === card.key ? before.raises : 0) + 1,
      }));
    },
    [stopTyping],
  );

  return { top, isLeaving, raise, noteTyping, stopTyping };
}
