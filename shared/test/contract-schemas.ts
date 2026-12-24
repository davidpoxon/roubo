import { readFileSync } from "node:fs";
import { join } from "node:path";
import { artifacts, renderSchema, repoRoot } from "../../scripts/generate-schema.js";

/** The JSON schema that `file` holds, generated now from its contract. */
export async function generatedSchema<T>(file: string): Promise<T> {
  const found = artifacts.find((each) => each.outPath.endsWith(`/${file}`));
  if (!found) throw new Error(`no generated artifact for ${file}`);
  return JSON.parse(await renderSchema(found.schema, found.outPath)) as T;
}

/** The text of the committed baseline of the schema `file`. */
export function baselineText(file: string): string {
  const baseline = file.replace(".schema.json", ".baseline.schema.json");
  return readFileSync(
    join(repoRoot, "shared", "__fixtures__", "contract-baselines", baseline),
    "utf8",
  );
}
