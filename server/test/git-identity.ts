// The operator that git names. The server asks git on each control, in two
// processes, and for a test file that sends many controls those would take most of
// its time. A test can set another answer on `resolveGitIdentity` of `git-helpers.js`.
// Import this module before any module of the server.
import { vi } from "vitest";

export const OPERATOR = { name: "Ada Operator", email: "ada@example.test" };

vi.mock("../services/git-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/git-helpers.js")>()),
  resolveGitIdentity: vi.fn(async () => OPERATOR),
}));
