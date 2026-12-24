// The network of the marketplace and of the plugin installer. `fetch` of undici
// answers the pages that a test puts online, or what the test sets on
// `vi.mocked(fetch)`. Each other page is out of reach. A host name has the IP
// address that a test gives it, or none. Import this module before any module of the server: its stand-ins
// hold for the modules that load after it.
import { afterEach, vi } from "vitest";

interface Page {
  body: string | Uint8Array;
  /** The token that a request must carry. */
  credential?: string;
}

const web = vi.hoisted(() => ({
  pages: new Map<string, Page>(),
  requests: [] as string[],
  addresses: new Map<string, string>(),
}));

vi.mock("node:dns/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:dns/promises")>()),
  // The server asks for all the addresses of a name.
  lookup: async (host: string) => {
    const address = web.addresses.get(host);
    if (address === undefined) throw new Error("no network");
    return [{ address, family: address.includes(":") ? 6 : 4 }];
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
  return { ...undici, fetch: vi.fn(fetch) };
});

/** Put these bytes at an address. With a `credential`, only a request that carries it gets them. */
export function putOnline(url: string, body: Page["body"], credential?: string): void {
  web.pages.set(url, { body, credential });
}

/** Give a host name this IP address, for the rest of the test. */
export function resolveTo(host: string, address: string): void {
  web.addresses.set(host, address);
}

/** Take each page offline. */
export function takeOffline(): void {
  web.pages.clear();
}

/** The address of each request since the start of the test, in order. */
export const requests: readonly string[] = web.requests;

afterEach(() => {
  web.requests.length = 0;
  web.addresses.clear();
});
