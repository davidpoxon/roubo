import fs from "node:fs";
import path from "node:path";
import { BuildRecordSchema, type BuildRecord } from "./update-contracts.js";

export const BUILD_RECORD_FILENAME = "roubo-build.json";

/**
 * Reads the build record of the running build from `folder`. Gives null for a build
 * that has none, such as a build on the machine of a developer.
 *
 * Throws for a record that is not valid, so that a bad release does not pass for a
 * build with no record.
 */
export function readBuildRecord(folder: string): BuildRecord | null {
  const file = path.join(folder, BUILD_RECORD_FILENAME);
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    return BuildRecordSchema.parse(JSON.parse(text));
  } catch (cause) {
    throw new Error(`The build record ${file} is not valid`, { cause });
  }
}
