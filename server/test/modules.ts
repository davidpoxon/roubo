import { vi } from "vitest";

/** Import a module again, with nothing that it kept from before. */
export async function freshly<T>(load: () => Promise<T>): Promise<T> {
  vi.resetModules();
  return load();
}
