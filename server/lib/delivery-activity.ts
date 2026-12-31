// Reads what the agents of a bench's delivery do right now (DCB-FR-085), from
// the activity file that the kernel keeps in the folder of the delivery inside
// the bench workspace (see @roubo/shared/delivery-v3/activity).
//
// The activity is a view only, so nothing that is wrong with the file is an
// error for the operator: no file, an unsafe path, a file that is too large or
// one that does not match its type tells no activity.
import fs from "node:fs";
import type { Bench } from "@roubo/shared";
import {
  DELIVERY_ACTIVITY_FILE,
  DeliveryV3ActivitySchema,
  type DeliveryV3Activity,
} from "@roubo/shared/delivery-v3/activity";
import { benchDeliveryFolder } from "./delivery-record-loader.js";
import { assertRealpathWithin, resolveWithin } from "./safe-path.js";

// The file holds a few short texts for each agent, so a larger one is refused
// unread.
export const DELIVERY_ACTIVITY_MAX_BYTES = 256 * 1024;

/** The activity of the delivery of a Spec Bench, or null when no file tells one. */
export function readBenchDeliveryActivity(
  bench: Pick<Bench, "workspacePath" | "focusedSpecPath">,
  deliveryId: string,
): DeliveryV3Activity | null {
  try {
    const folder = benchDeliveryFolder(bench, deliveryId);
    const file = resolveWithin(folder, DELIVERY_ACTIVITY_FILE);
    assertRealpathWithin(folder, file, "delivery activity path");
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > DELIVERY_ACTIVITY_MAX_BYTES) return null;
    const parsed = DeliveryV3ActivitySchema.safeParse(JSON.parse(fs.readFileSync(file, "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
