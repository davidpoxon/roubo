// The keychain of the system, as a map in memory. The real one belongs to the
// user of the machine, so no test may write to it. Import this module before any
// module of the server.
import { beforeEach, vi } from "vitest";

type KeychainRequest = "get" | "set" | "deleteSlot";

const slots = new Map<string, string>();
const refusals = new Map<KeychainRequest, string>();

/** What the keychain holds, and a way to make it refuse a request. */
export const keychain = {
  /** The secret of the plugin in this slot. */
  secret: (pluginId: string, slot: string) => slots.get(`${pluginId}/${slot}`),
  /** Each secret, by `<plugin>/<slot>`. */
  secrets: () => Object.fromEntries(slots),
  /** Put a secret in the keychain, as an earlier run of the app did. */
  hold: (pluginId: string, slot: string, value: string) =>
    void slots.set(`${pluginId}/${slot}`, value),
  /** Let these requests, or each request, fail with this message for the rest of the test. */
  refuse: (message: string, requests: KeychainRequest[] = ["get", "set", "deleteSlot"]) => {
    for (const request of requests) refusals.set(request, message);
  },
};

beforeEach(() => {
  slots.clear();
  refusals.clear();
});

function open(request: KeychainRequest, pluginId: string, slot: string): string {
  const refusal = refusals.get(request);
  if (refusal !== undefined) throw new Error(refusal);
  return `${pluginId}/${slot}`;
}

vi.mock("../services/credential-store.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/credential-store.js")>()),
  get: async (pluginId: string, slot: string) => slots.get(open("get", pluginId, slot)) ?? null,
  set: async (pluginId: string, slot: string, value: string) =>
    void slots.set(open("set", pluginId, slot), value),
  deleteSlot: async (pluginId: string, slot: string) =>
    void slots.delete(open("deleteSlot", pluginId, slot)),
}));
