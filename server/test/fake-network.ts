// The network of the marketplace and of the plugin installer. `fetch` of undici
// answers the pages that a test puts online, or what the test sets on
// `vi.mocked(fetch)`. Each other address is out of reach, and no host name has
// an address. Import this module before any module of the server: its stand-ins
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
  return { ...undici, fetch: vi.fn(fetch) };
});

/** Put these bytes at an address. With a `credential`, only a request that carries it gets them. */
export function putOnline(url: string, body: Page["body"], credential?: string): void {
  web.pages.set(url, { body, credential });
}

/** Take each address offline. */
export function takeOffline(): void {
  web.pages.clear();
}

/** The address of each request since the start of the test, in order. */
export const requests: readonly string[] = web.requests;

afterEach(() => {
  web.requests.length = 0;
});
