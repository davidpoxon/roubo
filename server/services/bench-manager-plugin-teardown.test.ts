// What ends a bench takes away what an imperative component plugin started in it (#2047). The
// broker and the ledger are the real ones. Docker is a stand-in that keeps the compose projects.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { BrokerContext, PersistedState, ResourceOwnershipEntry } from "@roubo/shared";
import {
  useBenchManager,
  benchManager,
  stateService,
  dockerService,
  processManager,
  ledgerService,
  fs,
  execModule,
  pluginManager,
  imperativeRecord,
  setupProcessMocks,
  setupExistingBench,
} from "../test/bench-manager.js";
import { makeConfig, makePersistedBench } from "../test/fixtures.js";
import { makeConnection } from "../test/plugin-broker.js";
import { oneTurn } from "../test/waits.js";
import { expectConsole } from "../../shared/test/console.js";
import { need } from "../../shared/test/items.js";

useBenchManager();

const PROJECT = "test-project";
const WORKSPACE = "/home/.roubo/workspaces/test-project/bench-1";
const STACK = "tunnel-stack";
const NO_DOCKER = "Cannot connect to the Docker daemon";

type Hook = "start" | "stop" | "cleanup";
type HookContext = { projectId: string; benchId: number; workspacePath: string };

/** What Docker has of a compose project. */
interface Stack {
  /** The folder that each container was started from. */
  folders: string[];
  /** The name of each volume, and when Docker created it. */
  volumes?: string[];
  isUp: boolean;
  /** A volume of the project that no container of it mounts. */
  hasUnmountedVolume?: boolean;
}

let docker: Map<string, Stack>;
let isDockerOn: boolean;
let hooks: Record<Hook, (context: HookContext) => unknown>;
let hookCalls: Hook[];
let isPluginOn: boolean;
/** A call of the plugin to the host, as the SDK sends it from a hook. */
let host: (method: string, context: HookContext, params: object) => Promise<unknown>;

/** The broker context that the plugin has for a bench now. */
let contextOf: (benchId: number) => BrokerContext | undefined;

const up = (context: HookContext, projectName = STACK) =>
  host("host.docker.composeUp", context, {
    projectName,
    composeFile: "compose.yml",
    cwd: context.workspacePath,
    service: "tunnel",
  });

const initRun = (context: HookContext) =>
  host("host.docker.composeRunInit", context, {
    projectName: STACK,
    composeFile: "compose.yml",
    cwd: context.workspacePath,
    initService: "init",
  });

function askDocker(): void {
  if (!isDockerOn) throw new Error(NO_DOCKER);
}

function row(benchId = 1): ResourceOwnershipEntry | undefined {
  return ledgerService.getEntry("process", PROJECT, benchId);
}

const start = (benchId = 1) => benchManager.startComponent(PROJECT, benchId, "backend");
const bench = (benchId = 1) => need(benchManager.getBench(PROJECT, benchId), `bench ${benchId}`);

async function clear(benchId = 1): Promise<void> {
  benchManager.teardownBench(PROJECT, benchId);
  await vi.waitFor(() => expect(benchManager.getBench(PROJECT, benchId)).toBeUndefined());
}

async function retry(): Promise<void> {
  bench().error = "workspace error";
  await benchManager.cleanupAndRetryBench(PROJECT, 1);
}

async function forceUnregister(): Promise<void> {
  expectConsole("warn", "repository /repos/test-project is missing, so bench 1's workspace");
  await benchManager.removeProjectBenchWorkspaces(PROJECT, "/repos/test-project", []);
}

const TEARDOWNS: [string, () => Promise<void>][] = [
  ["Clear", clear],
  ["Cleanup & Retry", retry],
  ["a forced removal of the project", forceUnregister],
];

beforeEach(async () => {
  docker = new Map();
  isDockerOn = true;
  isPluginOn = true;
  hookCalls = [];
  hooks = { start: (context) => up(context), stop: () => {}, cleanup: () => {} };

  setupExistingBench();
  setupProcessMocks();
  const real = await vi.importActual<typeof ledgerService>("./resource-ownership-ledger.js");
  for (const name of Object.keys(real) as (keyof typeof real)[]) {
    vi.mocked<(...args: never[]) => unknown>(ledgerService[name]).mockImplementation(real[name]);
  }
  useLedgerOver({ benches: [makePersistedBench()] });
  benchManager.initialize();

  vi.mocked(dockerService.getComposeProjectName).mockImplementation(
    (projectId, benchId) => `roubo-${projectId}-bench-${benchId}`,
  );
  vi.mocked(stateService.getWorkspacesDir).mockReturnValue("/home/.roubo/workspaces");
  vi.mocked(stateService.isLeftOutBench).mockReturnValue(false);
  vi.mocked(stateService.getLeftOutWorkspaces).mockReturnValue([]);
  vi.mocked(fs.realpathSync).mockImplementation(String);
  vi.mocked(dockerService.isStartingContainers).mockReturnValue(false);
  vi.mocked(dockerService.readComposeProjectState).mockImplementation(async (name) => {
    if (!isDockerOn) return undefined;
    const stack = docker.get(name);
    return stack ? (stack.isUp ? "up" : "stopped") : "none";
  });
  vi.mocked(dockerService.readComposeProjectFolders).mockImplementation(async (name) => {
    askDocker();
    return docker.get(name)?.folders ?? [];
  });
  vi.mocked(dockerService.composeUp).mockImplementation(async ({ projectName, cwd }) => {
    if (!isDockerOn) return { success: false, error: NO_DOCKER, stdout: "", stderr: "" };
    const folders = docker.get(projectName)?.folders ?? [];
    docker.set(projectName, {
      ...docker.get(projectName),
      folders: [...folders, cwd],
      volumes: docker.get(projectName)?.volumes ?? ["data at 1"],
      isUp: true,
    });
    return { success: true, stdout: "", stderr: "" };
  });
  vi.mocked(dockerService.stopRunningContainers).mockImplementation(async (name) => {
    askDocker();
    const stack = docker.get(name);
    if (stack) stack.isUp = false;
  });
  vi.mocked(dockerService.hasUnmountedVolumes).mockImplementation(async (name) => {
    askDocker();
    return docker.get(name)?.hasUnmountedVolume === true;
  });
  // It removes its container, and leaves the network and the volume.
  vi.mocked(dockerService.composeRunInit).mockImplementation(async ({ projectName }) => {
    docker.set(projectName, { folders: [], volumes: ["data at 1"], isUp: false });
    return { success: true, stdout: "", stderr: "" };
  });
  vi.mocked(dockerService.readComposeProjectVolumes).mockImplementation(async (name) => {
    askDocker();
    return docker.get(name)?.volumes ?? [];
  });
  const takeDown = async (name: string) => {
    askDocker();
    docker.delete(name);
  };
  vi.mocked(dockerService.composeDown).mockImplementation(takeDown);
  vi.mocked(dockerService.composeDownByProject).mockImplementation(async (name, options) => {
    const stack = docker.get(name);
    await takeDown(name);
    if (stack && options?.keepVolumes) docker.set(name, { ...stack, folders: [], isUp: false });
  });

  const { registerBrokerHandlers } = await import("./component-broker.js");
  const contexts = new Map<number, Parameters<typeof pluginManager.registerBrokerContext>[1]>();
  contextOf = (id) => contexts.get(id);
  vi.mocked(pluginManager.registerBrokerContext).mockImplementation((_plugin, context) => {
    contexts.set(context.benchId, context);
  });
  vi.mocked(pluginManager.unregisterBrokerContextsOfBench).mockImplementation((_project, id) => {
    contexts.delete(id);
  });
  const connection = makeConnection();
  registerBrokerHandlers(connection, (benchId) => contexts.get(benchId) ?? null, {
    docker: dockerService,
    processManager,
    ledger: ledgerService,
  });
  host = async (method, { projectId, benchId }, params) =>
    need(connection.handlers.get(method), method)({ projectId, benchId, ...params });

  vi.mocked(pluginManager.getRecord).mockReturnValue(imperativeRecord());
  vi.mocked(pluginManager.invoke).mockImplementation((async (
    _plugin: string,
    hook: Hook,
    context: HookContext,
  ) => {
    if (!isPluginOn) throw new Error("the plugin does not run");
    hookCalls.push(hook);
    await hooks[hook](context);
  }) as typeof pluginManager.invoke);
});

afterEach(() => {
  vi.useRealTimers();
});

const bench2Path = "/home/.roubo/workspaces/test-project/bench-2";

/** Gives the ledger a state file in memory. */
function useLedgerOver(state: PersistedState): void {
  vi.mocked(stateService.loadState).mockReturnValue(state);
  vi.mocked(stateService.saveState).mockImplementation((next) => void Object.assign(state, next));
}

/** The plugin does not answer, so its hooks fail. */
function turnPluginOff(): void {
  isPluginOn = false;
  expectConsole("warn", "imperative stop hook failed for 'backend'");
  expectConsole("warn", "imperative cleanup hook failed for 'backend'");
}

describe.each(TEARDOWNS)("%s", (_, teardown) => {
  it("calls the stop and then the cleanup hook, while the host still runs what the plugin started", async () => {
    await start();
    hookCalls = [];
    vi.mocked(processManager.stopProcess).mockClear();
    hooks.stop = async (context) => {
      expect(processManager.stopProcess).not.toHaveBeenCalled();
      await host("host.process.stop", context, { id: "tunnel" });
    };
    hooks.cleanup = (context) =>
      host("host.process.run", context, {
        id: "remote",
        command: "remove-tunnel",
        cwd: context.workspacePath,
      });

    await teardown();

    expect(hookCalls).toEqual(["stop", "cleanup"]);
    expect(processManager.stopProcess).toHaveBeenCalledWith("process:test-project:1:tunnel");
    expect(processManager.runProcess).toHaveBeenCalledWith(
      "process:test-project:1:remote",
      "remove-tunnel",
      [],
      {},
      WORKSPACE,
      0,
    );
  });

  it("takes the containers of the plugin down when the plugin does not run", async () => {
    await start();
    expect(docker.has(STACK)).toBe(true);
    turnPluginOff();

    await teardown();

    expect(docker.has(STACK)).toBe(false);
    expect(row()).toBeUndefined();
  });
});

describe("Clear of a bench whose plugin starts something now", () => {
  /** A start hook that waits, and then goes on. */
  function holdStart(next: (context: HookContext) => unknown): () => void {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    hooks.start = async (context) => {
      await held;
      await next(context);
    };
    return release;
  }

  it("waits until the start hook has ended, so the stop hook finds what it started", async () => {
    const release = holdStart(() => {});
    ledgerService.recordProcess("process", PROJECT, 1, "process:test-project:1:tunnel");
    const started = start();
    await vi.waitFor(() => expect(hookCalls).toEqual(["start"]));
    vi.mocked(processManager.stopProcess).mockImplementation(async () => release());
    let hasStarted = false;
    void started.then(() => (hasStarted = true));
    hooks.stop = () => expect(hasStarted).toBe(true);

    await clear();

    expect(hookCalls).toEqual(["start", "stop", "cleanup"]);
  });

  it("ends the start of its containers, so the hook that waits for it can end", async () => {
    let end = () => {};
    vi.mocked(dockerService.composeUp).mockImplementation(async () => {
      await new Promise<void>((resolve) => (end = resolve));
      return { success: false, error: "ended", stdout: "", stderr: "" };
    });
    vi.mocked(dockerService.endStartingCommands).mockImplementation(async (name) => {
      if (name === STACK) end();
    });
    void start();
    await vi.waitFor(() => expect(dockerService.composeUp).toHaveBeenCalled());

    await clear();

    expect(hookCalls).toEqual(["start", "stop", "cleanup"]);
  });

  it("goes on without a start hook that hangs, which then starts nothing", async () => {
    vi.useFakeTimers();
    const refusals: unknown[] = [];
    const startAll = async (context: HookContext) => {
      const params = { id: "late", command: "sleep", cwd: WORKSPACE, initService: "init" };
      const compose = { projectName: STACK, composeFile: "compose.yml", service: "tunnel" };
      for (const method of [
        "host.process.start",
        "host.docker.composeUp",
        "host.docker.composeRunInit",
      ]) {
        await host(method, context, { ...params, ...compose }).catch((err) => refusals.push(err));
      }
    };
    const release = holdStart(startAll);
    void start();
    await vi.advanceTimersByTimeAsync(0);
    // The plugin has its broker back for this hook, and the start hook goes on now.
    hooks.stop = async (context) => {
      release();
      await startAll(context);
    };

    benchManager.teardownBench(PROJECT, 1);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(hookCalls).toEqual(["start"]);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(hookCalls).toEqual(["start", "stop", "cleanup"]);
    expect(benchManager.getBench(PROJECT, 1)).toBeUndefined();
    expect(refusals).toHaveLength(6);
    expect(processManager.startProcess).not.toHaveBeenCalled();
    expect(docker.size).toBe(0);
    expect(row()).toBeUndefined();
  });

  // The time limit is the one of the real `invoke`.
  it("goes on without a stop hook that hangs, which then starts nothing", async () => {
    expectConsole("warn", "imperative stop hook failed for 'backend'");
    await start();
    vi.useFakeTimers();
    let refusal: unknown;
    let goOn = async () => {};
    hooks.stop = (context) => {
      goOn = () =>
        up(context).then(
          () => {},
          (err: unknown) => void (refusal = err),
        );
      return new Promise((_, reject) => setTimeout(reject, 30_000, new Error("timed out")));
    };

    benchManager.teardownBench(PROJECT, 1);
    await vi.advanceTimersByTimeAsync(30_000);
    await goOn();

    expect(hookCalls).toEqual(["start", "stop", "cleanup"]);
    expect(benchManager.getBench(PROJECT, 1)).toBeUndefined();
    expect(refusal).toBeDefined();
    expect(docker.size).toBe(0);
  });

  it("does not start the containers of an up that it overtakes", async () => {
    let answer = () => {};
    vi.mocked(dockerService.readComposeProjectState).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (answer = resolve));
      return "none";
    });
    void start();
    await vi.waitFor(() => expect(dockerService.readComposeProjectState).toHaveBeenCalled());

    const cleared = clear();
    answer();
    await cleared;

    expect(dockerService.composeUp).not.toHaveBeenCalled();
    expect(row()).toBeUndefined();
  });
});

it("Clear ends when a hook fails, and still calls the next one", async () => {
  expectConsole("warn", "imperative stop hook failed for 'backend'");
  await start();
  hooks.stop = () => {
    throw new Error("stop failed");
  };

  await clear();

  expect(hookCalls).toEqual(["start", "stop", "cleanup"]);
});

it("Clear takes the broker from the plugin again before it stops what the hooks left", async () => {
  await start();
  const process = { id: "tunnel", command: "echo", cwd: WORKSPACE };
  const context = { projectId: PROJECT, benchId: 1, workspacePath: WORKSPACE };
  hooks.cleanup = () => host("host.process.run", context, process);
  let refusal: unknown;
  vi.mocked(processManager.stopProcess).mockImplementation(async () => {
    await host("host.process.run", context, process).catch((err) => (refusal = err));
  });

  await clear();

  expect(processManager.runProcess).toHaveBeenCalledOnce();
  expect(refusal).toBeDefined();
});

it("Clear calls the hooks of a component before those of what it depends on", async () => {
  const component = { plugin: { id: "process" }, config: {} };
  setupExistingBench({
    config: makeConfig({
      components: { api: component, web: { ...component, dependsOn: ["api"] } },
    }),
  });
  useLedgerOver({ benches: [] });
  const order: string[] = [];
  vi.mocked(pluginManager.invoke).mockImplementation(
    (async (_plugin: string, hook: Hook, context: { componentName: string }) =>
      void order.push(`${hook} ${context.componentName}`)) as typeof pluginManager.invoke,
  );

  await clear();

  expect(order).toEqual(["stop web", "cleanup web", "stop api", "cleanup api"]);
});

it("Clear takes down containers that come from the folder of the plugin", async () => {
  hooks.start = (context) => up({ ...context, workspacePath: "/home/.roubo/plugins/process" });
  await start();

  await clear();

  expect(docker.has(STACK)).toBe(false);
});

describe("a project that the first start of the plugin left with no container", () => {
  const firstStarts: [string, (context: HookContext) => Promise<unknown>][] = [
    ["an init run", initRun],
    [
      "an up that failed after it created the network",
      (context) => {
        vi.mocked(dockerService.composeUp).mockImplementationOnce(async () => {
          docker.set(STACK, { folders: [], isUp: false });
          return { success: false, error: "no such image", stdout: "", stderr: "" };
        });
        return up(context).catch(() => {});
      },
    ],
  ];

  it.each(firstStarts)(
    "by %s: Clear takes down the containers of the next up",
    async (_, first) => {
      hooks.start = async (context) => {
        await first(context);
        await up(context);
      };
      await start();
      expect(docker.get(STACK)).toMatchObject({ isUp: true });
      turnPluginOff();

      await clear();

      expect(docker.has(STACK)).toBe(false);
    },
  );
});

describe("a stack of the user", () => {
  const theirs = (): Stack => ({
    folders: ["/home/me/tunnel"],
    volumes: ["data at 2"],
    isUp: true,
  });

  it("stays at a Clear when it was there before the plugin started containers in it", async () => {
    docker.set(STACK, theirs());
    await start();

    await clear();

    expect(docker.get(STACK)).toMatchObject({ isUp: true });
  });

  it("stays when Docker did not say what it has of the project before the up", async () => {
    vi.mocked(dockerService.readComposeProjectState).mockResolvedValueOnce(undefined);
    await start();

    await clear();

    expect(docker.has(STACK)).toBe(true);
  });

  // The user removed the containers of the plugin by hand, and used the name for a stack.
  it.each([
    ["a stack that is up", theirs()],
    [
      "the volumes of a stack with no container",
      { folders: [], volumes: ["data at 2"], isUp: false },
    ],
  ])("stays when the name of the plugin is now the one of %s", async (_, stack) => {
    expectConsole("warn", `docker compose -p ${STACK} down -v`);
    await start();
    await benchManager.stopComponent(PROJECT, 1, "backend");
    docker.set(STACK, stack);

    await clear();

    expect(docker.has(STACK)).toBe(true);
  });

  // The user then removes their containers, and keeps their volumes.
  it.each([
    ["a stack that took its name", theirs()],
    [
      "the volumes of a stack that took its name",
      { folders: [], volumes: ["data at 2"], isUp: false },
    ],
  ])("stays when the plugin starts again in %s", async (_, stack) => {
    await start();
    docker.set(STACK, stack);
    await start();
    docker.set(STACK, { folders: [WORKSPACE], volumes: ["data at 2"], isUp: true });

    await clear();

    expect(docker.has(STACK)).toBe(true);
  });

  it("stays when it took over a volume of the plugin, and the plugin starts again", async () => {
    await start();
    // The user removed the containers of the plugin, and then those of their own stack.
    docker.set(STACK, { folders: [], volumes: docker.get(STACK)?.volumes, isUp: false });
    await start();

    await clear();

    expect(docker.has(STACK)).toBe(true);
  });

  it("stays when Docker did not say what it has of a project on record before the up", async () => {
    await start();
    docker.set(STACK, theirs());
    vi.mocked(dockerService.readComposeProjectState).mockResolvedValueOnce(undefined);
    await start();
    docker.set(STACK, { folders: [WORKSPACE], volumes: ["data at 2"], isUp: true });

    await clear();

    expect(docker.has(STACK)).toBe(true);
  });

  it("keeps its volumes when the user added it to the project of the plugin", async () => {
    expectConsole("warn", "so its volumes stay");
    await start();
    docker.set(STACK, { folders: [WORKSPACE], isUp: true, hasUnmountedVolume: true });

    await clear();

    expect(docker.get(STACK)).toEqual({ folders: [], isUp: false, hasUnmountedVolume: true });
  });

  it.each([
    ["the workspace of a bench that did not start it", [bench2Path]],
    ["a link in the workspace", [`${WORKSPACE}/link`]],
    ["a folder that Docker does not name", [""]],
  ])("stays when it comes from %s", async (_, folders) => {
    expectConsole("warn", `docker compose -p ${STACK} down -v`);
    useLedgerOver({
      benches: [makePersistedBench(), makePersistedBench({ id: 2, workspacePath: bench2Path })],
    });
    benchManager.initialize();
    vi.mocked(fs.realpathSync).mockImplementation((path) =>
      path === `${WORKSPACE}/link` ? "/home/me/tunnel" : String(path),
    );
    vi.mocked(stateService.getWorkspacesDir).mockReturnValue(
      folders[0] === "" ? process.cwd() : "/home/.roubo/workspaces",
    );
    await start();
    docker.set(STACK, { folders, isUp: true });

    await clear();

    expect(docker.has(STACK)).toBe(true);
  });

  it("runs on at a Stop, and is not on record then", async () => {
    expectConsole("warn", `docker compose -p ${STACK} down -v`);
    await start();
    turnPluginOff();
    docker.set(STACK, theirs());

    await benchManager.stopComponent(PROJECT, 1, "backend");

    expect(docker.get(STACK)).toEqual(theirs());
    expect(row()).toBeUndefined();
  });
});

describe("two benches whose plugin uses one compose project", () => {
  beforeEach(() => {
    useLedgerOver({
      benches: [makePersistedBench(), makePersistedBench({ id: 2, workspacePath: bench2Path })],
    });
    benchManager.initialize();
  });

  it("keeps the record when one starts while Docker answers for the init run of the other", async () => {
    hooks.start = (context) => (context.benchId === 1 ? initRun(context) : up(context));
    const volumes = vi.mocked(dockerService.readComposeProjectVolumes);
    volumes.mockClear();
    let answer = () => {};
    const isAnswered = new Promise<void>((resolve) => (answer = resolve));
    volumes.mockImplementationOnce(async () => {
      await isAnswered;
      return ["data at 1"];
    });
    const first = start(1);
    await vi.waitFor(() => expect(volumes).toHaveBeenCalledTimes(1));
    const second = start(2);
    await vi.waitFor(() => expect(volumes).toHaveBeenCalledTimes(2));
    await oneTurn();
    answer();
    await Promise.all([first, second]);
    turnPluginOff();

    await clear(1);
    await clear(2);

    expect(docker.has(STACK)).toBe(false);
  });

  it("a Stop of one stops them when the other is gone and only its record is left", async () => {
    await start(1);
    ledgerService.recordComposeProject("process", "removed-project", 1, STACK);

    await benchManager.stopComponent(PROJECT, 1, "backend");

    expect(docker.get(STACK)).toMatchObject({ isUp: false });
  });

  it("a forced removal of the project takes them down", async () => {
    await start(1);
    await start(2);
    expectConsole("warn", "repository /repos/test-project is missing, so bench 2's workspace");

    await forceUnregister();

    expect(docker.has(STACK)).toBe(false);
  });

  async function clearThatFails(): Promise<void> {
    vi.mocked(stateService.removeBench).mockImplementationOnce(() => {
      throw new Error("state.json cannot be written");
    });
    benchManager.teardownBench(PROJECT, 1);
    await vi.waitFor(() => expect(bench().status).toBe("error"));
  }

  // The containers come from the workspace of bench 1, which is still there.
  it.each([
    ["a Clear that fails", clearThatFails],
    ["a Cleanup & Retry", retry],
  ])("%s of one keeps its record, so the last Clear takes them down", async (_, teardown) => {
    await start(1);
    await start(2);

    await teardown();
    await clear(2);
    expect(docker.get(STACK)).toMatchObject({ isUp: false });
    await clear(1);

    expect(docker.has(STACK)).toBe(false);
  });

  it.each([
    ["a Clear that fails", clearThatFails],
    ["a Cleanup & Retry", retry],
  ])("after %s of one, a Stop of the other stops them", async (_, teardown) => {
    await start(1);
    await start(2);

    await teardown();
    expect(docker.get(STACK)).toMatchObject({ isUp: true });
    await benchManager.stopComponent(PROJECT, 2, "backend");

    expect(docker.get(STACK)).toMatchObject({ isUp: false });
  });

  it("a bench that starts again after a Clear that failed holds them up again", async () => {
    await start(1);
    await start(2);
    await clearThatFails();
    await start(1);

    await benchManager.stopComponent(PROJECT, 2, "backend");
    expect(docker.get(STACK)).toMatchObject({ isUp: true });
    await benchManager.stopComponent(PROJECT, 1, "backend");

    expect(docker.get(STACK)).toMatchObject({ isUp: false });
  });

  it.each(TEARDOWNS.slice(0, 2))(
    "%s of the last one that is up stops them",
    async (_, teardown) => {
      await start(1);
      await start(2);
      await benchManager.stopComponent(PROJECT, 2, "backend");
      expect(docker.get(STACK)).toMatchObject({ isUp: true });

      await teardown();

      expect(docker.get(STACK)).toMatchObject({ isUp: false });
    },
  );

  it("a Clear of the last one that is up fails without Docker, and the next one stops them", async () => {
    await start(1);
    await start(2);
    await benchManager.stopComponent(PROJECT, 2, "backend");
    vi.mocked(dockerService.stopRunningContainers).mockRejectedValueOnce(new Error(NO_DOCKER));
    benchManager.teardownBench(PROJECT, 1);
    await vi.waitFor(() => expect(bench().status).toBe("error"));

    await clear(1);

    expect(docker.get(STACK)).toMatchObject({ isUp: false });
  });

  it("the first Clear leaves the containers, and the last one takes them down", async () => {
    await start(1);
    await start(2);

    await clear(1);
    expect(docker.get(STACK)).toMatchObject({ isUp: true });
    expect(row(1)).toBeUndefined();

    await clear(2);
    expect(docker.has(STACK)).toBe(false);
  });

  it("two Clears at one time take them down", async () => {
    await start(1);
    await start(2);
    let isGoing = false;
    vi.mocked(dockerService.composeDownByProject).mockImplementation(async (name) => {
      if (isGoing) throw new Error("removal of the container is already in progress");
      isGoing = true;
      await oneTurn();
      docker.delete(name);
      isGoing = false;
    });

    await Promise.all([clear(1), clear(2)]);

    expect(docker.has(STACK)).toBe(false);
  });

  it("a Clear leaves them when the other bench starts while Docker answers", async () => {
    await start(1);
    vi.mocked(dockerService.readComposeProjectFolders).mockImplementationOnce(async () => {
      await start(2);
      return [WORKSPACE];
    });

    await clear(1);

    expect(docker.get(STACK)).toMatchObject({ isUp: true });
    expect(row(2)).toMatchObject({ composeProjects: [STACK] });
  });

  it("keeps both on record when they start at one time", async () => {
    vi.mocked(dockerService.composeUp).mockImplementation(async ({ projectName, cwd }) => {
      // The first thing that an `up` creates is the network.
      docker.set(projectName, docker.get(projectName) ?? { folders: [], isUp: false });
      vi.mocked(dockerService.isStartingContainers).mockReturnValue(true);
      if (cwd === WORKSPACE) await start(2);
      vi.mocked(dockerService.isStartingContainers).mockReturnValue(false);
      docker.set(projectName, { folders: [cwd], isUp: true });
      return { success: true, stdout: "", stderr: "" };
    });

    await start(1);

    expect(row(1)).toMatchObject({ composeProjects: [STACK] });
    expect(row(2)).toMatchObject({ composeProjects: [STACK] });
  });

  it("a Stop of one leaves the containers up", async () => {
    await start(1);
    await start(2);

    await benchManager.stopAllComponents(PROJECT, 1);

    expect(docker.get(STACK)).toMatchObject({ isUp: true });
  });
});

it("Cleanup & Retry that fails leaves the bench in error, whatever its hooks report", async () => {
  hooks.stop = (context) =>
    void need(contextOf(context.benchId), "the broker").reportStatus({
      name: "backend",
      status: "stopped",
      setupComplete: true,
    });
  bench().status = "error";
  vi.mocked(stateService.removeBench).mockImplementationOnce(() => {
    throw new Error("state.json cannot be written");
  });

  await expect(retry()).rejects.toThrow("state.json cannot be written");

  expect(hookCalls).toContain("stop");
  expect(bench().status).toBe("error");
});

describe("Stop", () => {
  const stops: [string, () => Promise<void>][] = [
    ["of the component", () => benchManager.stopComponent(PROJECT, 1, "backend")],
    ["of the bench", () => benchManager.stopAllComponents(PROJECT, 1)],
  ];

  it.each(stops)(
    "%s stops the containers when the plugin does not run, and a Clear takes them down",
    async (_, stop) => {
      await start();
      turnPluginOff();

      await stop();

      expect(docker.get(STACK)).toMatchObject({ isUp: false });
      expect(row()).toMatchObject({ composeProjects: [], stoppedComposeProjects: [STACK] });

      await clear();
      expect(docker.has(STACK)).toBe(false);
    },
  );

  it.each(stops)(
    "%s fails when the hooks fail and Docker does not run, since the containers can be up",
    async (_, stop) => {
      await start();
      bench().components.backend.status = "running";
      turnPluginOff();
      isDockerOn = false;

      await expect(stop()).rejects.toThrow(NO_DOCKER);

      expect(bench().components.backend.status).toBe("running");
      expect(row()).toMatchObject({ composeProjects: [STACK] });
    },
  );

  it("says so when a container of the plugin can run on beside the one of another", async () => {
    const own = `roubo-${PROJECT}-bench-1`;
    hooks.start = (context) => up(context, own);
    await start();
    ledgerService.recordComposeProject("database", PROJECT, 1, own);
    turnPluginOff();
    expectConsole("warn", `the containers of plugin 'process' in the compose project '${own}'`);

    await benchManager.stopComponent(PROJECT, 1, "backend");

    expect(docker.get(own)).toMatchObject({ isUp: true });
  });

  /** A Stop whose call number `failingCall` to stop the containers waits, and then fails. */
  async function holdStop(stop: () => Promise<void>, failingCall = 1, name = STACK) {
    hooks.start = (context) => up(context, name);
    await start();
    turnPluginOff();
    let fail = () => {};
    let calls = 0;
    vi.mocked(dockerService.stopRunningContainers).mockImplementation(async () => {
      if (++calls !== failingCall) return;
      await new Promise<void>((_, reject) => (fail = () => reject(new Error(NO_DOCKER))));
    });
    const stopped = stop();
    await vi.waitFor(() => expect(calls).toBe(failingCall));
    return { stopped, fail };
  }

  it.each([
    ["of the component", stops[0][1], 1, STACK],
    ["of the bench", stops[1][1], 2, `roubo-${PROJECT}-bench-1`],
  ])(
    "%s that fails after a Clear leaves no record of the bench",
    async (_, stop, failingCall, name) => {
      const { stopped, fail } = await holdStop(stop, failingCall, name);
      await clear();

      fail();

      await expect(stopped).rejects.toThrow(NO_DOCKER);
      expect(row()).toBeUndefined();
    },
  );

  it("that fails while a Clear removes the workspace leaves no record of the bench", async () => {
    const { stopped, fail } = await holdStop(stops[0][1]);
    let goOn = () => {};
    vi.mocked(execModule.runCommand).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (goOn = resolve));
      return { code: 0, stdout: "", stderr: "" };
    });
    const cleared = clear();
    await vi.waitFor(() => expect(execModule.runCommand).toHaveBeenCalled());

    fail();

    await expect(stopped).rejects.toThrow(NO_DOCKER);
    goOn();
    await cleared;
    expect(row()).toBeUndefined();
  });

  it("that fails after a forced removal of the project leaves no record of the bench", async () => {
    const { stopped, fail } = await holdStop(stops[0][1]);
    await forceUnregister();
    benchManager.dropProjectBenches(PROJECT);

    fail();

    await expect(stopped).rejects.toThrow(NO_DOCKER);
    expect(row()).toBeUndefined();
  });

  it("leaves no record of a project that the cleanup hook took down", async () => {
    await start();
    hooks.cleanup = (context) =>
      host("host.docker.composeDown", context, {
        projectName: STACK,
        composeFile: "compose.yml",
        cwd: context.workspacePath,
      });

    await benchManager.stopComponent(PROJECT, 1, "backend");

    expect(row()).toBeUndefined();
  });
});

it("Clear fails and keeps the bench when Docker does not run, so a second Clear finds the containers", async () => {
  await start();
  turnPluginOff();
  isDockerOn = false;
  benchManager.teardownBench(PROJECT, 1);
  await vi.waitFor(() => expect(bench().status).toBe("error"));
  expect(bench().error).toContain(NO_DOCKER);

  isDockerOn = true;
  await clear();

  expect(docker.has(STACK)).toBe(false);
});

it("a crash of the plugin stops its containers and keeps their data", async () => {
  expectConsole("info", `stopped the containers of ${STACK}`);
  await start();

  await benchManager.handleComponentPluginPreRestart("process");

  expect(docker.get(STACK)).toMatchObject({ isUp: false });
  expect(row()).toMatchObject({ stoppedComposeProjects: [STACK] });
});

describe("the startup sweep", () => {
  it("keeps the project of a plugin in the row of its bench, so Clear finds it", async () => {
    await start();
    turnPluginOff();

    await benchManager.sweepOrphanedComposeProjects();

    expect(docker.get(STACK)).toMatchObject({ isUp: true });
    expect(row()).toMatchObject({ composeProjects: [STACK] });
    await clear();
    expect(docker.has(STACK)).toBe(false);
  });

  it("stops a project that a plugin gave a name of Roubo, and keeps its data", async () => {
    const name = "roubo-tunnel";
    hooks.start = (context) => up(context, name);
    await start();

    await benchManager.sweepOrphanedComposeProjects();

    expect(docker.get(name)).toMatchObject({ isUp: false });
    expect(row()).toMatchObject({ composeProjects: [], stoppedComposeProjects: [name] });
  });

  // The user can correct the record, and then the bench is back with its data.
  it.each([
    ["the project of the plugin", STACK],
    ["the project of the bench", `roubo-${PROJECT}-bench-9`],
  ])("keeps %s when the record of the bench cannot be read", async (_, name) => {
    vi.mocked(stateService.isLeftOutBench).mockImplementation(
      (record) => (record as { id: number }).id === 9,
    );
    ledgerService.recordComposeProject("process", PROJECT, 9, name);
    docker.set(name, { folders: ["/gone"], isUp: true });

    await benchManager.sweepOrphanedComposeProjects();

    expect(docker.has(name)).toBe(true);
    expect(row(9)).toMatchObject({ composeProjects: [name] });
  });

  it("keeps the project of a bench when only the workspace in its record can be read", async () => {
    const name = `roubo-${PROJECT}-bench-9`;
    vi.mocked(stateService.getLeftOutWorkspaces).mockReturnValue([
      `/home/.roubo/workspaces/${PROJECT}/bench-9-main`,
    ]);
    ledgerService.recordComposeProject("process", PROJECT, 9, name);
    docker.set(name, { folders: ["/gone"], isUp: true });

    await benchManager.sweepOrphanedComposeProjects();

    expect(docker.has(name)).toBe(true);
    expect(row(9)).toMatchObject({ composeProjects: [name] });
  });

  it("forgets a project of a plugin whose bench is gone, and says so", async () => {
    expectConsole("warn", `docker compose -p ${STACK} down -v`);
    ledgerService.recordComposeProject("process", PROJECT, 9, STACK);
    docker.set(STACK, { folders: ["/gone"], isUp: true });

    await benchManager.sweepOrphanedComposeProjects();

    expect(docker.has(STACK)).toBe(true);
    expect(row(9)).toBeUndefined();
  });
});
