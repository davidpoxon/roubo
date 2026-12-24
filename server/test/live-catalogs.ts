// Marketplace sources that a server on this machine serves, which the app reads
// over HTTP. The catalog of Roubo is on the internet, so it is out of reach here.
// Import this module before any module of the server: the stand-in holds for the
// modules that load after it.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, vi } from "vitest";
import type { MarketplaceCatalogEntry } from "@roubo/shared";

vi.mock("undici", async (importOriginal) => {
  const undici = await importOriginal<typeof import("undici")>();
  const fetch: typeof undici.fetch = async (input, init) => {
    if (new URL(String(input)).hostname !== "127.0.0.1") throw new Error("no network");
    return undici.fetch(input, init);
  };
  return { ...undici, fetch };
});

import { addSource, removeSource } from "../services/marketplace-sources-state.js";

const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

/** Register a source that lists these plugins, until the end of the test. Answers its id. */
export async function serveCatalog(entries: MarketplaceCatalogEntry[]): Promise<string> {
  const server = http.createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ schemaVersion: 1, entries }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const added = await addSource({ url: `http://127.0.0.1:${port}/catalog.json`, allowHttp: true });
  if (added.outcome !== "created") throw new Error(`the source is refused: ${added.outcome}`);
  closers.push(async () => {
    await removeSource(added.source.id);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return added.source.id;
}
