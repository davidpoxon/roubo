import type { DeliveryV3LayerState } from "@roubo/shared/delivery-v3/contract";
import type { StatusTone } from "../ui/styles";

// The tone of the status indicator of each state of a layer (DCB-WU-002), for
// the layer of the board and the title of the merge view (DCB-WU-029).
export const LAYER_STATE_TONE: Record<DeliveryV3LayerState, StatusTone> = {
  planned: "idle",
  open: "preparing",
  published: "preparing",
  ready: "active",
  merged: "idle",
  conflict: "error",
};
