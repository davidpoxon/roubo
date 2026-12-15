import type { DeliveryV3View } from "@roubo/shared/delivery-v3/view";
import V3Header from "./V3Header";
import V3MainSession from "./V3MainSession";
import V3NeedsYou from "./V3NeedsYou";
import V3Rail from "./V3Rail";
import V3StackBoard from "./V3StackBoard";

// The Delivery tab of a delivery of contract 3 (DCB-FR-007). Its regions keep
// the order of the `delivery` screen: the header, the line "Main session" and
// the strip of what needs the operator across the tab, then the stack board
// with the rail beside it (under it on a narrow tab). Each region has its own
// component, so a later unit changes only its own region. Each fact comes
// from the view, which comes from the record file.

export default function V3DeliveryTab({ view }: { view: DeliveryV3View }) {
  return (
    <div data-testid="v3-delivery-tab" className="flex min-h-0 flex-col gap-4">
      <V3Header record={view.record} />
      <V3MainSession view={view} />
      <V3NeedsYou record={view.record} />
      <div className="flex min-h-0 flex-col items-start gap-4 lg:flex-row">
        <V3StackBoard record={view.record} />
        <V3Rail record={view.record} />
      </div>
    </div>
  );
}
