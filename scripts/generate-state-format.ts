// generate:state-format pipeline.
//
// Writes the ledger of the state format, which the guard `lint:state-format`
// compares with the code and with `main`:
//
//   - schema/state-format.json: the head format and each numbered step.
//   - schema/state-format/<id>.json: for each covered state file, where it is and
//     the JSON Schema of its zod schema.
//
// Run with: npm run generate:state-format  (executes via tsx, the repo's TS runner)

import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import prettier from "prettier";
import { z } from "zod";
import { COVERED_FILES, type CoveredFile } from "../shared/state-model/covered-files.ts";
import { HEAD_FORMAT, STEPS } from "../shared/state-steps/registry.ts";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** The paths below the root of the repository, as git names them. */
export const LEDGER_FILE = "schema/state-format.json";
export const RENDER_DIR = "schema/state-format";

export interface Ledger {
  head: number;
  steps: {
    to: number;
    root: string;
    /** Why the step has no way back, or null when it has one. */
    oneWay: string | null;
    /** What the user loses with the way back. It is empty for a one-way step. */
    drops: readonly string[];
  }[];
}

export type Render = Omit<CoveredFile, "id" | "schema"> & { schema: unknown };

/** The ledger of the steps in the code. */
export function liveLedger(): Ledger {
  return {
    head: HEAD_FORMAT,
    steps: STEPS.map(({ to, root, oneWay, drops }) => ({
      to,
      root,
      oneWay: oneWay ?? null,
      drops: drops ?? [],
    })),
  };
}

/** The render of each covered state file in the code, by its id. */
export function liveRenders(): Map<string, Render> {
  return new Map(
    COVERED_FILES.map(({ id, schema, ...place }) => [
      id,
      {
        ...place,
        schema: z.toJSONSchema(schema, {
          target: "draft-2020-12",
          // What a read accepts. The output of zod does not show a strict object.
          // It does not show the result of a transform, a codec or a pipe, so a
          // covered schema must not use one.
          io: "input",
          // A description, and the order of these two lists, say nothing about the shape.
          override: ({ jsonSchema }) => {
            delete jsonSchema.description;
            jsonSchema.required?.sort();
            jsonSchema.enum?.sort();
          },
        }),
      },
    ]),
  );
}

async function write(file: string, content: unknown): Promise<void> {
  const outPath = join(repoRoot, file);
  const options = await prettier.resolveConfig(outPath);
  writeFileSync(
    outPath,
    await prettier.format(JSON.stringify(content), { ...options, parser: "json" }),
  );
  console.log(`Wrote ${outPath}`);
}

async function generate(): Promise<void> {
  const renders = liveRenders();
  mkdirSync(join(repoRoot, RENDER_DIR), { recursive: true });
  for (const name of readdirSync(join(repoRoot, RENDER_DIR))) {
    if (!renders.has(name.replace(/\.json$/, ""))) rmSync(join(repoRoot, RENDER_DIR, name));
  }
  await write(LEDGER_FILE, liveLedger());
  for (const [id, render] of renders) await write(`${RENDER_DIR}/${id}.json`, render);
}

// Run the pipeline only when executed directly, never on import: the guard
// imports this module and must not write files.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await generate();
}
