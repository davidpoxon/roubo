import { useMemo } from "react";
import {
  DECISION_CONTROL_KINDS,
  sentDecisions,
  type SentControl,
} from "@roubo/shared/delivery-v3/selectors/decisions";
import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import type { SentV3Control } from "./useV3Control";

/** The controls about the decision `id` that this page sent (see useV3Control). */
export function sentAbout(sent: readonly SentV3Control[], id: string): SentControl[] {
  return sent
    .filter(
      ({ request }) =>
        request.target === id &&
        (DECISION_CONTROL_KINDS as readonly string[]).includes(request.kind),
    )
    .map(({ seq, request }) => ({ seq, kind: request.kind }));
}

/**
 * The decisions of the view whose answer, accept or overturn waits for the
 * kernel: `sent` holds the controls that this page sent (see useV3Control).
 */
export function useSentDecisions(
  view: Pick<DeliveryV3View, "record" | "controls">,
  sent: readonly SentV3Control[],
): ReadonlySet<string> {
  return useMemo(
    () =>
      sentDecisions(
        view.record,
        view.controls,
        sent.map(({ seq, request }) => ({ seq, kind: request.kind, target: request.target })),
      ),
    [view.record, view.controls, sent],
  );
}
