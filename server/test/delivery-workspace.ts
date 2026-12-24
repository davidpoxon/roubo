// The files that a delivery keeps in the workspace of a bench.
import fs from "node:fs";
import path from "node:path";

const RECORD_FILE = "delivery-observation.json";

/** Write `record` as the delivery record of `specFolder`, which it makes when it is not there. */
export function writeDeliveryRecord(specFolder: string, record: unknown): void {
  fs.mkdirSync(specFolder, { recursive: true });
  fs.writeFileSync(path.join(specFolder, RECORD_FILE), `${JSON.stringify(record, null, 2)}\n`);
}

let written = 0;

/**
 * `writeDeliveryRecord` with a later file time on each call. A reader that
 * compares the time of the file reads each record, also two of one millisecond.
 */
export function writeNextDeliveryRecord(specFolder: string, record: unknown): void {
  writeDeliveryRecord(specFolder, record);
  written += 1;
  const time = new Date(Date.now() + written * 1000);
  fs.utimesSync(path.join(specFolder, RECORD_FILE), time, time);
}
