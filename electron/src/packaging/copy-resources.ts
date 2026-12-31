import { cp, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

export interface CopyResourcesOptions {
  repoRoot: string;
  electronRoot: string;
}

export async function copyResources({
  repoRoot,
  electronRoot,
}: CopyResourcesOptions): Promise<void> {
  const serverDist = path.join(repoRoot, "server", "dist");
  const clientDist = path.join(repoRoot, "client", "dist");
  const schemaDir = path.join(repoRoot, "schema");

  await assertDir(serverDist, "server/dist not found — run `npm run build` from repo root first");
  await assertDir(clientDist, "client/dist not found — run `npm run build` from repo root first");
  await assertDir(schemaDir, "schema/ not found — expected at repo root");

  const resourcesDir = path.join(electronRoot, "resources");
  const destServer = path.join(resourcesDir, "server", "dist");
  const destClient = path.join(resourcesDir, "client", "dist");
  const destSchema = path.join(resourcesDir, "schema");

  await rm(path.join(resourcesDir, "server"), { recursive: true, force: true });
  await rm(path.join(resourcesDir, "client"), { recursive: true, force: true });
  await rm(destSchema, { recursive: true, force: true });
  // Defensive: never carry a stale plugin-source or seed dir from an earlier
  // build into the packaged app. The app ships no first-party plugin artifacts:
  // first-party plugins are served from the NETWORK catalog only (the SEED
  // channel was retired, #993).
  await rm(path.join(resourcesDir, "plugins"), { recursive: true, force: true });
  await rm(path.join(resourcesDir, "seed"), { recursive: true, force: true });

  await cp(serverDist, destServer, { recursive: true, dereference: true });
  await cp(clientDist, destClient, { recursive: true, dereference: true });
  await cp(schemaDir, destSchema, { recursive: true, dereference: true });
}

/** What the page of the recovery window reads from the client, below the root of the repository. */
export const RECOVERY_FONTS = path.join("client", "src", "assets", "fonts");

/**
 * The design tokens as plain CSS. The client gives `tokens.tailwind.css` to Tailwind, and a
 * browser ignores its `@theme` block.
 */
export async function recoveryTokens(repoRoot: string): Promise<string> {
  const read = (file: string) => readFile(path.join(repoRoot, "design-tokens", file), "utf8");
  const [tokens, dark] = await Promise.all([
    read("tokens.tailwind.css"),
    read("semantic-dark.css"),
  ]);
  return `${tokens.replace("@theme {", ":root {")}\n${dark}`;
}

/**
 * Complete the page of the recovery window in `electron/dist/recovery`, where the compiler
 * put its script. The page is then beside the main process in the packaged app and in a
 * checkout, and needs no server and no other file.
 */
export async function copyRecoveryPage({
  repoRoot,
  electronRoot,
}: CopyResourcesOptions): Promise<void> {
  const source = path.join(electronRoot, "src", "recovery");
  const target = path.join(electronRoot, "dist", "recovery");
  for (const file of ["recovery.html", "recovery.css"]) {
    await cp(path.join(source, file), path.join(target, file));
  }
  await cp(path.join(repoRoot, RECOVERY_FONTS), path.join(target, "fonts"), { recursive: true });
  await writeFile(path.join(target, "recovery-tokens.css"), await recoveryTokens(repoRoot));
}

async function assertDir(dir: string, message: string): Promise<void> {
  try {
    const s = await stat(dir);
    if (!s.isDirectory()) throw new Error();
  } catch {
    throw new Error(message);
  }
}
