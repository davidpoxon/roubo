// The copied JSON schemas of delivery contract 3.
import fs from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { DELIVERY_V3_CONTROL_SCHEMA_ID } from "../delivery-v3/contract.js";

const SCHEMAS = path.join(import.meta.dirname, "../delivery-v3/schemas");
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i;

/** The copied schema of a control, as a check of one value. */
export function copiedControlSchema() {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  ajv.addFormat(
    "date-time",
    (value: string) => DATE_TIME.test(value) && !Number.isNaN(Date.parse(value)),
  );
  ajv.addFormat("uri", (value: string) => URL.canParse(value));
  for (const file of fs.readdirSync(SCHEMAS)) {
    ajv.addSchema(JSON.parse(fs.readFileSync(path.join(SCHEMAS, file), "utf8")) as object, file);
  }
  const validate = ajv.getSchema(DELIVERY_V3_CONTROL_SCHEMA_ID);
  if (validate === undefined) throw new Error("no copied control schema");
  return validate;
}
