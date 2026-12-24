import { vi } from "vitest";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import type { Dirent } from "node:fs";
import type { RouboConfig, RegisteredProject, Bench, PersistedBench } from "@roubo/shared";
import { DEFAULT_PROJECT_SETTINGS } from "@roubo/shared";
import { makeConfig } from "../../shared/test/config.js";

export { makeConfig };

export function makeProject(overrides?: Partial<RegisteredProject>): RegisteredProject {
  return {
    id: "test-project",
    repoPath: "/repos/test-project",
    config: makeConfig(),
    configValid: true,
    settings: DEFAULT_PROJECT_SETTINGS,
    ...overrides,
  };
}

export function makeBench(overrides?: Partial<Bench>): Bench {
  return {
    id: 1,
    projectId: "test-project",
    branch: "bench-1",
    workspacePath: "/home/.roubo/workspaces/test-project/bench-1",
    status: "idle",
    ports: { backend: 5000 },
    components: {
      backend: { name: "backend", status: "stopped", setupComplete: true },
    },
    createdAt: "2026-01-01T00:00:00.000Z",
    provisioningSteps: [],
    teardownSteps: [],
    notifications: [],
    ...overrides,
  };
}

/** The config of the project `demo`: one process component on port 3000. */
export function makeDemoConfig(overrides?: Partial<RouboConfig>): RouboConfig {
  return makeConfig({
    project: { name: "demo", displayName: "Demo", repo: "acme/demo" },
    components: { server: { plugin: { id: "process" }, config: { command: "npm start" } } },
    ports: { server: { base: 3000 } },
    ...overrides,
  });
}

/** An active spec bench on the spec `fixture-spec`, which starts its own delivery session. */
export function makeSpecBench(workspacePath: string, overrides?: Partial<Bench>): Bench {
  return makeBench({
    id: 4,
    projectId: "demo",
    status: "active",
    variant: "specbench",
    workspacePath,
    focusedSpecPath: "/repo/.specifications/fixture-spec",
    deliveryBindMode: "launch",
    ...overrides,
  });
}

export function makePersistedBench(overrides?: Partial<PersistedBench>): PersistedBench {
  return {
    id: 1,
    projectId: "test-project",
    branch: "bench-1",
    workspacePath: "/home/.roubo/workspaces/test-project/bench-1",
    ports: { backend: 5000 },
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

export function makeDirent(name: string, isFile: boolean): Dirent {
  return {
    name,
    isFile: () => isFile,
    isDirectory: () => !isFile,
    isBlockDevice: () => false,
    isCharacterDevice: () => false,
    isFIFO: () => false,
    isSocket: () => false,
    isSymbolicLink: () => false,
    parentPath: "",
    path: "",
  } as Dirent;
}

export function createMockChild(
  pid = 1234,
  options?: { withStdin?: boolean },
): ChildProcess & EventEmitter {
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  const stdin = options?.withStdin
    ? Object.assign(new EventEmitter(), { write: vi.fn(), end: vi.fn() })
    : null;
  return Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr,
    stdio: [stdin, stdout, stderr, null, null],
    pid,
    killed: false,
    connected: false,
    exitCode: null,
    signalCode: null,
    spawnargs: [],
    spawnfile: "",
    kill: vi.fn(),
    send: vi.fn(),
    disconnect: vi.fn(),
    unref: vi.fn(),
    ref: vi.fn(),
    [Symbol.dispose]: vi.fn(),
  }) as unknown as ChildProcess & EventEmitter;
}
