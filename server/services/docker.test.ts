import { describe, it, expect, vi, beforeEach } from "vitest";

const mockListContainers = vi.hoisted(() => vi.fn());
const mockListVolumes = vi.hoisted(() => vi.fn());
const mockListNetworks = vi.hoisted(() => vi.fn());
const mockInspect = vi.hoisted(() => vi.fn());
vi.mock("dockerode", () => {
  return {
    default: class MockDockerode {
      listContainers = mockListContainers;
      listVolumes = mockListVolumes;
      listNetworks = mockListNetworks;
      getContainer = () => ({ inspect: mockInspect });
    },
  };
});

vi.mock("./exec.js", () => ({
  runCommand: vi.fn(),
}));

import {
  composeUp,
  composeRunInit,
  composeStop,
  composeDown,
  composeDownByProject,
  stopRunningContainers,
  getContainerStatus,
  getContainerStatuses,
  getContainerStatusById,
  waitForHealthy,
  listDatabaseContainers,
  getComposeProjectName,
  getContainerId,
  getContainerInfoById,
  hasUnmountedVolumes,
  readComposeProjectVolumes,
  readComposeProjectFolders,
  readComposeProjectState,
} from "./docker.js";
import { oneTurn } from "../test/waits.js";
import { runCommand } from "./exec.js";

const mockRunCommand = vi.mocked(runCommand);
/** What lets a `down` end the command. */
const stoppable = { signal: expect.any(AbortSignal) };

beforeEach(() => {
  mockListContainers.mockReset();
  mockRunCommand.mockReset();
});

describe("getComposeProjectName", () => {
  it("returns roubo-{projectId}-bench-{n}", () => {
    expect(getComposeProjectName("project", 1)).toBe("roubo-project-bench-1");
    expect(getComposeProjectName("frontend", 3)).toBe("roubo-frontend-bench-3");
  });
});

describe("stopRunningContainers", () => {
  const container = (Id: string, project?: string) => ({
    Id: Id.padEnd(64, "0"),
    Labels: project === undefined ? {} : { "com.docker.compose.project": project },
  });

  it("stops the containers of the project, but for the ones to keep", async () => {
    mockListContainers.mockResolvedValue([
      container("a", "p"),
      container("b", "p"),
      container("c", "another"),
      container("d"),
    ]);
    mockRunCommand.mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    await stopRunningContainers("p", ["b".padEnd(12, "0")]);

    expect(mockRunCommand).toHaveBeenCalledExactlyOnceWith(
      "docker",
      ["stop", "a".padEnd(64, "0")],
      process.cwd(),
    );
  });
});

describe("readComposeProjectFolders", () => {
  it("gives the folder of each container of the project, and an empty text for none", async () => {
    const container = (project: string, folder?: string) => ({
      Labels: {
        "com.docker.compose.project": project,
        ...(folder ? { "com.docker.compose.project.working_dir": folder } : {}),
      },
    });
    mockListContainers.mockResolvedValue([
      container("p", "/work"),
      container("p"),
      container("another", "/home"),
      {},
    ]);

    expect(await readComposeProjectFolders("p")).toEqual(["/work", ""]);
  });
});

describe("readComposeProjectVolumes", () => {
  it("tells a volume of the project from a later one with the same name", async () => {
    const volume = (CreatedAt: string, project = "p") => ({
      Volumes: [{ Name: "p_data", CreatedAt, Labels: { "com.docker.compose.project": project } }],
    });
    mockListVolumes.mockResolvedValueOnce(volume("2026-01-01T00:00:00Z"));
    mockListVolumes.mockResolvedValueOnce(volume("2026-01-02T00:00:00Z"));
    const [first, second] = [
      await readComposeProjectVolumes("p"),
      await readComposeProjectVolumes("p"),
    ];

    expect(first).toHaveLength(1);
    expect(second).not.toEqual(first);
    mockListVolumes.mockResolvedValueOnce(volume("2026-01-01T00:00:00Z", "another"));
    expect(await readComposeProjectVolumes("p")).toEqual([]);
  });
});

describe("hasUnmountedVolumes", () => {
  const Labels = { "com.docker.compose.project": "p" };

  it.each([
    ["that a container mounts", ["p_data"], false],
    ["that no container mounts", ["p_data", "p_other"], true],
  ])("with a volume of the project %s", async (_, names, expected) => {
    mockListContainers.mockResolvedValue([{ Labels, Mounts: [{ Name: "p_data" }] }, { Labels }]);
    mockListVolumes.mockResolvedValue({
      Volumes: [...names.map((Name) => ({ Name, Labels })), { Name: "x", Labels: null }],
    });
    expect(await hasUnmountedVolumes("p")).toBe(expected);
  });
});

describe("readComposeProjectState", () => {
  const of = (project: string, State = "running") => ({
    State,
    Labels: { "com.docker.compose.project": project },
  });

  beforeEach(() => {
    mockListContainers.mockResolvedValue([of("another"), {}]);
    mockListVolumes.mockResolvedValue({ Volumes: [of("another"), { Labels: null }] });
    mockListNetworks.mockResolvedValue([of("another"), {}]);
  });

  it.each([
    ["up", "container that runs", () => mockListContainers.mockResolvedValue([of("p")])],
    [
      "up",
      "container that restarts",
      () => mockListContainers.mockResolvedValue([of("p", "exited"), of("p", "restarting")]),
    ],
    [
      "stopped",
      "container that did not start",
      () => mockListContainers.mockResolvedValue([of("p", "created")]),
    ],
    ["stopped", "volume", () => mockListVolumes.mockResolvedValue({ Volumes: [of("p")] })],
    ["stopped", "network", () => mockListNetworks.mockResolvedValue([of("p")])],
  ])("is %s with a %s", async (state, _, add) => {
    expect(await readComposeProjectState("p")).toBe("none");
    add();
    expect(await readComposeProjectState("p")).toBe(state);
  });

  it("takes the null that Docker gives when it has no volume", async () => {
    mockListVolumes.mockResolvedValue({ Volumes: null });
    expect(await readComposeProjectState("p")).toBe("none");
  });

  it("is not known when Docker does not answer", async () => {
    mockListContainers.mockRejectedValue(new Error("no Docker"));
    expect(await readComposeProjectState("p")).toBeUndefined();
  });
});

describe("composeUp", () => {
  const baseOpts = {
    composeFile: "docker-compose.yml",
    service: "db",
    projectName: "roubo-project-bench-1",
    portOverrides: {},
    cwd: "/repo",
  };

  it("calls runCommand with correct docker compose args", async () => {
    mockRunCommand.mockResolvedValue({ code: 0, stdout: "started", stderr: "" });

    const result = await composeUp(baseOpts);

    expect(mockRunCommand).toHaveBeenCalledWith(
      "docker",
      ["compose", "-f", "docker-compose.yml", "-p", "roubo-project-bench-1", "up", "-d", "db"],
      "/repo",
      {},
      undefined,
      undefined,
      stoppable,
    );
    expect(result).toEqual({ success: true, stdout: "started", stderr: "" });
  });

  it("passes port override env vars", async () => {
    mockRunCommand.mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    await composeUp({ ...baseOpts, portOverrides: { "1433": "1434", "5432": "5433" } });

    expect(mockRunCommand).toHaveBeenCalledWith(
      "docker",
      expect.any(Array),
      "/repo",
      { 1433: "1434", 5432: "5433" },
      undefined,
      undefined,
      stoppable,
    );
  });

  it("returns success:false when runCommand returns non-zero", async () => {
    mockRunCommand.mockResolvedValue({ code: 1, stdout: "", stderr: "compose failed" });

    const result = await composeUp(baseOpts);

    expect(result).toEqual({
      success: false,
      error: "compose failed",
      stdout: "",
      stderr: "compose failed",
    });
  });

  it("does not run init service", async () => {
    mockRunCommand.mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    await composeUp(baseOpts);

    expect(mockRunCommand).toHaveBeenCalledTimes(1);
  });
});

describe("composeStop", () => {
  it("stops a service with its compose file, so that its pre_stop hooks run", async () => {
    mockRunCommand.mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    await composeStop("roubo-project-bench-1", "docker-compose.yml", "/repo", "db");

    expect(mockRunCommand).toHaveBeenCalledWith(
      "docker",
      ["compose", "-f", "docker-compose.yml", "-p", "roubo-project-bench-1", "stop", "db"],
      "/repo",
    );
  });

  it("stops the services of the file when no service is given", async () => {
    mockRunCommand.mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    await composeStop("roubo-project-bench-1", "docker-compose.yml", "/repo");

    expect(mockRunCommand).toHaveBeenCalledWith(
      "docker",
      ["compose", "-f", "docker-compose.yml", "-p", "roubo-project-bench-1", "stop"],
      "/repo",
    );
  });
});

describe("composeDown", () => {
  it("calls runCommand with down -v args", async () => {
    mockRunCommand.mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    await composeDown("roubo-project-bench-1", "docker-compose.yml", "/repo");

    expect(mockRunCommand).toHaveBeenCalledWith(
      "docker",
      ["compose", "-f", "docker-compose.yml", "-p", "roubo-project-bench-1", "down", "-v"],
      "/repo",
    );
  });
});

it.each([
  [{ stdout: "", stderr: "no daemon\n" }, "no daemon"],
  [{ stdout: "no such file\n", stderr: "" }, "no such file"],
  [{ stdout: "", stderr: "" }, "docker compose ended with code 1"],
])("composeDown throws what Docker said (#2052): %o", async (output, message) => {
  mockRunCommand.mockResolvedValue({ code: 1, ...output });

  await expect(composeDown("p", "docker-compose.yml", "/repo")).rejects.toThrow(message);
});

describe("composeDownByProject", () => {
  it("downs by project name alone, without a -f compose file (#657)", async () => {
    mockRunCommand.mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    await composeDownByProject("roubo-project-bench-2");

    expect(mockRunCommand).toHaveBeenCalledWith(
      "docker",
      ["compose", "-p", "roubo-project-bench-2", "down", "-v"],
      process.cwd(),
    );
  });

  it("keeps the volumes when the caller asks for it", async () => {
    mockRunCommand.mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    await composeDownByProject("tunnel", { keepVolumes: true });

    expect(mockRunCommand).toHaveBeenCalledWith(
      "docker",
      ["compose", "-p", "tunnel", "down"],
      process.cwd(),
    );
  });
});

describe("a down while containers of the project start (#2043)", () => {
  const PROJECT = "roubo-project-bench-1";
  const files = { composeFile: "docker-compose.yml", cwd: "/repo", portOverrides: {} };
  let ran: string[];
  /** Ends the `up` or the `run` of a project, as `runCommand` does after its signal. */
  let end: Record<string, () => void>;
  let signals: Record<string, AbortSignal | undefined>;

  beforeEach(() => {
    ran = [];
    end = {};
    signals = {};
    mockRunCommand.mockImplementation((_cmd, args, _cwd, _env, _timeoutMs, _stdin, options) => {
      const projectName = args[args.indexOf("-p") + 1];
      if (args.includes("down")) {
        ran.push(projectName);
        return Promise.resolve({ code: 0, stdout: "", stderr: "" });
      }
      signals[projectName] = options?.signal;
      return new Promise((resolve) => {
        end[projectName] = () => resolve({ code: 1, stdout: "", stderr: "", aborted: true });
      });
    });
  });

  it.each([
    ["composeDown", () => composeDown(PROJECT, "docker-compose.yml", "/repo")],
    ["composeDownByProject", () => composeDownByProject(PROJECT)],
  ])("%s ends what starts in this project, and waits for it", async (_, down) => {
    const other = "roubo-project-bench-2";
    const up = composeUp({ ...files, service: "db", projectName: PROJECT });
    const otherUp = composeUp({ ...files, service: "db", projectName: other });

    const downed = down();
    await oneTurn();
    expect(signals[PROJECT]?.aborted).toBe(true);
    expect(signals[other]?.aborted).toBe(false);
    expect(ran).toEqual([]);

    end[PROJECT]();
    await downed;
    expect(ran).toEqual([PROJECT]);
    expect(await up).toMatchObject({ success: false, error: expect.stringMatching(/taken down/) });
    end[other]();
    await otherUp;
  });

  it("ends an init service too", async () => {
    const init = composeRunInit({ ...files, initService: "db-init", projectName: PROJECT });

    const downed = composeDownByProject(PROJECT);
    expect(signals[PROJECT]?.aborted).toBe(true);
    end[PROJECT]();
    await downed;

    expect(await init).toMatchObject({
      success: false,
      error: expect.stringMatching(/taken down/),
    });
  });
});

describe("composeRunInit", () => {
  const baseOpts = {
    composeFile: "docker-compose.yml",
    initService: "db-init",
    projectName: "roubo-project-bench-1",
    portOverrides: {},
    cwd: "/repo",
  };

  it("calls runCommand with correct docker compose run args", async () => {
    mockRunCommand.mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    await composeRunInit(baseOpts);

    expect(mockRunCommand).toHaveBeenCalledWith(
      "docker",
      [
        "compose",
        "-f",
        "docker-compose.yml",
        "-p",
        "roubo-project-bench-1",
        "run",
        "--rm",
        "db-init",
      ],
      "/repo",
      {},
      undefined,
      undefined,
      stoppable,
    );
  });

  it("passes port override env vars", async () => {
    mockRunCommand.mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    await composeRunInit({ ...baseOpts, portOverrides: { HOST_PORT: "1434" } });

    expect(mockRunCommand).toHaveBeenCalledWith(
      "docker",
      expect.any(Array),
      "/repo",
      { HOST_PORT: "1434" },
      undefined,
      undefined,
      stoppable,
    );
  });

  it("passes timeoutMs to runCommand", async () => {
    mockRunCommand.mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    await composeRunInit({ ...baseOpts, timeoutMs: 60000 });

    expect(mockRunCommand).toHaveBeenCalledWith(
      "docker",
      expect.any(Array),
      "/repo",
      {},
      60000,
      undefined,
      stoppable,
    );
  });

  it("returns success when init service succeeds", async () => {
    mockRunCommand.mockResolvedValue({ code: 0, stdout: "", stderr: "" });

    const result = await composeRunInit(baseOpts);

    expect(result).toEqual({ success: true, stdout: "", stderr: "" });
  });

  it("returns failure when init service fails", async () => {
    mockRunCommand.mockResolvedValue({ code: 1, stdout: "", stderr: "init failed" });

    const result = await composeRunInit(baseOpts);

    expect(result).toEqual({
      success: false,
      error: "Init service failed: init failed",
      stdout: "",
      stderr: "init failed",
    });
  });
});

describe("getContainerStatus", () => {
  it("returns 'running' for matching running container", async () => {
    mockListContainers.mockResolvedValue([
      {
        Labels: {
          "com.docker.compose.project": "roubo-project-bench-1",
          "com.docker.compose.service": "db",
        },
        State: "running",
        Status: "Up 5 minutes",
      },
    ]);

    const status = await getContainerStatus("roubo-project-bench-1", "db");
    expect(status).toBe("running");
  });

  it("returns 'starting' for running container with pending healthcheck", async () => {
    mockListContainers.mockResolvedValue([
      {
        Labels: {
          "com.docker.compose.project": "roubo-project-bench-1",
          "com.docker.compose.service": "db",
        },
        State: "running",
        Status: "Up 3 seconds (health: starting)",
      },
    ]);

    const status = await getContainerStatus("roubo-project-bench-1", "db");
    expect(status).toBe("starting");
  });

  it("returns 'running' for running container with healthy healthcheck", async () => {
    mockListContainers.mockResolvedValue([
      {
        Labels: {
          "com.docker.compose.project": "roubo-project-bench-1",
          "com.docker.compose.service": "db",
        },
        State: "running",
        Status: "Up 5 minutes (healthy)",
      },
    ]);

    const status = await getContainerStatus("roubo-project-bench-1", "db");
    expect(status).toBe("running");
  });

  it("returns 'stopped' for non-running container", async () => {
    mockListContainers.mockResolvedValue([
      {
        Labels: {
          "com.docker.compose.project": "roubo-project-bench-1",
          "com.docker.compose.service": "db",
        },
        State: "exited",
        Status: "Exited (0) 5 minutes ago",
      },
    ]);

    const status = await getContainerStatus("roubo-project-bench-1", "db");
    expect(status).toBe("stopped");
  });

  it("returns 'not_found' when no match", async () => {
    mockListContainers.mockResolvedValue([
      {
        Labels: {
          "com.docker.compose.project": "other-project",
          "com.docker.compose.service": "web",
        },
        State: "running",
      },
    ]);

    const status = await getContainerStatus("roubo-project-bench-1", "db");
    expect(status).toBe("not_found");
  });

  it("returns 'unhealthy' for running container with failed healthcheck", async () => {
    mockListContainers.mockResolvedValue([
      {
        Labels: {
          "com.docker.compose.project": "roubo-project-bench-1",
          "com.docker.compose.service": "db",
        },
        State: "running",
        Status: "Up 5 minutes (unhealthy)",
      },
    ]);

    const status = await getContainerStatus("roubo-project-bench-1", "db");
    expect(status).toBe("unhealthy");
  });

  it("returns 'not_found' on error", async () => {
    mockListContainers.mockRejectedValue(new Error("Docker not available"));

    const status = await getContainerStatus("roubo-project-bench-1", "db");
    expect(status).toBe("not_found");
  });
});

describe("getContainerStatuses", () => {
  it("returns statuses and container ids for multiple queries in a single call", async () => {
    mockListContainers.mockResolvedValue([
      {
        Id: "proj-1-container",
        Labels: {
          "com.docker.compose.project": "proj-1",
          "com.docker.compose.service": "db",
        },
        State: "running",
        Status: "Up 5 minutes (healthy)",
      },
      {
        Id: "proj-2-container",
        Labels: {
          "com.docker.compose.project": "proj-2",
          "com.docker.compose.service": "db",
        },
        State: "running",
        Status: "Up 3 seconds (health: starting)",
      },
    ]);

    const results = await getContainerStatuses([
      { projectName: "proj-1", service: "db" },
      { projectName: "proj-2", service: "db" },
      { projectName: "proj-3", service: "db" },
    ]);

    // The batch carries the matched container id alongside the status so callers
    // populate ComponentStatus.containerId without a second docker call
    // (#892).
    expect(results.get("proj-1/db")).toEqual({ status: "running", id: "proj-1-container" });
    expect(results.get("proj-2/db")).toEqual({ status: "starting", id: "proj-2-container" });
    expect(results.get("proj-3/db")).toEqual({ status: "not_found", id: null });
  });

  it("returns 'unhealthy' with the container id for unhealthy containers", async () => {
    mockListContainers.mockResolvedValue([
      {
        Id: "unhealthy-container",
        Labels: {
          "com.docker.compose.project": "proj-1",
          "com.docker.compose.service": "db",
        },
        State: "running",
        Status: "Up 5 minutes (unhealthy)",
      },
    ]);

    const results = await getContainerStatuses([{ projectName: "proj-1", service: "db" }]);

    expect(results.get("proj-1/db")).toEqual({ status: "unhealthy", id: "unhealthy-container" });
  });

  it("returns 'stopped' with the container id for a non-running match", async () => {
    mockListContainers.mockResolvedValue([
      {
        Id: "stopped-container",
        Labels: {
          "com.docker.compose.project": "proj-1",
          "com.docker.compose.service": "db",
        },
        State: "exited",
        Status: "Exited (0) 2 minutes ago",
      },
    ]);

    const results = await getContainerStatuses([{ projectName: "proj-1", service: "db" }]);

    expect(results.get("proj-1/db")).toEqual({ status: "stopped", id: "stopped-container" });
  });
});

describe("listDatabaseContainers", () => {
  it("filters by DB image patterns", async () => {
    mockListContainers.mockResolvedValue([
      {
        Id: "abc123456789def",
        Names: ["/my-postgres"],
        Image: "postgres:15",
        Ports: [{ PrivatePort: 5432, PublicPort: 5433 }],
        State: "running",
      },
      {
        Id: "def456789012ghi",
        Names: ["/my-redis"],
        Image: "redis:7",
        Ports: [{ PrivatePort: 6379, PublicPort: 6380 }],
        State: "running",
      },
      {
        Id: "ghi789012345jkl",
        Names: ["/my-nginx"],
        Image: "nginx:latest",
        Ports: [{ PrivatePort: 80, PublicPort: 8080 }],
        State: "running",
      },
    ]);

    const result = await listDatabaseContainers();

    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({
      id: "abc123456789",
      name: "my-postgres",
      image: "postgres:15",
      port: 5433,
      status: "running",
    });
    expect(result[1]).toEqual({
      id: "def456789012",
      name: "my-redis",
      image: "redis:7",
      port: 6380,
      status: "running",
    });
  });

  it("returns empty on error", async () => {
    mockListContainers.mockRejectedValue(new Error("Docker not available"));

    const result = await listDatabaseContainers();
    expect(result).toEqual([]);
  });
});

describe("waitForHealthy", () => {
  it("returns true when container is running", async () => {
    mockListContainers.mockResolvedValue([
      {
        Labels: {
          "com.docker.compose.project": "roubo-project-bench-1",
          "com.docker.compose.service": "db",
        },
        State: "running",
        Status: "Up 5 minutes",
      },
    ]);

    const result = await waitForHealthy("roubo-project-bench-1", "db", 5000);
    expect(result).toBe(true);
  });

  it("returns false early when container is stopped", async () => {
    mockListContainers.mockResolvedValue([
      {
        Labels: {
          "com.docker.compose.project": "roubo-project-bench-1",
          "com.docker.compose.service": "db",
        },
        State: "exited",
        Status: "Exited (1) 2 seconds ago",
      },
    ]);

    const result = await waitForHealthy("roubo-project-bench-1", "db", 5000);
    expect(result).toBe(false);
  });

  it("returns false immediately when container is unhealthy", async () => {
    mockListContainers.mockResolvedValue([
      {
        Labels: {
          "com.docker.compose.project": "roubo-project-bench-1",
          "com.docker.compose.service": "db",
        },
        State: "running",
        Status: "Up 5 minutes (unhealthy)",
      },
    ]);

    const result = await waitForHealthy("roubo-project-bench-1", "db", 5000);
    expect(result).toBe(false);
  });

  it("returns false immediately when container is not_found", async () => {
    mockListContainers.mockResolvedValue([]);

    const result = await waitForHealthy("roubo-project-bench-1", "db", 5000);
    expect(result).toBe(false);
  });
});

describe("getContainerStatusById", () => {
  beforeEach(() => {
    mockInspect.mockReset();
  });

  it("returns running when container is running with no health check", async () => {
    mockInspect.mockResolvedValue({ State: { Running: true } });
    expect(await getContainerStatusById("abc123")).toBe("running");
  });

  it("returns running when container is running and healthy", async () => {
    mockInspect.mockResolvedValue({ State: { Running: true, Health: { Status: "healthy" } } });
    expect(await getContainerStatusById("abc123")).toBe("running");
  });

  it("returns unhealthy when health status is unhealthy", async () => {
    mockInspect.mockResolvedValue({ State: { Running: true, Health: { Status: "unhealthy" } } });
    expect(await getContainerStatusById("abc123")).toBe("unhealthy");
  });

  it("returns starting when health check is pending", async () => {
    mockInspect.mockResolvedValue({ State: { Running: true, Health: { Status: "starting" } } });
    expect(await getContainerStatusById("abc123")).toBe("starting");
  });

  it("returns stopped when container is not running", async () => {
    mockInspect.mockResolvedValue({ State: { Running: false } });
    expect(await getContainerStatusById("abc123")).toBe("stopped");
  });

  it("returns not_found when inspect throws", async () => {
    mockInspect.mockRejectedValue(new Error("No such container"));
    expect(await getContainerStatusById("deadbeef")).toBe("not_found");
  });
});

describe("getContainerId", () => {
  it("returns the container Id for a matching compose service", async () => {
    mockListContainers.mockResolvedValue([
      {
        Id: "abc123def456",
        Labels: {
          "com.docker.compose.project": "roubo-project-bench-1",
          "com.docker.compose.service": "db",
        },
      },
    ]);
    expect(await getContainerId("roubo-project-bench-1", "db")).toBe("abc123def456");
  });

  it("returns null when no container matches", async () => {
    mockListContainers.mockResolvedValue([
      {
        Id: "other",
        Labels: {
          "com.docker.compose.project": "other-project",
          "com.docker.compose.service": "web",
        },
      },
    ]);
    expect(await getContainerId("roubo-project-bench-1", "db")).toBeNull();
  });

  it("returns null when listContainers throws", async () => {
    mockListContainers.mockRejectedValue(new Error("docker down"));
    expect(await getContainerId("p", "db")).toBeNull();
  });
});

describe("getContainerInfoById", () => {
  it("returns identity and published port for any container, by full or short id", async () => {
    mockListContainers.mockResolvedValue([
      {
        Id: "abc123def456789",
        Names: ["/my-postgres"],
        Ports: [{ PrivatePort: 5432, PublicPort: 5433 }],
        State: "running",
      },
    ]);
    expect(await getContainerInfoById("abc123def456789")).toEqual({
      id: "abc123def456",
      name: "my-postgres",
      port: 5433,
      status: "running",
    });
    // matches on the short (12-char) id too
    expect(await getContainerInfoById("abc123def456")).toMatchObject({ id: "abc123def456" });
  });

  it("returns undefined port when the container publishes none", async () => {
    mockListContainers.mockResolvedValue([
      {
        Id: "abc123def456789",
        Names: ["/redis"],
        Ports: [{ PrivatePort: 6379 }],
        State: "running",
      },
    ]);
    const info = await getContainerInfoById("abc123def456789");
    expect(info?.port).toBeUndefined();
  });

  it("returns null when no container matches", async () => {
    mockListContainers.mockResolvedValue([
      { Id: "other", Names: ["/other"], Ports: [], State: "running" },
    ]);
    expect(await getContainerInfoById("missing")).toBeNull();
  });

  it("returns null when listContainers throws", async () => {
    mockListContainers.mockRejectedValue(new Error("docker down"));
    expect(await getContainerInfoById("abc")).toBeNull();
  });
});
