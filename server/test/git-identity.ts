// The operator that git names, for a test file that sends many controls. The
// server asks git on each control, in two processes, and those would take most of
// the time of the file. Import this module before any module of the server.
import { vi } from "vitest";

export const OPERATOR = { name: "Ada Operator", email: "ada@example.test" };

vi.mock("../services/git-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/git-helpers.js")>()),
  resolveGitIdentity: async () => OPERATOR,
}));
