// A fake process for each terminal session. Import this module before any module
// of the server: the fake holds for the modules that load after it.
import { vi, type Mock } from "vitest";
import { spawn } from "node-pty";
import { createMockPty, type MockPty } from "./terminal.js";

type Spawn = (...args: Parameters<typeof spawn>) => MockPty;

interface Spawned {
  file: string;
  args: string[];
  cwd: string | undefined;
  env: Record<string, string | undefined>;
  pty: MockPty;
}

vi.mock("node-pty", () => ({ spawn: vi.fn(() => createMockPty()) }));

/** `spawn` of node-pty. It starts a `createMockPty()`, until a test says what it gives. */
export const spawnMock = spawn as unknown as Mock<Spawn>;

/** The process that started last. */
export function lastPty(): MockPty {
  const last = spawnMock.mock.results.at(-1);
  if (last?.type !== "return") throw new Error("nothing was spawned");
  return last.value;
}

/** The program that started last, with its arguments, its folder, its environment and its process. */
export function lastSpawn(): Spawned {
  const last = spawnMock.mock.lastCall;
  if (!last) throw new Error("nothing was spawned");
  const [file, args, { cwd, env = {} }] = last;
  return { file, args: [args].flat(), cwd, env, pty: lastPty() };
}
