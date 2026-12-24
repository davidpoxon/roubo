import { artifacts, renderSchema } from "../../scripts/generate-schema.js";

/** The JSON schema that `file` holds, generated now from its contract. */
export async function generatedSchema<T>(file: string): Promise<T> {
  const found = artifacts.find((each) => each.outPath.endsWith(`/${file}`));
  if (!found) throw new Error(`no generated artifact for ${file}`);
  return JSON.parse(await renderSchema(found.schema, found.outPath)) as T;
}
