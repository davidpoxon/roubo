import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Button as AriaButton } from "react-aria-components";
import { useLocation } from "react-router";
import { useDismissNotification } from "../../hooks/useBenches";
import { useElapsed } from "../../hooks/useElapsed";
import { windowKey } from "../../lib/window-mode";
import BenchDetail from "../BenchDetail";
import Button from "../ui/Button";
import { focusRing } from "../ui/focus-ring";
import { usePileCards, type PileCard } from "./pile-selector";
import { endReturn, hidePile, usePileVisibility } from "./usePileVisibility";
import { useTopCard } from "./useTopCard";
import { useIsBusy, useIsInTextField } from "./work-in-progress";

const STRINGS = {
  pile: "Benches that need a response",
  showBenches: "Show benches",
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
  isHeld,
  onPress,
}: {
  card: PileCard;
  /** False for a card that stays for a moment after its bench got its answer. */
  isWaiting: boolean;
  /** True while the card cannot come to the top. The control keeps the focus. */
  isHeld: boolean;
  onPress: (card: PileCard) => void;
}) {
  const age = useElapsed(card.oldestAt);
  return (
    <>
      <AriaButton
        aria-disabled={isHeld || undefined}
        onPress={isHeld ? undefined : () => onPress(card)}
        className={`flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left text-13 transition-colors not-aria-disabled:data-[hovered]:bg-bg-hover not-aria-disabled:data-[pressed]:bg-bg-pressed ${focusRing} focus-visible:ring-inset`}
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

/** The cards with the one of `topKey` first, when its bench still waits. */
const withFirst = (cards: PileCard[], topKey: string) => [
  ...cards.filter(({ key }) => key === topKey),
  ...cards.filter(({ key }) => key !== topKey),
];

/** How far the scroll areas of a dashboard were scrolled when the pile took its place. */
interface KeptScroll {
  pathname: string;
  /** Each area by its place below `main`, as the index of a child on each level. */
  areas: { place: number[]; top: number }[];
}

function readScroll(main: Element): KeptScroll["areas"] {
  const inner = [...main.querySelectorAll("*")].filter(({ scrollTop }) => scrollTop > 0);
  // `main` counts also at its start, because the pile can scroll it too.
  return [main, ...inner].map((area) => {
    const place: number[] = [];
    for (let at = area; at !== main && at.parentElement; at = at.parentElement) {
      place.unshift([...at.parentElement.children].indexOf(at));
    }
    return { place, top: area.scrollTop };
  });
}

/**
 * The dashboard, which leaves the page while the pile shows. It is a part of its own, because
 * the cleanup of its layout effect is the last moment at which its content is on the page. Its
 * scroll areas lose their positions with the content, so it keeps them in `keptScroll` and
 * gives them back when it returns to the same page.
 */
function Dashboard({
  setArea,
  keptScroll,
  children,
}: {
  setArea: (area: HTMLElement | null) => void;
  keptScroll: RefObject<KeptScroll | null>;
  children: ReactNode;
}) {
  const { pathname } = useLocation();
  const pathnameRef = useRef(pathname);
  useLayoutEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);
  const areaRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const main = areaRef.current?.closest("main");
    setArea(areaRef.current);
    if (main && keptScroll.current?.pathname === pathnameRef.current) {
      for (const { place, top } of keptScroll.current.areas) {
        const area = place.reduce<Element | undefined>((at, index) => at?.children[index], main);
        if (area) area.scrollTop = top;
      }
    }
    return () => {
      setArea(null);
      if (main) keptScroll.current = { pathname: pathnameRef.current, areas: readScroll(main) };
    };
  }, [setArea, keptScroll]);
  return (
    <div ref={areaRef} className="contents">
      {children}
    </div>
  );
}

/**
 * DESIGN.md Pile card: every bench that waits for the user, in place of `children`, which is
 * the dashboard. The top card holds the live bench. A lower card shows only its title bar, and
 * a press on it raises the card. The pile is in the main window only, and with `isOff` it does
 * not show. It waits for the work in the dashboard that would be lost (work-in-progress.ts), and
 * `isHeld` adds what only the dashboard knows.
 *
 * Show benches hides the pile until the user presses its badge in the sidebar, also when more
 * benches begin to wait. Then it comes back with the same card on top. The dashboard comes back
 * at the place where the user left it.
 *
 * While a request runs, neither Show benches nor a lower card takes the place of the top card,
 * which shows the result of the request.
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
  const { isHidden, topKey } = usePileVisibility();
  const isAway = isOff || isHidden;
  const cards = isAway || windowKey() !== "main" ? NO_CARDS : waiting;
  const [dashboard, setDashboard] = useState<HTMLElement | null>(null);
  const keptScroll = useRef<KeptScroll>(null);
  const isInTextField = useIsInTextField(dashboard);
  const isBusy = useIsBusy();
  const { top, isLeaving, raise, noteTyping, stopTyping } = useTopCard(
    topKey === null ? cards : withFirst(cards, topKey),
    { isDashboardInUse: isInTextField || isHeld, isBusy },
  );
  const liveRef = useRef<HTMLElement>(null);
  const titleId = useId();

  const isBack = !isAway && topKey !== null;
  const backCard = isBack ? top?.card : undefined;
  // With no card left there is no order to keep.
  const isBackOver = isBack && (backCard !== undefined || cards.length === 0);
  const returnedRef = useRef<PileCard>(undefined);
  useEffect(() => {
    if (!isBackOver) return;
    returnedRef.current = backCard;
    endReturn();
  }, [isBackOver, backCard]);
  useEffect(() => {
    const returned = returnedRef.current;
    if (topKey !== null || !returned) return;
    returnedRef.current = undefined;
    // The badge had the focus and is gone now, so the terminal of the top card gets it, as
    // with a press on a title bar. A user who moved on in the meantime keeps the focus.
    if (document.activeElement === document.body) raise(returned);
  }, [topKey, raise]);

  if (!top || isAway) {
    return (
      <Dashboard setArea={setDashboard} keptScroll={keptScroll}>
        {children}
      </Dashboard>
    );
  }

  const { projectId, projectName, benchId } = top.card;
  // The two parts of the top card move as one.
  const motion = isLeaving ? "animate-drop-away" : "animate-rise-in";
  const lower = cards.filter(({ key }) => key !== top.card.key);
  return (
    <div className="flex h-full flex-col p-3">
      <header className="flex shrink-0 items-center justify-between pb-2">
        <h2 id={titleId} className="text-13 font-medium text-text-primary">
          {STRINGS.pile}
        </h2>
        <Button size="sm" isHeld={isBusy} onPress={() => hidePile(top.card.key)}>
          {STRINGS.showBenches}
        </Button>
      </header>
      <ol aria-labelledby={titleId} className="contents">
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
            <TitleBar
              card={card}
              isWaiting={cards.includes(card)}
              isHeld={isBusy && card !== top.card}
              onPress={raise}
            />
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
