import { waitLine } from "@roubo/shared/delivery-v3/selectors/board";
import {
  MERGE_BUTTON_TEXT,
  MERGE_HINT,
  MERGE_NOTE,
  MERGE_QUEUE_TEXT,
  MERGE_WAIT_TEXT,
  NO_VALID_PR_URL_TEXT,
  mergeButtonLabel,
  mergeShortButtonLabel,
  mergeUnitButtonLabel,
  mergeUnitButtonText,
  mergedText,
  type MergeOffer,
} from "@roubo/shared/delivery-v3/selectors/can-merge";
import { selectUnitFacts } from "@roubo/shared/delivery-v3/selectors/unit";
import { ageText, type DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import Button from "../ui/Button";
import StatusIndicator from "../ui/StatusIndicator";
import { buttonClass, type ButtonSize, type ButtonVariant } from "../ui/styles";
import { FactRow, ForgeFactRows } from "./ForgeFacts";
import { LAYER_STATE_TONE } from "./layer-state-tone";
import UnitTitle from "./UnitTitle";

// The merge of a layer on the forge (DCB-WU-029, the `merge-ready` and
// `merge-no-url` screens). Roubo runs no merge command and has no merge route:
// the button "Merge on GitHub" is a link that opens the pull request of the
// layer in the browser, and the operator merges it on the forge. A press
// writes no control and starts no process. The record shows the merge once
// the kernel records it.
//
// The button shows only for a layer that can merge (see selectors/can-merge),
// and only with a URL that passes its check (see selectors/pr-url). Its link
// opens a new browsing context with `rel` `noopener noreferrer`, so the page
// of the forge gets no handle on the bench and no referrer. A URL that fails
// the check gives no button, and the text that the record gives no valid URL.
//
// The merge view takes the place of the strip, the board and the rail, as the
// unit view does: the facts of the forge, the obligation, the wait with the
// merge queue text, the note to merge one layer at a time, and the button.

const EYEBROW = "font-mono text-11 font-medium uppercase tracking-label text-text-secondary";

// The hover of the link, which React Aria does not mark as it marks a button.
const LINK_HOVER: Record<ButtonVariant, string> = {
  primary: "hover:bg-accent-hover",
  secondary: "hover:bg-bg-hover",
  danger: "hover:bg-danger-hover",
};

/**
 * The button "Merge on GitHub": a link that opens the pull request in the
 * browser. `naming` gives its text: `plain` reads "Merge on GitHub", as on a
 * layer that names its unit itself; `unit` reads "Merge WU-002 on GitHub", as
 * in the strip; `short` reads the unit alone, as a later layer of the prompt
 * at the open cap. The accessible name starts with the text in each form.
 */
export function MergeButton({
  unit,
  url,
  variant = "secondary",
  size = "md",
  naming = "plain",
  title,
  className,
}: {
  unit: string;
  url: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  naming?: "plain" | "unit" | "short";
  // The tooltip of the button, as on the board.
  title?: string | undefined;
  className?: string | undefined;
}) {
  const text =
    naming === "unit" ? mergeUnitButtonText(unit) : naming === "short" ? unit : MERGE_BUTTON_TEXT;
  const label =
    naming === "unit"
      ? mergeUnitButtonLabel(unit)
      : naming === "short"
        ? mergeShortButtonLabel(unit)
        : mergeButtonLabel(unit);
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label}
      title={title}
      data-testid="merge-button"
      data-variant={variant}
      className={buttonClass(variant, `${LINK_HOVER[variant]} ${className ?? ""}`, size)}
    >
      <span className={naming === "short" ? "font-mono" : undefined}>{text}</span>
      <span aria-hidden="true">↗</span>
    </a>
  );
}

/** The note beside the button, in full. */
export function MergeNote({ className = "" }: { className?: string }) {
  return (
    <p
      data-testid="merge-note"
      className={`rounded-control border border-border-strong px-3 py-2 text-12 text-text-body ${className}`}
    >
      {MERGE_NOTE}
    </p>
  );
}

/** The text in place of the button when the record gives no valid URL. */
export function NoValidPrUrl({ units }: { units?: readonly string[] | undefined }) {
  return (
    <p data-testid="merge-no-url" className="text-12 text-danger-text">
      {/* Beside the buttons of other layers, the text names its layers. */}
      {units !== undefined && <span className="font-mono">{units.join(", ")}: </span>}
      {NO_VALID_PR_URL_TEXT}
    </p>
  );
}

/** The wait for the merge with its age: `Waits for the merge · 12 min`. */
export function MergeWait({ offer, testId }: { offer: MergeOffer; testId: string }) {
  return (
    <span data-testid={testId} className="text-12 text-text-secondary">
      {MERGE_WAIT_TEXT}
      {offer.wait !== null && (
        <>
          {" · "}
          <time dateTime={offer.wait.since} data-testid={`${testId}-age`}>
            {offer.wait.age}
          </time>
        </>
      )}
    </span>
  );
}

/** The button with its hint, or the text that the record gives no valid URL. */
export function MergeAction({
  offer,
  variant = "secondary",
  hint = false,
}: {
  offer: MergeOffer;
  variant?: ButtonVariant;
  hint?: boolean;
}) {
  if (offer.url === null) return <NoValidPrUrl />;
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <MergeButton unit={offer.unit} url={offer.url} variant={variant} />
      {hint && <span className="text-12 text-text-secondary">{MERGE_HINT}</span>}
    </span>
  );
}

export default function MergeOnForge({
  view,
  unit,
  onBack,
  onOpenTimeline,
}: {
  view: DeliveryV3View;
  unit: string;
  onBack: () => void;
  // Opens the unit view of the unit, with its timeline.
  onOpenTimeline?: (() => void) | undefined;
}) {
  const facts = selectUnitFacts(view.record, unit, view.now, view.forgeOrigin);
  const offer = facts.merge;
  // The view stays open when the record changes, so it can show a unit that
  // merged after the press of the button.
  const merged = facts.status === "merged" || facts.layerState === "merged";
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <UnitTitle unit={facts.unit} title={facts.title} onBack={onBack}>
        {facts.layerState !== null && (
          <StatusIndicator
            tone={LAYER_STATE_TONE[facts.layerState]}
            label={facts.layerState}
            pulse={false}
            data-testid="merge-layer-state"
          />
        )}
        {onOpenTimeline !== undefined && (
          <Button onPress={onOpenTimeline} data-testid="merge-open-timeline">
            Timeline of the unit
          </Button>
        )}
      </UnitTitle>
      <section
        data-region="merge"
        aria-labelledby="merge-title"
        className="flex w-full max-w-3xl flex-col self-start rounded-control border border-border bg-bg-surface"
      >
        <header className="flex flex-wrap items-baseline gap-x-3 border-b border-border px-3 py-2">
          <h3 id="merge-title" className={EYEBROW}>
            Merge on the forge
          </h3>
          <span className="ml-auto text-12 text-text-secondary">
            from the record, {ageText(view.record.updated_at, view.now)}
          </span>
        </header>
        <div className="flex flex-col gap-3 p-3">
          {facts.forge === null ? (
            !merged && (
              <p className="text-13 text-text-secondary">No layer of {unit} is in the record</p>
            )
          ) : (
            <dl
              data-testid="merge-facts"
              className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-13"
            >
              <ForgeFactRows
                facts={facts.forge}
                prText={
                  offer !== null && offer.url === null && facts.forge.pr !== null ? (
                    <>
                      <span className="font-mono">#{facts.forge.pr}</span>{" "}
                      <span className="text-danger-text">no valid URL</span>
                    </>
                  ) : undefined
                }
              />
              <FactRow label="Owes" testId="merge-owes">
                {facts.owes ?? "nothing"}
              </FactRow>
              <FactRow label="The wait" testId="merge-wait-fact">
                {offer !== null ? (
                  <>
                    <MergeWait offer={offer} testId="merge-wait" />
                    <span className="text-12 text-text-body" data-testid="merge-queue">
                      {" "}
                      {MERGE_QUEUE_TEXT}
                    </span>
                  </>
                ) : facts.wait !== null ? (
                  waitLine(facts.wait)
                ) : (
                  "nothing"
                )}
              </FactRow>
            </dl>
          )}
          {offer !== null ? (
            <>
              <MergeNote />
              <MergeAction offer={offer} variant="primary" hint />
            </>
          ) : merged ? (
            <p data-testid="merge-merged" className="text-13 text-text-body">
              {mergedText(unit)}
            </p>
          ) : (
            facts.layerState !== null && (
              <p data-testid="merge-cannot" className="text-12 text-text-secondary">
                {facts.mergeFirst !== null
                  ? `This layer cannot merge now: ${facts.mergeFirst.text}.`
                  : `This layer cannot merge now: it is ${facts.layerState}.`}
              </p>
            )
          )}
        </div>
      </section>
    </div>
  );
}
