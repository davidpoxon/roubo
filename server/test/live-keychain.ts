// The keychain of the system, as a map in memory. The real one belongs to the
// user of the machine, so no test may write to it. Import this module before any
// module of the server.
import { beforeEach, vi } from "vitest";

const slots = new Map<string, string>();
let failure = "";

/** What the keychain holds, and a way to make it refuse each request. */
export const keychain = {
  /** The secret of the plugin in this slot. */
  secret: (pluginId: string, slot: string) => slots.get(`${pluginId}/${slot}`),
  /** Put a secret in the keychain, as an earlier run of the app did. */
  hold: (pluginId: string, slot: string, value: string) =>
    void slots.set(`${pluginId}/${slot}`, value),
  /** Let each request fail with this message, for the rest of the test. */
  refuse: (message: string) => void (failure = message),
};

beforeEach(() => {
  slots.clear();
  failure = "";
});

function open(pluginId: string, slot: string): string {
  if (failure) throw new Error(failure);
  return `${pluginId}/${slot}`;
}

vi.mock("../services/credential-store.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/credential-store.js")>()),
  get: async (pluginId: string, slot: string) => slots.get(open(pluginId, slot)) ?? null,
  set: async (pluginId: string, slot: string, value: string) =>
    void slots.set(open(pluginId, slot), value),
  deleteSlot: async (pluginId: string, slot: string) => void slots.delete(open(pluginId, slot)),
}));
