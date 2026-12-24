// The catalogs that the marketplace reads: the catalog of Roubo, which a key of
// the test signs, and the catalogs that a test adds. Import this module before
// any module of the server: its stand-ins hold for the modules that load after it.
import { afterEach, beforeAll, vi } from "vitest";
import type { MarketplaceCatalogEntry } from "@roubo/shared";
import { putOnline, takeOffline } from "./fake-network.js";

const roubo = vi.hoisted(() => ({ rootKey: "" }));

// The private half of the root key of Roubo is not in the repository.
vi.mock("../services/marketplace-integrity.js", async (importOriginal) => {
  const integrity = await importOriginal<typeof import("../services/marketplace-integrity.js")>();
  return {
    ...integrity,
    verifyKeyRing: (envelope: unknown) => integrity.verifyKeyRing(envelope, roubo.rootKey),
  };
});

import * as catalogClient from "../services/catalog-client.js";
import { invalidateSourceClient } from "../services/marketplace.js";
import {
  addSource,
  FIRST_PARTY_URL,
  listSources,
  removeSource,
} from "../services/marketplace-sources-state.js";
import { spkiPem } from "./catalog.js";
import { buildCatalog, buildKeyRing, makeKeys } from "./signed-catalog.js";

const keys = makeKeys();
roubo.rootKey = spkiPem(keys.rootPub);
let changed = false;

function putRouboOnline(entries: MarketplaceCatalogEntry[]): void {
  putOnline(FIRST_PARTY_URL, JSON.stringify(buildCatalog(keys, entries)));
  putOnline(new URL("key-ring.json", FIRST_PARTY_URL).href, JSON.stringify(buildKeyRing(keys)));
}

/** Publish the catalog of Roubo with these plugins, and let the app read it. */
export async function publish(entries: MarketplaceCatalogEntry[]): Promise<void> {
  putRouboOnline(entries);
  await catalogClient.prefetch();
  changed = true;
}

/** Take each address offline, and let the app look for the catalog of Roubo again. */
export async function goOffline(): Promise<void> {
  takeOffline();
  await catalogClient.prefetch();
  changed = true;
}

/** The body of a catalog that nobody signs. */
export const unsignedCatalog = (entries: MarketplaceCatalogEntry[]): string =>
  JSON.stringify({ schemaVersion: 1, entries });

/** Put a catalog with these plugins online, and register it as a source. Answers its id. */
export async function addCatalog(
  entries: MarketplaceCatalogEntry[],
  url = "https://acme.example/catalog.json",
): Promise<string> {
  putOnline(url, unsignedCatalog(entries));
  const added = await addSource({ url });
  if (added.outcome !== "created") throw new Error(`the source is refused: ${added.outcome}`);
  return added.source.id;
}

// Each test starts with no source, and with an empty catalog of Roubo.
beforeAll(() => putRouboOnline([]));
afterEach(async () => {
  for (const { id } of listSources()) {
    await removeSource(id);
    invalidateSourceClient(id);
  }
  takeOffline();
  putRouboOnline([]);
  if (changed) await catalogClient.prefetch();
  changed = false;
});
