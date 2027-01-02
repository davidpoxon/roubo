// The two sides of the component broker: the connection to the plugin, and the
// services of the host that the broker and the lifecycle engine call.
import { vi } from "vitest";
import type { ResourceOwnershipEntry } from "@roubo/shared";
import type { ComposeProjectState } from "../services/docker.js";
import type { JsonRpcConnection } from "../services/plugin-rpc.js";

type Handler = (params: unknown) => unknown;

/** A connection that keeps what the host registers on it. */
export type FakeConnection = JsonRpcConnection & {
  /** The handler of each method. */
  handlers: Map<string, Handler>;
  /** The handler of each notification. */
  notifications: Map<string, Handler>;
  /** The handler of each method that has none, when the host registers one. */
  starHandler?: (method: string, params: unknown) => unknown;
};

export function makeConnection(): FakeConnection {
  const connection = {
    handlers: new Map<string, Handler>(),
    notifications: new Map<string, Handler>(),
    starHandler: undefined as FakeConnection["starHandler"],
    sendRequest: vi.fn(),
    onRequest: vi.fn(
      (method: string | NonNullable<FakeConnection["starHandler"]>, handler?: Handler) => {
        if (typeof method === "function") connection.starHandler = method;
        else if (handler) connection.handlers.set(method, handler);
      },
    ),
    onNotification: vi.fn((method: string, handler: Handler) => {
      connection.notifications.set(method, handler);
    }),
    onError: vi.fn(),
    onClose: vi.fn(),
    dispose: vi.fn(),
  };
  return connection as unknown as FakeConnection;
}

const succeeds = async () => ({ success: true, stdout: "", stderr: "" });

/** A Docker that does each thing at once and with success. */
export function makeDocker() {
  return {
    readComposeProjectState: vi.fn<() => Promise<ComposeProjectState | undefined>>(
      async () => "none",
    ),
    isStartingContainers: vi.fn(() => false),
    readComposeProjectFolders: vi.fn<() => Promise<string[]>>(async () => []),
    readComposeProjectVolumes: vi.fn<() => Promise<string[]>>(async () => []),
    composeUp: vi.fn(succeeds),
    waitForHealthy: vi.fn(async () => true),
    composeRunInit: vi.fn(succeeds),
    composeStop: vi.fn(async () => undefined),
    composeDown: vi.fn(async () => undefined),
    getContainerId: vi.fn(async () => "container-abc123"),
    getContainerStatusById: vi.fn(async () => "running" as const),
    getComposeProjectName: vi.fn(
      (projectId: string, benchId: number) => `roubo-${projectId}-bench-${benchId}`,
    ),
  };
}

/**
 * `makeDocker` that notes in `live` each compose project that it starts. `out`
 * gives what it writes and the container that it names.
 */
export function makeTrackedDocker(
  live: Set<string>,
  out: { up?: string; init?: string; containerId?: string } = {},
) {
  return {
    ...makeDocker(),
    composeUp: vi.fn(async ({ projectName }: { projectName: string }) => {
      live.add(projectName);
      return { success: true, stdout: out.up ?? "", stderr: "" };
    }),
    composeRunInit: vi.fn(async () => ({ success: true, stdout: out.init ?? "", stderr: "" })),
    getContainerId: vi.fn(async () => out.containerId ?? "container-abc123"),
  };
}

/** A process manager whose processes start with pid 4242 and stay alive. */
export function makeProcessManager() {
  return {
    startProcess: vi.fn(async () => ({ pid: 4242 })),
    runProcess: vi.fn(async () => ({ exitCode: 0, timedOut: false })),
    stopProcess: vi.fn(async () => undefined),
    getProcessStatus: vi.fn(() => ({ alive: true, exitCode: null })),
    getProcessLogs: vi.fn(() => ["line 1", "line 2"]),
    getProcessLogLines: vi.fn(() => []),
  };
}

/** The ledger of what a component started. */
export function makeLedger() {
  return {
    recordProcess: vi.fn(),
    recordComposeProject: vi.fn(),
    stopComposeProject: vi.fn(),
    stopComposeProjectForAll: vi.fn(),
    getEntry: vi.fn<() => ResourceOwnershipEntry | undefined>(),
    getAllEntries: vi.fn<() => ResourceOwnershipEntry[]>(() => []),
    isComposeProjectUpForAnother: vi.fn(() => false),
    removeComposeProject: vi.fn(),
  };
}
