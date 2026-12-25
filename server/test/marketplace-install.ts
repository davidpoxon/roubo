// An install from the marketplace: the artifact that a source serves, its
// catalog, and what the installer leaves on the disk. `fakeDownload` needs a test
// file that imports `fake-network.ts` first, and `serveCatalogs` one that mocks
// `catalog-client`.
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import * as tar from "tar";
import { fetch } from "undici";
import { afterAll, vi } from "vitest";
import type { MarketplaceCatalogEntry } from "@roubo/shared";
import * as catalogClient from "../services/catalog-client.js";
import { computePackageDigest } from "../services/marketplace-integrity.js";
import { addSource } from "../services/marketplace-sources-state.js";
import * as pluginInstaller from "../services/plugin-installer.js";

/** Run this while the installer cannot make a folder for a new plugin. */
export async function whileStagingFails(action: () => Promise<void>): Promise<void> {
  const staging = pluginInstaller.__test.stagingRoot();
  await rm(staging, { recursive: true, force: true });
  await writeFile(staging, "");
  try {
    await action();
  } finally {
    await rm(staging);
  }
}

const tmpDirs: string[] = [];

/** A new temporary directory, which goes away after the last test of the file. */
export async function trackTmp(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterAll(async () => {
  for (const dir of tmpDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

export interface Artifact {
  /** The unpacked artifact. */
  dir: string;
  /** The gzipped tarball that a release serves. */
  tgz: string;
  /** The digest that the installer computes, and that a true catalog declares. */
  digest: string;
}

/** Build a plugin as its author releases it. `files` add to the four that each release has. */
export async function buildArtifact(
  id: string,
  version: string,
  manifest: string,
  files: Record<string, string> = {},
): Promise<Artifact> {
  const dir = await trackTmp("roubo-artifact-");
  const contents: Record<string, string> = {
    "roubo-plugin.yaml": manifest,
    "dist/index.js": `module.exports = { plugin: { id: '${id}' } };\n`,
    "package.json": `${JSON.stringify({ name: id, version, type: "commonjs", main: "dist/index.js" }, null, 2)}\n`,
    "README.md": `# ${id}\n`,
    ...files,
  };
  for (const [name, content] of Object.entries(contents)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await writeFile(path.join(dir, name), content, "utf8");
  }
  const tgz = path.join(await trackTmp("roubo-artifact-tgz-"), "asset.tgz");
  await tar.c({ gzip: true, file: tgz, cwd: dir }, Object.keys(contents));
  return { dir, tgz, digest: await computePackageDigest(dir) };
}

/** Serve the tarball for each download. Each call opens it again, because a stream is read once. */
export function fakeDownload(tgz: string): void {
  vi.mocked(fetch).mockImplementation(
    async () =>
      ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        body: createReadStream(tgz),
      }) as unknown as Awaited<ReturnType<typeof fetch>>,
  );
}

/** What waits for a consent, or was left behind. */
export async function listStaging(): Promise<string[]> {
  return readdir(pluginInstaller.__test.stagingRoot()).catch(() => []);
}

/** A catalog with these entries, as the network gives it. */
export function catalogOf(...entries: MarketplaceCatalogEntry[]) {
  return {
    entries,
    skippedEntries: 0,
    source: "network" as const,
    fetchedAt: "2026-07-01T00:00:00.000Z",
  };
}

/** An entry whose plugin is a tarball at `assetUrl`. Give it the digest of the artifact. */
export function releaseEntry(
  assetUrl: string,
  entry: Pick<MarketplaceCatalogEntry, "id" | "name" | "kind" | "version"> &
    Partial<MarketplaceCatalogEntry>,
): MarketplaceCatalogEntry {
  return {
    summary: "A plugin that is published as a built artifact.",
    source: { type: "release", assetUrl, sha256: "sha256-asset" },
    provenance: "github.com/davidpoxon/roubo-plugins",
    integrity: "",
    verified: true,
    ...entry,
  };
}

/** Serve these entries as the first-party catalog, and `thirdParty` as the one of each other source. */
export function serveCatalogs(
  firstParty: MarketplaceCatalogEntry[],
  thirdParty?: MarketplaceCatalogEntry[],
): void {
  vi.mocked(catalogClient.getVerifiedCatalog).mockResolvedValue(catalogOf(...firstParty));
  if (!thirdParty) return;
  vi.mocked(catalogClient.createThirdPartyCatalogClient).mockReturnValue({
    getCatalog: async () => catalogOf(...thirdParty),
  });
}

/** Register a third-party source, and give its id. A second time gives the same id. */
export async function registerSource(source: Parameters<typeof addSource>[0]): Promise<string> {
  const result = await addSource(source);
  if (result.outcome === "invalid-url") throw new Error(`the registry refused ${source.url}`);
  return result.source.id;
}
