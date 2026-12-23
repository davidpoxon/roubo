// @vitest-environment node
/// <reference types="node" />
// The client tsconfig pins `types: ["vite/client"]`; this test reads the
// stylesheets through node:fs, so it references the node types explicitly.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compile } from "tailwindcss";
import { TERMINAL_THEME_ROLES } from "./lib/terminal-theme-roles";

// The xterm theme in components/Terminal.tsx reads the terminal colour roles
// from script (#1323). No utility class uses most of them, so Tailwind keeps
// them in the build only because globals.css imports the tokens with
// `theme(static)`. Without it they resolve to "" at runtime and xterm silently
// falls back to its own palette. Terminal.test.tsx cannot see that, because it
// supplies the variables itself, so this test compiles globals.css the way the
// build does and reads the emitted variables back.

const root = process.cwd();
const globalsPath = resolve(root, "client/src/globals.css");
const require = createRequire(import.meta.url);

function loadStylesheet(id: string, base: string) {
  const path = id === "tailwindcss" ? require.resolve("tailwindcss/index.css") : resolve(base, id);
  return Promise.resolve({ path, base: dirname(path), content: readFileSync(path, "utf8") });
}

// Build with no utility candidates, so only variables kept for their own sake
// (static theme variables, and those other CSS references) survive.
async function buildCss(css: string): Promise<string> {
  const compiler = await compile(css, { base: dirname(globalsPath), loadStylesheet });
  return compiler.build([]);
}

// Every role that the terminal theme reads, and the `-dark` sibling that
// design-tokens/semantic-dark.css switches it to under `.dark`.
const keys = Object.values(TERMINAL_THEME_ROLES).flatMap((role) => [role, `${role}-dark`]);

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");

function declaredValue(css: string, key: string): string | undefined {
  return new RegExp(`--color-${escapeRegExp(key)}\\s*:\\s*(#[0-9a-fA-F]{6,8})\\s*;`).exec(css)?.[1];
}

describe("terminal colour roles in the built CSS (#1323)", () => {
  it("emits a value for every role that the terminal theme reads, light and dark", async () => {
    const css = await buildCss(readFileSync(globalsPath, "utf8"));
    const missing = keys.filter((key) => declaredValue(css, key) === undefined);
    expect(missing).toEqual([]);
  });
});
