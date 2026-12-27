import { createContext, useContext } from "react";

// Whether the views of the old Delivery tab are read-only. No kernel continues
// a delivery of the old contract (DCP-TC-091), so the Delivery tab of a bench
// turns this on, and no view below it shows a control that starts, resumes or
// changes a delivery.
export const DeliveryReadOnlyContext = createContext(false);

export function useDeliveryReadOnly(): boolean {
  return useContext(DeliveryReadOnlyContext);
}
