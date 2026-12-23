/// <reference types="node" />
// The client tsconfig pins `types: ["vite/client"]`; this module reads
// DESIGN.md through node:fs, so it references the node types explicitly.
import { readFileSync } from "node:fs";

/** DESIGN.md, relative to the repository root, which is where Vitest runs. */
export const DESIGN_PATH = "DESIGN.md";

export interface DesignColor {
  hex: string;
  role: string;
  alpha?: number;
}

// The machine-checkable token block: the first fenced JSON block after the
// `ui-design:tokens` marker comment.
const TOKEN_BLOCK = /<!--\s*ui-design:tokens[^>]*-->\s*```json\s*\n([\s\S]*?)\n```/;

/** The text of DESIGN.md. */
export function readDesign(): string {
  return readFileSync(DESIGN_PATH, "utf8");
}

/** The `colors` object of the token block of DESIGN.md, keyed by token name. */
export function designColors(designMd: string = readDesign()): Record<string, DesignColor> {
  const block = TOKEN_BLOCK.exec(designMd);
  if (block?.[1] === undefined) throw new Error(`${DESIGN_PATH} has no token block`);
  const colors = (JSON.parse(block[1]) as { colors?: Record<string, DesignColor> }).colors;
  if (colors === undefined) throw new Error(`${DESIGN_PATH} token block has no \`colors\` object`);
  return colors;
}
