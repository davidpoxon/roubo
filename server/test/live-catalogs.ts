// The internet as the marketplace sees it: the catalog of Roubo, which a key of
// the test signs, and the catalogs and releases that a test puts online. Each
// other address is out of reach. Import this module before any module of the
// server: its stand-ins hold for the modules that load after it.
import { afterEach, beforeAll, vi } from "vitest";
import type { MarketplaceCatalogEntry } from "@roubo/shared";

interface Page {
  body: string | Uint8Array;
  /** The token that a request must carry. */
  credential?: string;
}

const web = vi.hoisted(() => ({
  pages: new Map<string, Page>(),
  requests: [] as string[],
  rootKey: "",
}));

vi.mock("node:dns/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:dns/promises")>()),
  lookup: async () => {
    throw new Error("no network");
  },
}));

vi.mock("undici", async (importOriginal) => {
  const undici = await importOriginal<typeof import("undici")>();
  const fetch: typeof undici.fetch = async (input, init) => {
    const url = String(input);
    web.requests.push(url);
    const page = web.pages.get(url);
    if (!page) throw new Error("no network");
    const token = new undici.Headers(init?.headers).get("authorization");
    const refused = page.credential !== undefined && token !== `Bearer ${page.credential}`;
    return refused ? new undici.Response(null, { status: 401 }) : new undici.Response(page.body);
  };
  return { ...undici, fetch };
});

// The private half of the root key of Roubo is not in the repository.
vi.mock("../services/marketplace-integrity.js", async (importOriginal) => {
  const integrity = await importOriginal<typeof import("../services/marketplace-integrity.js")>();
  return {
    ...integrity,
    verifyKeyRing: (envelope: unknown) => integrity.verifyKeyRing(envelope, web.rootKey),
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
web.rootKey = spkiPem(keys.rootPub);
let changed = false;

/** Put these bytes at an address. With a `credential`, only a request that carries it gets them. */
export function putOnline(url: string, body: Page["body"], credential?: string): void {
  web.pages.set(url, { body, credential });
}

/** The address of each request since the start of the test, in order. */
export const requests: readonly string[] = web.requests;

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
  web.pages.clear();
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
  web.pages.clear();
  putRouboOnline([]);
  if (changed) await catalogClient.prefetch();
  changed = false;
  web.requests.length = 0;
});
