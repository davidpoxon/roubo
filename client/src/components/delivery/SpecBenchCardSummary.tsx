import type { ReactNode } from "react";
import { useNavigate } from "react-router";
import type { Bench } from "@roubo/shared";
import { openLayersText, phaseLabel } from "@roubo/shared/delivery-v3/view";
import { useBenchViewState } from "../../hooks/useBenchViewState";
import { deliveryReaderOf, useDeliveryView } from "../../hooks/useDeliveryView";
import Button from "../ui/Button";

// What a Spec Bench's card shows in place of the component list (#1624): the
// spec slug, and what the view of the bench's delivery says (DCB-FR-002). A
// delivery shows its phase and its open layers, and offers "Open delivery". A
// bench with no delivery says so in secondary text. A record of a major Roubo
// does not read, one that cannot be read, and a view that no read returned say
// so in danger-text. Each of them offers "Open bench" only.

// The card's height is fixed, so the actions keep their place at the foot of
// the summary and the lines above them scroll only if they cannot fit.
const ROOT_CLASS = "flex h-full min-h-0 flex-col gap-2 pb-1.5";
const INFO_CLASS = "min-h-0 flex-1 space-y-1.5 overflow-y-auto";
// The spans of a line are separate words to a screen reader too, so a space
// sits between each pair; the gap draws the space you see.
const LINE_CLASS = "flex min-w-0 flex-wrap gap-x-3 gap-y-0.5 text-12 text-text-secondary";
const KEY_CLASS = "min-w-0 break-all text-text-body";

export default function SpecBenchCardSummary({ bench }: { bench: Bench }) {
  const navigate = useNavigate();
  const { setActiveTab } = useBenchViewState(bench.projectId, bench.id);
  const { data: view, ...query } = useDeliveryView(bench.projectId, bench.id);
  const reader = deliveryReaderOf({ ...query, data: view });
  const slug = bench.focusedSpecPath?.split("/").filter(Boolean).pop() ?? "no spec";
  const benchPath = `/projects/${bench.projectId}/benches/${bench.id}`;
  return (
    <div data-testid="specbench-card-summary" className={ROOT_CLASS}>
      <div className={INFO_CLASS}>
        <p className={LINE_CLASS}>
          <span className={KEY_CLASS}>{slug}</span>{" "}
          {reader === "pending" && <span>Reading the delivery record...</span>}
          {view?.contract === "v3" && (
            <>
              <span data-testid="specbench-card-phase">{phaseLabel(view.record.phase)}</span>{" "}
              <span data-testid="specbench-card-open">{openLayersText(view.record.open)}</span>
            </>
          )}
          {view?.contract === "none" && (
            <span data-testid="specbench-card-none">No delivery yet</span>
          )}
          {view?.contract === "unknown" && (
            <CardError>Contract version {view.found} is not read here</CardError>
          )}
          {view?.contract === "invalid" && (
            <CardError>The delivery record cannot be read</CardError>
          )}
          {reader === "unread" && <CardError>The delivery could not be read</CardError>}
        </p>
      </div>
      {reader !== "pending" && (
        <CardActions>
          {reader === "v3" ? (
            <Button
              variant="primary"
              onPress={() => {
                setActiveTab("delivery");
                void navigate(benchPath);
              }}
            >
              Open delivery
            </Button>
          ) : (
            <Button onPress={() => void navigate(benchPath)}>Open bench</Button>
          )}
        </CardActions>
      )}
    </div>
  );
}

function CardError({ children }: { children: ReactNode }) {
  return (
    <span data-testid="specbench-card-error" className="text-danger-text">
      {children}
    </span>
  );
}

// The card is a link to the bench, so a press on one of its buttons stops
// there rather than also opening the bench.
function CardActions({ children }: { children: ReactNode }) {
  return (
    <div
      className="flex shrink-0 flex-wrap gap-2"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {children}
    </div>
  );
}
