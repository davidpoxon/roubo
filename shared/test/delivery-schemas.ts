// The copied JSON schemas of delivery contract 3.
import fs from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import {
  DELIVERY_V3_CONTRACT,
  DELIVERY_V3_READ_CONTRACT,
  type DeliveryV3ReadContract,
} from "../delivery-v3/contract.js";

const SCHEMAS = path.join(import.meta.dirname, "../delivery-v3/schemas");
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i;

/** The copied schema of a control of `contract`, as a check of one value. */
export function copiedControlSchema(contract: DeliveryV3ReadContract = DELIVERY_V3_CONTRACT) {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  ajv.addFormat(
    "date-time",
    (value: string) => DATE_TIME.test(value) && !Number.isNaN(Date.parse(value)),
  );
  ajv.addFormat("uri", (value: string) => URL.canParse(value));
  // The copies of the newest contract are in the folder itself, and those of an
  // older one in a folder with its version.
  const folder = contract === DELIVERY_V3_READ_CONTRACT ? SCHEMAS : path.join(SCHEMAS, contract);
  for (const file of fs.readdirSync(folder).filter((name) => name.endsWith(".json"))) {
    ajv.addSchema(JSON.parse(fs.readFileSync(path.join(folder, file), "utf8")) as object, file);
  }
  const validate = ajv.getSchema("delivery-control.schema.json");
  if (validate === undefined) throw new Error("no copied control schema");
  return validate;
}
