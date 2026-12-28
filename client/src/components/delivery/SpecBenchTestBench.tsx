import type { Bench } from "@roubo/shared";
import { useDeliveryView } from "../../hooks/useDeliveryView";
import Button from "../ui/Button";
import StatusIndicator from "../ui/StatusIndicator";
import TestBenchPanel from "../testbench/TestBenchPanel";
import { DELIVERY_STARTUP_HEAD, useDeliveryStartup } from "./delivery-startup";
import { specCasesPath } from "./spec-cases-path";

// The Test bench tab of a Spec Bench (SB-FR-026, #1653): the spec's full
// TestBench, read-only. The operator answers the cases of a gate on the
// Delivery tab, and the server refuses each write here. The reads of the
// TestBench do not need the delivery record, so the cases show with any record
// and with none. While the bench has no delivery, a line above them names the
// phase of its start-up, as the Delivery tab does.

/** The line above the read-only TestBench. */
export const READ_ONLY_NOTICE =
  "The cases can be read here. Answer the cases of a gate on the Delivery tab.";

/** What the start-up line says while the delivery session has not written its record yet. */
export const DELIVERY_STARTING_NOTICE = "The delivery asks for your answer when it reaches a gate.";

/**
 * What it says when the start-up has stopped: the launch failed or stalled, the
 * session ended, or the bench is unavailable.
 */
export const DELIVERY_STOPPED_NOTICE =
  "The delivery reaches no gate until it runs. The Delivery tab names the cause.";

export default function SpecBenchTestBench({
  bench,
  onOpenDelivery,
}: {
  bench: Bench;
  /** Opens the bench's Delivery tab, where the start-up of the delivery shows. */
  onOpenDelivery?: (() => void) | undefined;
}) {
  const view = useDeliveryView(bench.projectId, bench.id);
  const startup = useDeliveryStartup(bench, view.data?.contract === "none");
  const head = startup && DELIVERY_STARTUP_HEAD[startup.phase];
  return (
    <section
      aria-label="Test bench"
      data-testid="specbench-testbench"
      className="flex min-h-0 flex-1 flex-col gap-4"
    >
      {startup && head && (
        <div
          role="status"
          data-testid="specbench-delivery-starting"
          data-phase={startup.phase}
          className="flex flex-wrap items-center gap-3 rounded-control border border-border bg-bg-surface px-3 py-2 text-13"
        >
          <StatusIndicator tone={head.tone} label={head.label} />
          <span className="text-text-secondary">
            {head.tone === "preparing" ? DELIVERY_STARTING_NOTICE : DELIVERY_STOPPED_NOTICE}
          </span>
          {onOpenDelivery !== undefined && (
            <Button onPress={onOpenDelivery}>Open the delivery</Button>
          )}
        </div>
      )}
      <p data-testid="specbench-read-only" className="text-13 text-text-secondary">
        {READ_ONLY_NOTICE}
      </p>
      <TestBenchPanel
        projectId={bench.projectId}
        benchId={bench.id}
        focusedSpecPath={specCasesPath(bench.focusedSpecPath)}
        benchStatus={bench.status}
        readOnly
      />
    </section>
  );
}
