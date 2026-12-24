import { vi } from "vitest";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import type { Dirent } from "node:fs";
import type { RouboConfig, RegisteredProject, Bench, PersistedBench } from "@roubo/shared";
import { DEFAULT_PROJECT_SETTINGS } from "@roubo/shared";

export function makeConfig(overrides?: Partial<RouboConfig>): RouboConfig {
  return {
    project: {
      name: "test-project",
      displayName: "Test Project",
      type: "web",
      repo: "org/test-project",
    },
    layout: { type: "single-repo" },
    components: {
      // The canonical components-map entry is now a plugin binding (#652). The
      // legacy inline fields (`type` / `command` / `docker` / ...) are still
      // carried on many bench-manager fixtures because that behavioural dispatch
      // has not moved onto the plugin contract yet (#663, F1.11); they ride the
      // `ComponentBinding` transition shim. This default stays binding-only so it
      // round-trips through the strict zod schema in config-parser tests.
      backend: {
        plugin: { id: "process" },
        config: { command: "dotnet run --project src/Api/Api.csproj" },
      },
    },
    ports: {
      backend: { base: 5000 },
    },
    benches: { max: 5 },
    ...overrides,
  };
}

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
  const proc = new EventEmitter() as ChildProcess & EventEmitter;
  proc.stdout = new EventEmitter() as any;
  proc.stderr = new EventEmitter() as any;
  if (options?.withStdin) {
    const stdin = new EventEmitter() as any;
    stdin.write = vi.fn();
    stdin.end = vi.fn();
    proc.stdin = stdin;
  } else {
    proc.stdin = null as any;
  }
  proc.stdio = [proc.stdin, proc.stdout, proc.stderr, null, null] as any;
  proc.pid = pid;
  proc.killed = false;
  proc.connected = false;
  proc.exitCode = null;
  proc.signalCode = null;
  proc.spawnargs = [];
  proc.spawnfile = "";
  proc.kill = vi.fn();
  proc.send = vi.fn();
  proc.disconnect = vi.fn();
  proc.unref = vi.fn();
  proc.ref = vi.fn();
  proc[Symbol.dispose] = vi.fn();
  return proc;
}
