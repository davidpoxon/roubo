// The Delivery tab with the notification stream of the server, for a test that
// gives the answers of the server (`fake-server.ts`).
import type { Bench } from "@roubo/shared";
import DeliveryTabPanel from "../components/delivery/DeliveryTabPanel";
import { useNotificationStream } from "../hooks/useNotificationStream";

/** The Delivery tab of `bench` on a page that listens to the stream. */
export function StreamedDeliveryTab({ bench }: { bench: Bench }) {
  useNotificationStream();
  return <DeliveryTabPanel bench={bench} />;
}
