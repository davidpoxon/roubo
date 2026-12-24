// The server of a delivery journey that opens no terminal. A journey imports it
// first, before `spec-bench-server.ts`.
import { vi } from "vitest";

vi.mock("../../../server/services/terminal.js", () => ({
  getSession: vi.fn(),
}));
vi.mock("../../../server/services/state.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, updateBench: vi.fn(), loadSettings: vi.fn(() => ({})) };
});
