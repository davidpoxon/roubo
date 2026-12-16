// Whether the operator can merge a layer now (DCB-WU-002).
//
// A layer can merge when the kernel marks it `ready` and it stands on the
// trunk (`base` is null). Nothing else of the record changes the answer: a
// stopped host or the phase `wound_down` leaves a ready layer on the trunk
// mergeable, since the merge is the operator's act on the forge, not the
// kernel's.

import type { DeliveryV3Layer } from "../contract";

export function canMerge(layer: Pick<DeliveryV3Layer, "state" | "base">): boolean {
  return layer.state === "ready" && layer.base === null;
}
