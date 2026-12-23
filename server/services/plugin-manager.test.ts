import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { mkdtemp, rm, symlink, writeFile, mkdir, stat } from "node:fs/promises";
import os, { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  BrokerContext,
  PluginEnableState,
  PluginProvenanceRecord,
  PluginRecord,
} from "@roubo/shared";
import type { ConnectionStatus } from "@roubo/plugin-sdk";

vi.mock("./project-registry.js", () => ({
  getProjects: vi.fn(() => []),
}));
vi.mock("./active-plugin.js", () => ({
  resolveActivePlugin: vi.fn(() => null),
}));
// FR-004 / NFR-001: uninstall/disable evict the persistent disk cache. Mock the
// query service so the call-site is asserted without touching the real on-disk
// cache or pulling its module graph into the plugin-manager unit tests.
const cutListMocks = vi.hoisted(() => ({
  evictPlugin: vi.fn<(id: string) => void>(),
  evictProject: vi.fn<(id: string) => void>(),
}));
vi.mock("./cut-list-query-service.js", () => ({
  cutListQueryService: cutListMocks,
}));

// Mock the persistence boundary so plugin-manager tests don't touch the real
// ~/.roubo/plugins-state.json. The unit-tested behaviour is "plugin-manager
// calls these in the right order": the actual file IO is covered by
// plugin-enable-state.test.ts and the migrate integration test.
const enableStateMocks = vi.hoisted(() => {
  return {
    loadEnableState: vi.fn<() => PluginEnableState | null>(() => null),
    saveEnableState: vi.fn<(s: PluginEnableState) => void>(),
    setPluginEnabled: vi.fn<(id: string, enabled: boolean) => PluginEnableState>(),
    setPluginEnableValue:
      vi.fn<(id: string, value: PluginEnableState["plugins"][string]) => PluginEnableState>(),
    removePlugin: vi.fn<(id: string) => void>(),
  };
});
vi.mock("./plugin-enable-state.js", () => enableStateMocks);

// #884 (CP-TC-096): uninstall drops the plugin's ConsentRecord. Mock the
// consent-state persistence boundary so the uninstall call-site is asserted
// without touching the real ~/.roubo/plugins-consent.json (the file IO itself is
// covered by plugin-consent-state.test.ts). uninstallForUpdate must NOT call it.
const consentStateMocks = vi.hoisted(() => ({
  removeConsent: vi.fn<(id: string) => void>(),
  hasConsent: vi.fn<(id: string) => boolean>(() => true),
}));
vi.mock("./plugin-consent-state.js", () => consentStateMocks);

// #966 (CPHMTP-FR-005/006): makeRecord stamps a rebuilt record with the
// marketplace source the consumer chose, read back from the provenance ledger.
// Mock that persistence boundary for the same reason as the two above: these
// tests must not touch the real ~/.roubo/plugins-provenance.json (the file IO is
// covered by plugin-provenance-state.test.ts).
const provenanceStateMocks = vi.hoisted(() => ({
  getProvenance: vi.fn<(id: string) => PluginProvenanceRecord | null>(() => null),
  recordProvenance: vi.fn(),
  removeProvenance: vi.fn<(id: string) => void>(),
  markOrphanedBySource: vi.fn<(sourceId: string) => number>(() => 0),
}));
vi.mock("./plugin-provenance-state.js", () => provenanceStateMocks);

// dockerode is lazy-imported by the real isolation probe (#684) and by
// ensureImage (#742). Mock it so the boot-install and image-pull branches can
// be exercised without a live daemon. Individual mocks are reassigned per test.
let dockerPingMock: () => Promise<unknown> = () => Promise.reject(new Error("no daemon"));
// ensureImage mocks: inspect resolves when the image is present, rejects when absent.
let dockerInspectMock: () => Promise<unknown> = () =>
  Promise.reject(Object.assign(new Error("No such image"), { statusCode: 404 }));
let dockerPullMock: (
  image: string,
  cb: (err: Error | null, stream: { pipe: () => void } | null) => void,
) => void = (_image, cb) => cb(null, { pipe: () => {} });
let dockerFollowProgressMock: (stream: unknown, cb: (err: Error | null) => void) => void = (
  _stream,
  cb,
) => cb(null);
// removeSandboxContainer mock (#1501): a stop of a docker-tier plugin
// force-removes its named container through getContainer(name).remove().
let dockerRemoveMock: (name: string, opts: unknown) => Promise<unknown> = () => Promise.resolve();

vi.mock("dockerode", () => ({
  default: class {
    ping() {
      return dockerPingMock();
    }
    getImage(_name: string) {
      return { inspect: () => dockerInspectMock() };
    }
    pull(image: string, cb: (err: Error | null, stream: unknown) => void) {
      return dockerPullMock(image, cb as Parameters<typeof dockerPullMock>[1]);
    }
    getContainer(name: string) {
      return { remove: (opts: unknown) => dockerRemoveMock(name, opts) };
    }
    modem = {
      followProgress: (stream: unknown, cb: (err: Error | null) => void) => {
        return dockerFollowProgressMock(stream, cb);
      },
    };
  },
}));

// child_process.spawn is the real seam plugin-manager uses to launch plugins.
// Mock it so individual tests can make a specific spawn attempt fail (e.g. the
// docker invocation) while every other test delegates to the real spawn and is
// unaffected. `override` is null by default, so the file-wide behaviour is the
// real spawn; a test sets `override` to intercept and resets it in afterEach.
// #742: exercises the sandbox-fallback retry-on-floor branch.
//
// The docker probe also asks `/bin/sh -c "command -v docker"` whether the CLI
// is on PATH. That lookup is answered as found here, so a test that selects the
// docker rung through a mocked daemon ping does not depend on whether the
// machine running the suite has Docker installed.
type SpawnFn = (typeof import("node:child_process"))["spawn"];
const childProcessControl = vi.hoisted(() => ({
  override: null as SpawnFn | null,
  real: null as SpawnFn | null,
}));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  childProcessControl.real = actual.spawn;
  const isDockerCliLookup = (args: Parameters<SpawnFn>): boolean =>
    args[0] === "/bin/sh" && Array.isArray(args[1]) && args[1][1] === "command -v docker";
  return {
    ...actual,
    spawn: ((...args: Parameters<SpawnFn>) => {
      if (isDockerCliLookup(args)) return actual.spawn("/bin/sh", ["-c", "exit 0"], args[2]);
      return (childProcessControl.override ?? actual.spawn)(...args);
    }) as SpawnFn,
  };
});

// registerHostHandlers is the first await in spawnPlugin after the child is
// live. Gate it so a test can crash the child inside that wiring window, or
// fail the wiring outright. `failOnClose` instead fails the wiring the moment
// the connection closes or is disposed, as the real wiring does when the child
// dies. The close can run before or after the child's `exit` event. When the
// exit comes first, handleChildExit disposes the connection, and vscode-jsonrpc
// sends no close event after a dispose, so waiting on the close alone would
// never settle. Both are one-shot, so a respawn is never held, and off by
// default, so every other test sees the real function.
const hostHandlersControl = vi.hoisted(() => ({
  gate: null as Promise<void> | null,
  failOnClose: false,
}));
vi.mock("./plugin-host-api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./plugin-host-api.js")>();
  return {
    ...actual,
    registerHostHandlers: async (...args: Parameters<typeof actual.registerHostHandlers>) => {
      const gate = hostHandlersControl.gate;
      hostHandlersControl.gate = null;
      if (gate) await gate;
      if (hostHandlersControl.failOnClose) {
        hostHandlersControl.failOnClose = false;
        const connection = args[0];
        await new Promise<void>((resolve) => {
          connection.onClose(() => resolve());
          const dispose = connection.dispose.bind(connection);
          connection.dispose = () => {
            resolve();
            dispose();
          };
        });
        throw new Error("Connection is closed.");
      }
      return actual.registerHostHandlers(...args);
    },
  };
});

// #1269 (APCC-TC-009), #1345 and APCC-NFR-003: simulate a host that predates a manifest
// key. The switch swaps the strict manifest schema for the same strict schema
// with the named keys removed, which is the schema the older host shipped, so a
// manifest declaring one fails the parse on an unrecognised key exactly as it
// would there. `drop` names the keys that host did not know: `choiceProbes` for
// a pre-1.6.0 host, `agentPermissionRuleTiers` for a pre-1.8.0 one,
// `agentInstallGuidance` for a pre-1.9.0 one. Off by
// default: every other test in this file sees the real schema.
const manifestSchemaControl = vi.hoisted(() => ({
  preFloor: false,
  drop: ["choiceProbes"] as string[],
}));
vi.mock("../../shared/plugin-manifest-schema.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/plugin-manifest-schema.js")>();
  const { z } = await import("zod");
  const preFloorSchemaFor = (drop: string[]) => {
    const shape = Object.fromEntries(
      Object.entries(actual.PluginManifestSchema.shape).filter(([key]) => !drop.includes(key)),
    );
    return z.object(shape as typeof actual.PluginManifestSchema.shape).strict();
  };
  return {
    ...actual,
    get PluginManifestSchema() {
      return manifestSchemaControl.preFloor
        ? preFloorSchemaFor(manifestSchemaControl.drop)
        : actual.PluginManifestSchema;
    },
  };
});

// The stop's SIGKILL goes through tree-kill. `failNextSigkill` makes the next
// SIGKILL report an error without sending the signal, as an EPERM would, so a
// test can leave a stopped child alive and deliver its exit later (#1387).
// One-shot and off by default: every other call is the real tree-kill.
const treeKillControl = vi.hoisted(() => ({ failNextSigkill: false }));
vi.mock("tree-kill", async (importOriginal) => {
  const real = (await importOriginal<typeof import("tree-kill")>()).default;
  return {
    default: ((pid, signal, callback) => {
      if (signal === "SIGKILL" && treeKillControl.failNextSigkill) {
        treeKillControl.failNextSigkill = false;
        callback?.(new Error("kill EPERM"));
        return;
      }
      real(pid, signal, callback);
    }) as typeof real,
  };
});

beforeEach(() => {
  treeKillControl.failNextSigkill = false;
  enableStateMocks.loadEnableState.mockReset().mockReturnValue(null);
  enableStateMocks.saveEnableState.mockReset();
  enableStateMocks.setPluginEnabled.mockReset().mockImplementation((id, enabled) => ({
    schemaVersion: 1,
    installInitialized: true,
    plugins: { [id]: enabled ? "enabled" : "disabled" },
  }));
  enableStateMocks.setPluginEnableValue.mockReset().mockImplementation((id, value) => ({
    schemaVersion: 1,
    installInitialized: true,
    plugins: { [id]: value },
  }));
  enableStateMocks.removePlugin.mockReset();
  consentStateMocks.removeConsent.mockReset();
  consentStateMocks.hasConsent.mockReset().mockReturnValue(true);
  provenanceStateMocks.removeProvenance.mockReset();
  provenanceStateMocks.getProvenance.mockReset();
  provenanceStateMocks.getProvenance.mockReturnValue(null);
  cutListMocks.evictPlugin.mockReset();
  cutListMocks.evictProject.mockReset();
  childProcessControl.override = null;
  hostHandlersControl.gate = null;
  hostHandlersControl.failOnClose = false;
});

import * as pluginManager from "./plugin-manager.js";
import * as projectRegistry from "./project-registry.js";
import * as activePlugin from "./active-plugin.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_ROOT = path.join(here, "__fixtures__", "plugins");

async function loadManager() {
  pluginManager.__test.reset();
  return pluginManager;
}

interface Sandbox {
  bundledDir: string;
  userDir: string;
  cleanup: () => Promise<void>;
}

async function makeSandbox(opts: { bundled?: string[]; user?: string[] }): Promise<Sandbox> {
  const root = await mkdtemp(path.join(tmpdir(), "roubo-plugin-test-"));
  const bundledDir = path.join(root, "bundled");
  const userDir = path.join(root, "user");
  await mkdir(bundledDir, { recursive: true });
  await mkdir(userDir, { recursive: true });
  // Symlink (not copy) so the fixture's `require("vscode-jsonrpc/node")`
  // resolves via the project's node_modules through the realpath walk.
  for (const id of opts.bundled ?? []) {
    await symlink(path.join(FIXTURES_ROOT, id), path.join(bundledDir, id), "dir");
  }
  for (const id of opts.user ?? []) {
    await symlink(path.join(FIXTURES_ROOT, id), path.join(userDir, id), "dir");
  }
  process.env.ROUBO_BUNDLED_PLUGINS_DIR = bundledDir;
  process.env.ROUBO_USER_PLUGINS_DIR = userDir;
  return {
    bundledDir,
    userDir,
    cleanup: async () => {
      // Drain any in-flight writeLog calls before clearing ROUBO_USER_PLUGINS_DIR so logs from
      // the just-finished test don't race the env-var clear and leak into ~/.roubo.
      await pluginManager.__test.flushLogs();
      delete process.env.ROUBO_BUNDLED_PLUGINS_DIR;
      delete process.env.ROUBO_USER_PLUGINS_DIR;
      await rm(root, { recursive: true, force: true });
    },
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

async function waitForProcessGone(pid: number): Promise<void> {
  await waitFor(() => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  }, 5_000);
}

function need<T>(value: T | undefined | null, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`expected ${label} to be defined`);
  }
  return value;
}

function findRecord(records: PluginRecord[], id: string, source?: string): PluginRecord {
  const match = records.find((r) => r.id === id && (source === undefined || r.source === source));
  return need(match, `plugin ${id}`);
}

function getManager(): typeof pluginManager {
  return need(mgr, "manager");
}

let sandbox: Sandbox | null = null;
let mgr: typeof pluginManager | null = null;

afterEach(async () => {
  if (mgr) {
    try {
      await mgr.shutdown();
    } catch {
      // ignore
    }
    mgr = null;
  }
  if (sandbox) {
    await sandbox.cleanup();
    sandbox = null;
  }
});

describe("host-API version", () => {
  it("reports host-API 1.9.0 (agentInstallGuidance floor: APCC-NFR-003)", () => {
    expect(pluginManager.HOST_API_VERSION).toBe("1.9.0");
  });
});

describe("discovery", () => {
  it("discovers manifests from both bundled and user roots", async () => {
    sandbox = await makeSandbox({ bundled: ["echo"], user: ["incompatible"] });
    mgr = await loadManager();
    await mgr.initialize();
    const installed = mgr.listInstalled();
    const ids = installed.map((p) => p.id).sort();
    expect(ids).toEqual(["echo", "incompatible"]);
    expect(findRecord(installed, "echo").source).toBe("bundled");
    expect(findRecord(installed, "incompatible").source).toBe("user");
  });

  // #966 AC4 / CPHMTP-TC-042: a record is re-derived from the plugin
  // directory on every load, so the source the consumer chose at install can only
  // survive via the ledger. These assert the read-back that makes the choice (and
  // its trust treatment) durable across a reload.
  describe("marketplace provenance stamping (#966, AC4)", () => {
    it("stamps a record from its ledger row", async () => {
      provenanceStateMocks.getProvenance.mockImplementation((id) =>
        id === "echo"
          ? {
              pluginId: "echo",
              sourceId: "marketplace-acme-example-1a2b3c4d",
              sourceUrl: "https://marketplace.acme.example/catalog.json",
              unverified: true,
              installedAt: "2026-07-01T00:00:00.000Z",
            }
          : null,
      );
      sandbox = await makeSandbox({ user: ["echo"] });
      mgr = await loadManager();
      await mgr.initialize();

      const echo = findRecord(mgr.listInstalled(), "echo");
      expect(echo.sourceId).toBe("marketplace-acme-example-1a2b3c4d");
      expect(echo.sourceUrl).toBe("https://marketplace.acme.example/catalog.json");
      expect(echo.unverified).toBe(true);
    });

    // #968 / CPHMTP-FR-009 AC4: the source-removal stamp survives the rebuild
    // too, so an orphaned plugin still reads as orphaned after a restart.
    it("stamps orphaned from the ledger row when the source was removed", async () => {
      provenanceStateMocks.getProvenance.mockImplementation((id) =>
        id === "echo"
          ? {
              pluginId: "echo",
              sourceId: "marketplace-acme-example-1a2b3c4d",
              sourceUrl: "https://marketplace.acme.example/catalog.json",
              unverified: true,
              orphaned: true,
              installedAt: "2026-07-01T00:00:00.000Z",
            }
          : null,
      );
      sandbox = await makeSandbox({ user: ["echo"] });
      mgr = await loadManager();
      await mgr.initialize();

      const echo = findRecord(mgr.listInstalled(), "echo");
      expect(echo.orphaned).toBe(true);
      // The URL outlives the source row it came from.
      expect(echo.sourceUrl).toBe("https://marketplace.acme.example/catalog.json");
    });

    it("omits orphaned for a plugin whose source is still registered", async () => {
      provenanceStateMocks.getProvenance.mockImplementation((id) =>
        id === "echo"
          ? {
              pluginId: "echo",
              sourceId: "marketplace-acme-example-1a2b3c4d",
              sourceUrl: "https://marketplace.acme.example/catalog.json",
              unverified: true,
              installedAt: "2026-07-01T00:00:00.000Z",
            }
          : null,
      );
      sandbox = await makeSandbox({ user: ["echo"] });
      mgr = await loadManager();
      await mgr.initialize();

      // Absent, not present-and-false: absent is what reads as "not orphaned".
      const echo = findRecord(mgr.listInstalled(), "echo");
      expect(echo).not.toHaveProperty("orphaned");
      expect(echo.unverified).toBe(true);
    });

    it("omits the keys entirely for a plugin with no ledger row", async () => {
      provenanceStateMocks.getProvenance.mockReturnValue(null);
      sandbox = await makeSandbox({ user: ["echo"] });
      mgr = await loadManager();
      await mgr.initialize();

      // Absent, not present-and-undefined: absent is what reads as
      // first-party / verified, so an install predating the ledger needs no
      // migration.
      const echo = findRecord(mgr.listInstalled(), "echo");
      expect(echo).not.toHaveProperty("sourceId");
      expect(echo).not.toHaveProperty("sourceUrl");
      expect(echo).not.toHaveProperty("unverified");
      expect(echo).not.toHaveProperty("orphaned");
    });
  });

  it("flags invalid manifest as 'invalid' and continues boot (IP-TC-002, IP-FR-033)", async () => {
    sandbox = await makeSandbox({
      bundled: ["echo", "invalid-manifest"],
    });
    mgr = await loadManager();
    await mgr.initialize();
    const installed = mgr.listInstalled();
    const invalid = findRecord(installed, "invalid-manifest");
    expect(invalid.status).toBe("invalid");
    expect(invalid.lastError?.code).toBe("invalid-manifest");
    const echo = findRecord(installed, "echo");
    expect(echo.status).toBe("enabled");
    expect(echo.pid).not.toBeNull();
  });

  it("flags incompatible plugin and does not spawn it (IP-TC-003)", async () => {
    sandbox = await makeSandbox({ bundled: ["incompatible"] });
    mgr = await loadManager();
    await mgr.initialize();
    const installed = mgr.listInstalled();
    expect(installed).toHaveLength(1);
    expect(installed[0].status).toBe("incompatible");
    expect(installed[0].pid).toBeNull();
  });

  it("prefers bundled over user when ids collide", async () => {
    sandbox = await makeSandbox({ bundled: ["echo"], user: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    const installed = mgr.listInstalled();
    const bundled = findRecord(installed, "echo", "bundled");
    expect(bundled.status).toBe("enabled");
    const userDup = installed.find(
      (p) => p.source === "user" && p.lastError?.code === "duplicate-id",
    );
    expect(userDup).toBeDefined();
  });

  it("resolves a relative plugins root against cwd before discovery (CodeQL #117 barrier)", async () => {
    // discoverRoot now resolves the env-overridable root and runs a
    // path-containment barrier before readdir (the CodeQL #117 sanitizer). A
    // relative ROUBO_BUNDLED_PLUGINS_DIR is normalised to an absolute path under
    // cwd, passes the barrier, and is discovered from there rather than throwing.
    sandbox = await makeSandbox({});
    const cwd = process.cwd();
    const relName = path.join("roubo-rel-plugins-test", "bundled");
    const absRel = path.join(cwd, relName);
    await mkdir(absRel, { recursive: true });
    await symlink(path.join(FIXTURES_ROOT, "echo"), path.join(absRel, "echo"), "dir");
    process.env.ROUBO_BUNDLED_PLUGINS_DIR = relName;
    mgr = await loadManager();
    try {
      await mgr.initialize();
      const installed = mgr.listInstalled();
      const echo = findRecord(installed, "echo", "bundled");
      expect(echo.status).toBe("enabled");
    } finally {
      await rm(path.join(cwd, "roubo-rel-plugins-test"), { recursive: true, force: true });
    }
  });
});

describe("an unknown manifest key is reported against the declared roubo range (#1118)", () => {
  const UNKNOWN_KEY = "somethingThisHostDoesNotKnow";

  function manifestWithUnknownKey(id: string, roubo: string): string {
    return `id: ${id}
name: Future Plugin
version: 0.0.0
description: Declares a field this host does not know
kind: integration
roubo: ${roubo}
entry: ./index.cjs
${UNKNOWN_KEY}:
  - /opt/thing
permissions:
  network:
    hosts: []
  credentials:
    slots: []
  filesystem:
    paths: []
  processes: false
`;
  }

  async function writePlugin(dir: string, id: string, manifest: string): Promise<void> {
    const pluginDir = path.join(dir, id);
    await mkdir(pluginDir, { recursive: true });
    await writeFile(path.join(pluginDir, "roubo-plugin.yaml"), manifest, "utf8");
  }

  it("reports incompatible-host naming the required Roubo version, not a zod error", async () => {
    sandbox = await makeSandbox({});
    await writePlugin(sandbox.bundledDir, "future", manifestWithUnknownKey("future", "^9.0.0"));
    mgr = await loadManager();
    await mgr.initialize();
    const installed = mgr.listInstalled();
    expect(installed).toHaveLength(1);
    const record = installed[0];
    expect(record.status).toBe("incompatible");
    expect(record.lastError?.code).toBe("incompatible-host");
    expect(record.lastError?.message).toBe(
      `Plugin requires roubo "^9.0.0" but host is ${pluginManager.HOST_API_VERSION}`,
    );
    expect(record.lastError?.message).not.toContain(UNKNOWN_KEY);
    expect(record.pid).toBeNull();
  });

  it("still fails the strict parse when the host IS in the declared range", async () => {
    // The range check must not become a way to smuggle an unknown key past
    // validation: a manifest this host satisfies is rejected exactly as before.
    sandbox = await makeSandbox({});
    await writePlugin(sandbox.bundledDir, "in-range", manifestWithUnknownKey("in-range", "^1.0.0"));
    mgr = await loadManager();
    await mgr.initialize();
    const installed = mgr.listInstalled();
    expect(installed).toHaveLength(1);
    const record = installed[0];
    expect(record.status).toBe("invalid");
    expect(record.lastError?.code).toBe("invalid-manifest");
    expect(record.lastError?.message).toContain(UNKNOWN_KEY);
  });

  it("leaves the record shape unchanged for a manifest that already parses", async () => {
    // The `incompatible` fixture parses cleanly and reaches the existing range
    // check, so it keeps a non-null manifest and its manifest-declared id.
    sandbox = await makeSandbox({ bundled: ["incompatible"] });
    mgr = await loadManager();
    await mgr.initialize();
    const record = findRecord(mgr.listInstalled(), "incompatible");
    expect(record.status).toBe("incompatible");
    expect(record.manifest).not.toBeNull();
    expect(record.manifest?.id).toBe("incompatible");
    expect(record.lastError).toEqual({
      code: "incompatible-host",
      message: `Plugin requires roubo "^2.0.0" but host is ${pluginManager.HOST_API_VERSION}`,
    });
  });
});

// #1269 (APCC-NFR-004, APCC-TC-009): a plugin declaring the 1.6.0
// `choiceProbes` key pins `roubo: ^1.6.0`, and a host below that floor must
// refuse it with the version it needs, never with an unrecognised-key error.
// Both kinds of older host are simulated: one whose strict schema does not know
// the key (the refusal has to come from the declared range before the schema
// error wins, #1118) and one that knows the key but sits below the floor. The
// fixture is a real on-disk manifest, so this is a gate on the behaviour rather
// than a release-order convention.
describe("a below-floor host refuses a choice-probe manifest by version (#1269)", () => {
  const FIXTURE = "agent-choice-probe";
  const PRE_FLOOR_HOST = "1.5.0";
  const REFUSAL = `Plugin requires roubo "^1.6.0" but host is ${PRE_FLOOR_HOST}`;

  afterEach(() => {
    manifestSchemaControl.preFloor = false;
    manifestSchemaControl.drop = ["choiceProbes"];
  });

  it("the fixture declares the 1.6.0 key and pins the 1.6.0 floor", async () => {
    const { parseManifest } = await import("@roubo/shared");
    const { readFile } = await import("node:fs/promises");
    const manifestPath = path.join(FIXTURES_ROOT, FIXTURE, "roubo-plugin.yaml");
    const parsed = parseManifest(await readFile(manifestPath, "utf8"), manifestPath);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.manifest.kind).toBe("agent");
    expect(parsed.manifest.roubo).toBe("^1.6.0");
    expect(parsed.manifest.choiceProbes).toEqual({
      model: { command: "probe-agent", args: ["models"], parse: "dash-line-pairs" },
    });

    // The simulated older host genuinely fails the strict parse on that key.
    manifestSchemaControl.preFloor = true;
    const preFloor = parseManifest(await readFile(manifestPath, "utf8"), manifestPath);
    expect(preFloor.ok).toBe(false);
    if (preFloor.ok) return;
    expect(preFloor.error.message).toContain("choiceProbes");
    expect(preFloor.error.declaredRoubo).toBe("^1.6.0");
  });

  it("a host whose schema lacks the key names the version it needs, not the unrecognised key", async () => {
    manifestSchemaControl.preFloor = true;
    sandbox = await makeSandbox({ bundled: [FIXTURE] });
    mgr = await loadManager();
    mgr.__test.setHostApiVersion(PRE_FLOOR_HOST);
    await mgr.initialize();
    const installed = mgr.listInstalled();
    expect(installed).toHaveLength(1);
    const record = installed[0];
    expect(record.status).toBe("incompatible");
    expect(record.lastError?.code).toBe("incompatible-host");
    expect(record.lastError?.message).toBe(REFUSAL);
    expect(record.lastError?.message).not.toContain("choiceProbes");
    expect(record.lastError?.message).not.toMatch(/unrecognized|unrecognised/i);
    expect(record.pid).toBeNull();
  });

  it("a host that knows the key but sits below the floor gives the same refusal", async () => {
    sandbox = await makeSandbox({ bundled: [FIXTURE] });
    mgr = await loadManager();
    mgr.__test.setHostApiVersion(PRE_FLOOR_HOST);
    await mgr.initialize();
    const record = findRecord(mgr.listInstalled(), FIXTURE);
    expect(record.status).toBe("incompatible");
    expect(record.manifest?.choiceProbes).toBeDefined();
    expect(record.lastError).toEqual({ code: "incompatible-host", message: REFUSAL });
    expect(record.pid).toBeNull();
  });

  it("the current host accepts the manifest and spawns the plugin", async () => {
    sandbox = await makeSandbox({ bundled: [FIXTURE] });
    mgr = await loadManager();
    await mgr.initialize();
    const record = findRecord(mgr.listInstalled(), FIXTURE);
    expect(record.lastError).toBeFalsy();
    expect(record.status).toBe("enabled");
    expect(record.manifest?.choiceProbes?.model.parse).toBe("dash-line-pairs");
    expect(typeof record.pid).toBe("number");
  });

  it("the range gate takes the host version it compares against", () => {
    const gate = pluginManager.__test.incompatibleRangeMessage;
    expect(gate("^1.6.0", PRE_FLOOR_HOST)).toBe(REFUSAL);
    expect(gate("^1.6.0", "1.6.0")).toBeNull();
    expect(gate("^1.6.0")).toBeNull();
  });
});

// #1345, the same gate one version up: a plugin declaring the 1.8.0
// `agentPermissionRuleTiers` key pins `roubo: ^1.8.0`, and a host below that
// floor must refuse it with the version it needs rather than an
// unrecognised-key error. The pre-floor host here is 1.7.0, a version that was
// really released (as `@roubo/plugin-sdk` 0.6.0) and really does not know the
// key, so this also proves the floors are independent rather than one lumped
// bump.
describe("a below-floor host refuses a rule-tiers manifest by version (#1345)", () => {
  const FIXTURE = "agent-rule-tiers";
  const PRE_FLOOR_HOST = "1.7.0";
  const REFUSAL = `Plugin requires roubo "^1.8.0" but host is ${PRE_FLOOR_HOST}`;

  beforeEach(() => {
    manifestSchemaControl.drop = ["agentPermissionRuleTiers"];
  });

  afterEach(() => {
    manifestSchemaControl.preFloor = false;
    manifestSchemaControl.drop = ["choiceProbes"];
  });

  it("the fixture declares the 1.8.0 key and pins the 1.8.0 floor", async () => {
    const { parseManifest } = await import("@roubo/shared");
    const { readFile } = await import("node:fs/promises");
    const manifestPath = path.join(FIXTURES_ROOT, FIXTURE, "roubo-plugin.yaml");
    const parsed = parseManifest(await readFile(manifestPath, "utf8"), manifestPath);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.manifest.kind).toBe("agent");
    expect(parsed.manifest.roubo).toBe("^1.8.0");
    expect(parsed.manifest.agentPermissionRuleTiers).toEqual(["allow", "deny"]);

    // The simulated older host genuinely fails the strict parse on that key.
    manifestSchemaControl.preFloor = true;
    const preFloor = parseManifest(await readFile(manifestPath, "utf8"), manifestPath);
    expect(preFloor.ok).toBe(false);
    if (preFloor.ok) return;
    expect(preFloor.error.message).toContain("agentPermissionRuleTiers");
    expect(preFloor.error.declaredRoubo).toBe("^1.8.0");
  });

  it("a host whose schema lacks the key names the version it needs, not the unrecognised key", async () => {
    manifestSchemaControl.preFloor = true;
    sandbox = await makeSandbox({ bundled: [FIXTURE] });
    mgr = await loadManager();
    mgr.__test.setHostApiVersion(PRE_FLOOR_HOST);
    await mgr.initialize();
    const record = findRecord(mgr.listInstalled(), FIXTURE);
    expect(record.status).toBe("incompatible");
    expect(record.lastError?.code).toBe("incompatible-host");
    expect(record.lastError?.message).toBe(REFUSAL);
    expect(record.lastError?.message).not.toContain("agentPermissionRuleTiers");
    expect(record.lastError?.message).not.toMatch(/unrecognized|unrecognised/i);
    expect(record.pid).toBeNull();
  });

  it("a host that knows the key but sits below the floor gives the same refusal", async () => {
    sandbox = await makeSandbox({ bundled: [FIXTURE] });
    mgr = await loadManager();
    mgr.__test.setHostApiVersion(PRE_FLOOR_HOST);
    await mgr.initialize();
    const record = findRecord(mgr.listInstalled(), FIXTURE);
    expect(record.status).toBe("incompatible");
    expect(record.manifest?.agentPermissionRuleTiers).toEqual(["allow", "deny"]);
    expect(record.lastError).toEqual({ code: "incompatible-host", message: REFUSAL });
    expect(record.pid).toBeNull();
  });

  it("the current host accepts the manifest and spawns the plugin", async () => {
    sandbox = await makeSandbox({ bundled: [FIXTURE] });
    mgr = await loadManager();
    await mgr.initialize();
    const record = findRecord(mgr.listInstalled(), FIXTURE);
    expect(record.lastError).toBeFalsy();
    expect(record.status).toBe("enabled");
    expect(record.manifest?.agentPermissionRuleTiers).toEqual(["allow", "deny"]);
    expect(typeof record.pid).toBe("number");
  });
});

// APCC-NFR-003, the same gate one version up again: a plugin declaring the 1.9.0
// `agentInstallGuidance` key pins `roubo: ^1.9.0`. The pre-floor host is 1.8.0,
// which hosts built from main before this key landed report without knowing it, the
// exact reason the key did not ride 1.8.0.
describe("a below-floor host refuses an install-guidance manifest by version (APCC-NFR-003)", () => {
  const FIXTURE = "agent-install-guidance";
  const PRE_FLOOR_HOST = "1.8.0";
  const REFUSAL = `Plugin requires roubo "^1.9.0" but host is ${PRE_FLOOR_HOST}`;
  const GUIDANCE = {
    install: {
      command: "curl https://example.com/install -fsS | bash",
      url: "https://example.com/docs/cli/installation",
    },
    update: { command: "guided-agent update" },
  };

  beforeEach(() => {
    manifestSchemaControl.drop = ["agentInstallGuidance"];
  });

  afterEach(() => {
    manifestSchemaControl.preFloor = false;
    manifestSchemaControl.drop = ["choiceProbes"];
  });

  it("the fixture declares the 1.9.0 key and pins the 1.9.0 floor", async () => {
    const { parseManifest } = await import("@roubo/shared");
    const { readFile } = await import("node:fs/promises");
    const manifestPath = path.join(FIXTURES_ROOT, FIXTURE, "roubo-plugin.yaml");
    const parsed = parseManifest(await readFile(manifestPath, "utf8"), manifestPath);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.manifest.kind).toBe("agent");
    expect(parsed.manifest.roubo).toBe("^1.9.0");
    expect(parsed.manifest.agentInstallGuidance).toEqual(GUIDANCE);

    manifestSchemaControl.preFloor = true;
    const preFloor = parseManifest(await readFile(manifestPath, "utf8"), manifestPath);
    expect(preFloor.ok).toBe(false);
    if (preFloor.ok) return;
    expect(preFloor.error.message).toContain("agentInstallGuidance");
    expect(preFloor.error.declaredRoubo).toBe("^1.9.0");
  });

  it("a host whose schema lacks the key names the version it needs, not the unrecognised key", async () => {
    manifestSchemaControl.preFloor = true;
    sandbox = await makeSandbox({ bundled: [FIXTURE] });
    mgr = await loadManager();
    mgr.__test.setHostApiVersion(PRE_FLOOR_HOST);
    await mgr.initialize();
    const record = findRecord(mgr.listInstalled(), FIXTURE);
    expect(record.status).toBe("incompatible");
    expect(record.lastError?.code).toBe("incompatible-host");
    expect(record.lastError?.message).toBe(REFUSAL);
    expect(record.lastError?.message).not.toContain("agentInstallGuidance");
    expect(record.lastError?.message).not.toMatch(/unrecognized|unrecognised/i);
    expect(record.pid).toBeNull();
  });

  it("the current host accepts the manifest and spawns the plugin", async () => {
    sandbox = await makeSandbox({ bundled: [FIXTURE] });
    mgr = await loadManager();
    await mgr.initialize();
    const record = findRecord(mgr.listInstalled(), FIXTURE);
    expect(record.lastError).toBeFalsy();
    expect(record.status).toBe("enabled");
    expect(record.manifest?.agentInstallGuidance).toEqual(GUIDANCE);
    expect(typeof record.pid).toBe("number");
  });
});

// Clean break (#858 / #993, CPHM-FR-008 /
// NFR-005): the app no longer ships or discovers a bundled plugin source dir,
// and the first-run SEED channel was retired. First-party plugins install from
// the NETWORK marketplace catalog on demand.
describe("clean break: bundled discovery dropped (#858, CPHM-FR-008 / NFR-005)", () => {
  it("returns no app-bundled plugin root in production (no ROUBO_BUNDLED_PLUGINS_DIR)", () => {
    const prev = process.env.ROUBO_BUNDLED_PLUGINS_DIR;
    delete process.env.ROUBO_BUNDLED_PLUGINS_DIR;
    try {
      expect(pluginManager.__test.bundledRoot()).toBeNull();
    } finally {
      if (prev !== undefined) process.env.ROUBO_BUNDLED_PLUGINS_DIR = prev;
    }
  });

  it("still honours an explicit ROUBO_BUNDLED_PLUGINS_DIR override (test/diagnostic seam)", () => {
    const prev = process.env.ROUBO_BUNDLED_PLUGINS_DIR;
    process.env.ROUBO_BUNDLED_PLUGINS_DIR = path.join(tmpdir(), "some-bundled-root");
    try {
      expect(pluginManager.__test.bundledRoot()).toBe(path.join(tmpdir(), "some-bundled-root"));
    } finally {
      if (prev === undefined) delete process.env.ROUBO_BUNDLED_PLUGINS_DIR;
      else process.env.ROUBO_BUNDLED_PLUGINS_DIR = prev;
    }
  });
});

// #651 (CP-FR-010, CP-FR-003): a component-kind plugin is discovered,
// validated against HOST_API_VERSION, spawned, and supervised exactly as an
// integration plugin. The supervision path is kind-agnostic; these tests pin
// that a `kind: component` manifest rides the same discovery/spawn/restart
// machinery, and that the live connection is reachable for the registry.
describe("component plugins (#651)", () => {
  it("discovers, validates, and spawns a component plugin like an integration plugin", async () => {
    sandbox = await makeSandbox({ bundled: ["component-echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    const rec = findRecord(mgr.listInstalled(), "component-echo");
    expect(rec.manifest?.kind).toBe("component");
    expect(rec.status).toBe("enabled");
    expect(typeof rec.pid).toBe("number");
    const pid = need(rec.pid, "pid");
    expect(() => process.kill(pid, 0)).not.toThrow();
  });

  it("round-trips a JSON-RPC request to a component plugin via invoke", async () => {
    sandbox = await makeSandbox({ bundled: ["component-echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    const result = await mgr.invoke<string>("component-echo", "ping", undefined);
    expect(result).toBe("pong");
  });

  // #884 (CP-TC-005): getComponentManifests exposes only component-kind
  // manifests, which the project registry uses to validate component bindings.
  it("getComponentManifests returns only component-kind manifests", async () => {
    sandbox = await makeSandbox({ bundled: ["component-echo", "echo"] });
    mgr = await loadManager();
    await mgr.initialize();

    const manifests = mgr.getComponentManifests();
    expect(manifests.map((m) => m.id)).toEqual(["component-echo"]);
    expect(manifests.every((m) => m.kind === "component")).toBe(true);
    // The integration-kind "echo" plugin is installed but excluded.
    expect(manifests.some((m) => m.id === "echo")).toBe(false);
  });

  it("exposes the live connection for a running component plugin via getConnection", async () => {
    sandbox = await makeSandbox({ bundled: ["component-echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    const connection = mgr.getConnection("component-echo");
    expect(connection).not.toBeNull();
    // The shared, spawn-once-per-plugin connection is stable across calls so
    // benches multiplexing the same plugin observe the same object.
    expect(mgr.getConnection("component-echo")).toBe(connection);
  });

  it("returns null from getConnection for an unknown or stopped plugin", async () => {
    sandbox = await makeSandbox({ bundled: ["component-echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    expect(mgr.getConnection("does-not-exist")).toBeNull();
    await mgr.disable("component-echo");
    expect(mgr.getConnection("component-echo")).toBeNull();
  });

  it("records an incompatible component manifest as 'incompatible' and never spawns it", async () => {
    sandbox = await makeSandbox({ bundled: ["component-incompatible"] });
    mgr = await loadManager();
    await mgr.initialize();
    const installed = mgr.listInstalled();
    expect(installed).toHaveLength(1);
    const rec = installed[0];
    expect(rec.manifest?.kind).toBe("component");
    expect(rec.status).toBe("incompatible");
    expect(rec.lastError?.code).toBe("incompatible-host");
    expect(rec.pid).toBeNull();
    expect(mgr.getConnection("component-incompatible")).toBeNull();
  });

  it("records an invalid component manifest as 'invalid' and never spawns it", async () => {
    sandbox = await makeSandbox({ bundled: ["component-echo", "invalid-manifest"] });
    mgr = await loadManager();
    await mgr.initialize();
    const installed = mgr.listInstalled();
    const invalid = findRecord(installed, "invalid-manifest");
    expect(invalid.status).toBe("invalid");
    expect(invalid.pid).toBeNull();
    // The valid component sibling still boots: one bad manifest doesn't stop
    // the rest (existing integration discovery is unaffected).
    const good = findRecord(installed, "component-echo");
    expect(good.status).toBe("enabled");
  });

  it("supervises a crashing component plugin under the same restart budget", async () => {
    // component-incompatible never spawns; reuse the integration `crashy`
    // fixture alongside a component plugin to prove the supervision path is
    // shared and the component sibling keeps running (graceful degradation).
    sandbox = await makeSandbox({ bundled: ["component-echo", "crashy"] });
    mgr = await loadManager();
    await mgr.initialize();
    await waitFor(() => {
      const rec = getManager()
        .listInstalled()
        .find((p) => p.id === "crashy");
      return !!rec && rec.status === "errored";
    }, 15_000);
    const crashy = findRecord(mgr.listInstalled(), "crashy");
    expect(crashy.lastError?.code).toBe("restart-budget-exhausted");
    // The component plugin is unaffected by its sibling exhausting its budget.
    const component = findRecord(mgr.listInstalled(), "component-echo");
    expect(component.status).toBe("enabled");
  }, 30_000);
});

// #1026 (AP-FR-001, AP-NFR-001): an agent-kind plugin rides the SAME
// kind-agnostic discovery / spawn / supervision machinery as an integration
// plugin, answers the declarative `translateLaunch` contract method, and is
// granted NO component broker surface (`host.process.start`/`run`/`stop`/
// `status`/`logs`, `host.docker.*`, `host.ports.*`), only the same v1 host
// surface an integration plugin already gets. That absence is the "no new
// privileges" guarantee, so it is asserted here rather than assumed.
describe("agent plugins (#1026)", () => {
  it("discovers, validates, and spawns an agent plugin like an integration plugin", async () => {
    sandbox = await makeSandbox({ bundled: ["agent-echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    const rec = findRecord(mgr.listInstalled(), "agent-echo");
    expect(rec.manifest?.kind).toBe("agent");
    // The per-agent candidate list a real on-disk manifest declares survives
    // discovery, so `createAgentSession` and the version probe can resolve the
    // CLI from it (#1115). The base name is not `claude`, which is the whole
    // point: core's own table knows one base name and is frozen there.
    expect(rec.manifest?.agentInstallLocations).toEqual([
      "~/.local/bin/echo-agent",
      "/opt/homebrew/bin/echo-agent",
      "/usr/local/bin/echo-agent",
    ]);
    expect(rec.status).toBe("enabled");
    expect(typeof rec.pid).toBe("number");
    const pid = need(rec.pid, "pid");
    expect(() => process.kill(pid, 0)).not.toThrow();
  });

  it("answers the translateLaunch RPC with a launch descriptor", async () => {
    sandbox = await makeSandbox({ bundled: ["agent-echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    const descriptor = await mgr.invoke<{
      schemaVersion: number;
      kind: string;
      command: string;
      args: string[];
      cwd?: string;
    }>("agent-echo", "translateLaunch", {
      config: { model: "haiku" },
      context: {
        projectId: "proj",
        benchId: 1,
        workspacePath: "/tmp/ws",
        sessionId: "s-1",
        effectiveConfig: {},
      },
    });
    expect(descriptor.schemaVersion).toBe(1);
    expect(descriptor.kind).toBe("agent-launch");
    expect(descriptor.command).toBe("echo-agent");
    expect(descriptor.cwd).toBe("/tmp/ws");
  });

  it("getAgentManifests returns only agent-kind manifests", async () => {
    sandbox = await makeSandbox({ bundled: ["agent-echo", "component-echo", "echo"] });
    mgr = await loadManager();
    await mgr.initialize();

    const manifests = mgr.getAgentManifests();
    expect(manifests.map((m) => m.id)).toEqual(["agent-echo"]);
    expect(manifests.every((m) => m.kind === "agent")).toBe(true);
    // Neither the component nor the integration sibling leaks into the agent
    // registry's inventory.
    expect(mgr.getComponentManifests().map((m) => m.id)).toEqual(["component-echo"]);
  });

  it("registers no component broker handlers, so host.process.start / host.docker.* / host.ports.* are MethodNotFound (AP-NFR-001)", async () => {
    sandbox = await makeSandbox({ bundled: ["agent-echo"] });
    mgr = await loadManager();
    await mgr.initialize();

    for (const method of ["host.process.start", "host.docker.composeUp", "host.ports.get"]) {
      const probe = await mgr.invoke<{ reached: boolean; code?: number }>(
        "agent-echo",
        "probeBroker",
        { method },
      );
      expect(probe.reached).toBe(false);
      expect(probe.code).toBe(-32601);
    }
  });

  it("exposes the live connection for a running agent plugin via getConnection", async () => {
    sandbox = await makeSandbox({ bundled: ["agent-echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    const connection = mgr.getConnection("agent-echo");
    expect(connection).not.toBeNull();
    expect(mgr.getConnection("agent-echo")).toBe(connection);
    await mgr.disable("agent-echo");
    expect(mgr.getConnection("agent-echo")).toBeNull();
  });
});

describe("per-bench BrokerContext registry (#686)", () => {
  function makeCtx(pluginId: string, benchId: number, projectId = "demo"): BrokerContext {
    return {
      pluginId,
      projectId,
      benchId,
      ports: {},
      reportStatus: () => {},
      reportLog: () => {},
      hasPermission: () => true,
      recordAudit: () => {},
    };
  }

  beforeEach(() => {
    pluginManager.__test.reset();
  });

  it("resolves null when no bench is bound to the plugin", () => {
    expect(pluginManager.__test.resolveBrokerContext("p", 1, "demo")).toBeNull();
  });

  it("resolves the registered context for a single bound bench", () => {
    const ctx = makeCtx("p", 1);
    pluginManager.registerBrokerContext("p", ctx);
    expect(pluginManager.__test.resolveBrokerContext("p", 1, "demo")).toBe(ctx);
  });

  it("routes each call to its own bench when a plugin backs several (#687)", () => {
    const a = makeCtx("p", 1);
    const b = makeCtx("p", 2);
    pluginManager.registerBrokerContext("p", a);
    pluginManager.registerBrokerContext("p", b);
    // A call naming bench 1 resolves bench 1's context, even though bench 2
    // registered later: exact-key routing, no most-recent-wins fallback.
    expect(pluginManager.__test.resolveBrokerContext("p", 1, "demo")).toBe(a);
    expect(pluginManager.__test.resolveBrokerContext("p", 2, "demo")).toBe(b);
  });

  it("resolves null for a benchId with no bound context (no fallback to a sibling)", () => {
    const a = makeCtx("p", 1);
    const b = makeCtx("p", 2);
    pluginManager.registerBrokerContext("p", a);
    pluginManager.registerBrokerContext("p", b);
    pluginManager.unregisterBrokerContext("p", "demo", 2);
    // Bench 2 is gone; a call naming bench 2 resolves null rather than falling
    // back to bench 1.
    expect(pluginManager.__test.resolveBrokerContext("p", 2, "demo")).toBeNull();
    expect(pluginManager.__test.resolveBrokerContext("p", 1, "demo")).toBe(a);
  });

  it("resolves null once the bench for the plugin is unregistered", () => {
    pluginManager.registerBrokerContext("p", makeCtx("p", 1));
    pluginManager.unregisterBrokerContext("p", "demo", 1);
    expect(pluginManager.__test.resolveBrokerContext("p", 1, "demo")).toBeNull();
  });

  it("keeps each plugin's contexts isolated", () => {
    const a = makeCtx("a", 1);
    const b = makeCtx("b", 1);
    pluginManager.registerBrokerContext("a", a);
    pluginManager.registerBrokerContext("b", b);
    expect(pluginManager.__test.resolveBrokerContext("a", 1, "demo")).toBe(a);
    expect(pluginManager.__test.resolveBrokerContext("b", 1, "demo")).toBe(b);
  });

  // #1499: bench ids restart at 1 in each project, so two projects' bench 1 on
  // one plugin are two contexts.
  it("keeps two projects' contexts for the same bench id apart (#1499)", () => {
    const a = makeCtx("p", 1, "demo-a");
    const b = makeCtx("p", 1, "demo-b");
    pluginManager.registerBrokerContext("p", a);
    pluginManager.registerBrokerContext("p", b);
    expect(pluginManager.__test.resolveBrokerContext("p", 1, "demo-a")).toBe(a);
    expect(pluginManager.__test.resolveBrokerContext("p", 1, "demo-b")).toBe(b);
    pluginManager.unregisterBrokerContext("p", "demo-a", 1);
    expect(pluginManager.__test.resolveBrokerContext("p", 1, "demo-a")).toBeNull();
    expect(pluginManager.__test.resolveBrokerContext("p", 1, "demo-b")).toBe(b);
  });

  it("routes a call with no projectId (an older SDK) while its bench id is unambiguous (#1499)", () => {
    const a = makeCtx("p", 1, "demo-a");
    pluginManager.registerBrokerContext("p", a);
    pluginManager.registerBrokerContext("p", makeCtx("p", 2, "demo-b"));
    pluginManager.registerBrokerContext("q", makeCtx("q", 1, "demo-b"));
    expect(pluginManager.__test.resolveBrokerContext("p", 1)).toBe(a);
  });

  it("resolves null for a call with no projectId when several projects share its bench id (#1499)", () => {
    pluginManager.registerBrokerContext("p", makeCtx("p", 1, "demo-a"));
    pluginManager.registerBrokerContext("p", makeCtx("p", 1, "demo-b"));
    expect(pluginManager.__test.resolveBrokerContext("p", 1)).toBeNull();
  });
});

describe("component-plugin crash hooks (#657)", () => {
  afterEach(() => {
    // Hook registration is module-level state that __test.reset does not clear,
    // so restore a clean slate between tests.
    pluginManager.registerComponentPluginHooks(null);
  });

  it("fires onComponentPluginPreRestart with the plugin id when a component plugin crashes (AC2)", async () => {
    const preRestart = vi.fn();
    sandbox = await makeSandbox({ bundled: ["component-echo"] });
    mgr = await loadManager();
    pluginManager.registerComponentPluginHooks({ onComponentPluginPreRestart: preRestart });
    await mgr.initialize();
    await waitFor(() => {
      const r = getManager()
        .listInstalled()
        .find((p) => p.id === "component-echo");
      return !!r && r.status === "enabled" && r.pid !== null;
    });

    const rec = findRecord(mgr.listInstalled(), "component-echo");
    const pid = need(rec.pid, "pid");
    process.kill(pid, "SIGKILL");

    await waitFor(() => preRestart.mock.calls.length > 0, 8_000);
    expect(preRestart).toHaveBeenCalledWith("component-echo");
  }, 30_000);

  it("fires onComponentPluginRestarted after the component plugin respawns (AC4)", async () => {
    const restarted = vi.fn();
    sandbox = await makeSandbox({ bundled: ["component-echo"] });
    mgr = await loadManager();
    pluginManager.registerComponentPluginHooks({ onComponentPluginRestarted: restarted });
    await mgr.initialize();
    await waitFor(() => {
      const r = getManager()
        .listInstalled()
        .find((p) => p.id === "component-echo");
      return !!r && r.status === "enabled" && r.pid !== null;
    });

    const rec = findRecord(mgr.listInstalled(), "component-echo");
    process.kill(need(rec.pid, "pid"), "SIGKILL");

    await waitFor(() => restarted.mock.calls.length > 0, 10_000);
    expect(restarted).toHaveBeenCalledWith("component-echo");
    // The plugin is back up: auto-recovery within the restart budget.
    const recovered = findRecord(getManager().listInstalled(), "component-echo");
    expect(recovered.status).toBe("enabled");
    expect(recovered.pid).not.toBeNull();
  }, 30_000);

  it("awaits a slow onComponentPluginPreRestart before firing onComponentPluginRestarted (#885)", async () => {
    // Regression guard for the auto-recovery race: the pre-restart teardown's
    // `docker compose down -v` (~10-15s) must fully settle before the post-restart
    // re-provision runs, or the late `down` destroys the freshly recovered
    // container and the component settles `stopped`. The supervisor fires
    // pre-restart at exit (t=0) and schedules the respawn after the backoff delay,
    // so a pre-restart hook slower than that delay would, without sequencing, see
    // re-provision start first. We assert re-provision only runs once pre-restart
    // has resolved.
    const order: string[] = [];
    let preRestartResolvedWhenRestartedFired = false;
    const preRestart = vi.fn(async () => {
      order.push("pre-restart:start");
      await new Promise((r) => setTimeout(r, 1500));
      order.push("pre-restart:end");
    });
    const restarted = vi.fn(async () => {
      preRestartResolvedWhenRestartedFired = order.includes("pre-restart:end");
      order.push("restarted");
    });
    sandbox = await makeSandbox({ bundled: ["component-echo"] });
    mgr = await loadManager();
    pluginManager.registerComponentPluginHooks({
      onComponentPluginPreRestart: preRestart,
      onComponentPluginRestarted: restarted,
    });
    await mgr.initialize();
    await waitFor(() => {
      const r = getManager()
        .listInstalled()
        .find((p) => p.id === "component-echo");
      return !!r && r.status === "enabled" && r.pid !== null;
    });

    const rec = findRecord(mgr.listInstalled(), "component-echo");
    process.kill(need(rec.pid, "pid"), "SIGKILL");

    await waitFor(() => restarted.mock.calls.length > 0, 10_000);
    // Re-provision must not begin until the pre-restart teardown has fully
    // settled: the slow cleanup completes before any new container comes up.
    expect(preRestartResolvedWhenRestartedFired).toBe(true);
    expect(order).toEqual(["pre-restart:start", "pre-restart:end", "restarted"]);
  }, 30_000);

  it("re-provisions once after all teardowns settle across overlapping crashes within budget (#890)", async () => {
    // Overlapping-crash race (follow-up to #885): within the restart budget two
    // SIGKILL crashes leave two pre-restart teardowns (each a `docker compose
    // down -v` on the same deterministic compose project) in flight at once.
    // Re-provision must be sequenced against ALL of them, not just the latest, or
    // an earlier crash's `down -v` can still be running when the later one has
    // settled and destroy the freshly recovered container. We drive the two
    // crashes deterministically with manually-settled (deferred) pre-restart
    // promises and pid / call-count polling (no fixed-duration sleeps), and settle
    // the teardowns OUT OF ORDER (the later crash's teardown first, while the
    // earlier one is still in flight): this is the reverse ordering that a design
    // awaiting only the latest teardown would get wrong. We assert re-provision
    // never fires while any teardown is unsettled and fires exactly once after
    // every teardown has settled. The single-crash #885 test never reaches this
    // multiple-in-flight-teardown path.
    type Deferred = { promise: Promise<void>; settle: () => void; settled: boolean };
    const makeDeferred = (): Deferred => {
      let resolveFn: () => void = () => {};
      const promise = new Promise<void>((resolve) => {
        resolveFn = resolve;
      });
      const d: Deferred = { promise, settled: false, settle: () => {} };
      d.settle = () => {
        d.settled = true;
        resolveFn();
      };
      return d;
    };
    // Drain queued microtasks and macrotasks so a mis-sequenced (buggy)
    // re-provision would have surfaced before we assert it did not: this is an
    // event-loop flush, not a wall-clock sleep, so it stays deterministic.
    const drainEventLoop = async () => {
      for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
    };

    const teardowns: Deferred[] = [];
    const preRestart = vi.fn(async () => {
      const d = makeDeferred();
      teardowns.push(d);
      await d.promise;
    });
    // Record how many teardowns were still unsettled each time re-provision fired.
    // It must always be zero: an `up` may never overlap an in-flight `down -v`.
    const unsettledWhenRestarted: number[] = [];
    const restarted = vi.fn(async () => {
      unsettledWhenRestarted.push(teardowns.filter((d) => !d.settled).length);
    });

    sandbox = await makeSandbox({ bundled: ["component-echo"] });
    mgr = await loadManager();
    pluginManager.registerComponentPluginHooks({
      onComponentPluginPreRestart: preRestart,
      onComponentPluginRestarted: restarted,
    });
    await mgr.initialize();
    await waitFor(() => {
      const r = getManager()
        .listInstalled()
        .find((p) => p.id === "component-echo");
      return !!r && r.status === "enabled" && r.pid !== null;
    });

    // Crash 1: the supervisor fires pre-restart (teardown 0, held in flight) and
    // respawns after the backoff. The respawn is independent of the teardown, so
    // a new pid appears while teardown 0 is still unsettled.
    const firstPid = need(findRecord(mgr.listInstalled(), "component-echo").pid, "pid");
    process.kill(firstPid, "SIGKILL");
    await waitFor(() => teardowns.length === 1, 10_000);
    await waitFor(() => {
      const r = getManager()
        .listInstalled()
        .find((p) => p.id === "component-echo");
      return !!r && r.status === "enabled" && r.pid !== null && r.pid !== firstPid;
    }, 10_000);

    // Crash 2 (still within RESTART_BUDGET = 3): kill the respawned child, so
    // teardown 1 is now in flight alongside the still-unsettled teardown 0.
    const secondPid = need(findRecord(getManager().listInstalled(), "component-echo").pid, "pid");
    process.kill(secondPid, "SIGKILL");
    await waitFor(() => teardowns.length === 2, 10_000);

    // Both teardowns unsettled: re-provision must not have fired.
    expect(restarted).not.toHaveBeenCalled();

    // Settle the LATER crash's teardown first, while the earlier one is still in
    // flight (the out-of-order case). A design that awaited only the latest
    // teardown would re-provision now, overlapping teardown 0's still in-flight
    // `down -v`. Re-provision must still not fire: the last crash cycle awaits
    // every in-flight teardown, not just its own.
    teardowns[1].settle();
    await drainEventLoop();
    expect(restarted).not.toHaveBeenCalled();

    // Settle the remaining (earlier) teardown: now that every teardown has
    // settled, the final crash cycle re-provisions, exactly once, and only after
    // all `down -v`s are done.
    teardowns[0].settle();
    await waitFor(() => restarted.mock.calls.length > 0, 10_000);
    await drainEventLoop();
    expect(restarted).toHaveBeenCalledTimes(1);
    expect(restarted).toHaveBeenCalledWith("component-echo");
    expect(unsettledWhenRestarted).toEqual([0]);
  }, 30_000);

  it("restart of a plugin that ignores SIGTERM fires no crash hooks and leaves one process (#1387)", async () => {
    // A plugin that outlives SIGTERM (one that traps it, or, before #1501 added
    // --init, any plugin on the Docker tier, where node was PID 1) is only
    // ended by the SIGKILL after the shutdown grace. Its exit must count as the
    // intentional stop restart() asked for, not as a crash of the process
    // restart() spawns next: a crash runs the pre-restart teardown
    // (`compose down -v`) and spawns a third process.
    const preRestart = vi.fn();
    const restarted = vi.fn();
    sandbox = await makeSandbox({ bundled: ["component-sigterm-immune"] });
    mgr = await loadManager();
    pluginManager.registerComponentPluginHooks({
      onComponentPluginPreRestart: preRestart,
      onComponentPluginRestarted: restarted,
    });
    await mgr.initialize();
    await waitFor(() => {
      const r = getManager()
        .listInstalled()
        .find((p) => p.id === "component-sigterm-immune");
      return !!r && r.status === "enabled" && r.pid !== null;
    });
    // A round-trip proves the fixture has installed its SIGTERM handler. A
    // restart sent before that would end it with SIGTERM and miss the race.
    expect(await mgr.invoke("component-sigterm-immune", "ping", {})).toBe("pong");
    const oldPid = need(findRecord(mgr.listInstalled(), "component-sigterm-immune").pid, "pid");

    await mgr.restart("component-sigterm-immune");
    const newPid = need(findRecord(mgr.listInstalled(), "component-sigterm-immune").pid, "pid");
    expect(newPid).not.toBe(oldPid);

    await waitForProcessGone(oldPid);
    // Wait past the first restart backoff (500 ms), so a respawn scheduled by a
    // misread exit would have landed before the assertions below.
    await new Promise((r) => setTimeout(r, 1_000));

    expect(preRestart).not.toHaveBeenCalled();
    expect(restarted).not.toHaveBeenCalled();
    const rec = findRecord(getManager().listInstalled(), "component-sigterm-immune");
    expect(rec.status).toBe("enabled");
    expect(rec.restartHistory).toEqual([]);
    expect(rec.pid).toBe(newPid);
    expect(() => process.kill(newPid, 0)).not.toThrow();
  }, 30_000);

  it("ignores the exit of a child that a restart has already replaced (#1387)", async () => {
    // A SIGKILL that fails leaves the old child running, and the stop gives up
    // on it rather than hang. Its exit then arrives after restart() has handed
    // the entry to a new child, and must not be read as that child's crash.
    const preRestart = vi.fn();
    const restarted = vi.fn();
    sandbox = await makeSandbox({ bundled: ["component-sigterm-immune"] });
    mgr = await loadManager();
    pluginManager.registerComponentPluginHooks({
      onComponentPluginPreRestart: preRestart,
      onComponentPluginRestarted: restarted,
    });
    await mgr.initialize();
    await waitFor(() => {
      const r = getManager()
        .listInstalled()
        .find((p) => p.id === "component-sigterm-immune");
      return !!r && r.status === "enabled" && r.pid !== null;
    });
    expect(await mgr.invoke("component-sigterm-immune", "ping", {})).toBe("pong");
    const oldPid = need(findRecord(mgr.listInstalled(), "component-sigterm-immune").pid, "pid");

    treeKillControl.failNextSigkill = true;
    await mgr.restart("component-sigterm-immune");
    const newPid = need(findRecord(mgr.listInstalled(), "component-sigterm-immune").pid, "pid");
    expect(newPid).not.toBe(oldPid);
    expect(() => process.kill(oldPid, 0)).not.toThrow();

    process.kill(oldPid, "SIGKILL");
    await waitForProcessGone(oldPid);
    // Wait past the first restart backoff (500 ms), as above.
    await new Promise((r) => setTimeout(r, 1_000));

    expect(preRestart).not.toHaveBeenCalled();
    expect(restarted).not.toHaveBeenCalled();
    const rec = findRecord(getManager().listInstalled(), "component-sigterm-immune");
    expect(rec.status).toBe("enabled");
    expect(rec.restartHistory).toEqual([]);
    expect(rec.pid).toBe(newPid);
    expect(await mgr.invoke("component-sigterm-immune", "ping", {})).toBe("pong");
  }, 30_000);

  it("does not fire the hooks for a crashing integration plugin", async () => {
    const preRestart = vi.fn();
    const budgetExhausted = vi.fn();
    sandbox = await makeSandbox({ bundled: ["crashy"] });
    mgr = await loadManager();
    pluginManager.registerComponentPluginHooks({
      onComponentPluginPreRestart: preRestart,
      onComponentPluginBudgetExhausted: budgetExhausted,
    });
    await mgr.initialize();
    // crashy is an integration plugin: it exhausts its budget and errors, but
    // the component-only hooks must never fire for it.
    await waitFor(() => {
      const r = getManager()
        .listInstalled()
        .find((p) => p.id === "crashy");
      return !!r && r.status === "errored";
    }, 15_000);
    expect(preRestart).not.toHaveBeenCalled();
    expect(budgetExhausted).not.toHaveBeenCalled();
  }, 30_000);

  it("fires onComponentPluginBudgetExhausted when a component plugin exhausts its restart budget (#886)", async () => {
    const budgetExhausted = vi.fn();
    sandbox = await makeSandbox({ bundled: ["component-crashy"] });
    mgr = await loadManager();
    pluginManager.registerComponentPluginHooks({
      onComponentPluginBudgetExhausted: budgetExhausted,
    });
    await mgr.initialize();
    await waitFor(() => {
      const r = getManager()
        .listInstalled()
        .find((p) => p.id === "component-crashy");
      return !!r && r.status === "errored";
    }, 15_000);
    const rec = findRecord(mgr.listInstalled(), "component-crashy");
    expect(rec.lastError?.code).toBe("restart-budget-exhausted");
    await waitFor(() => budgetExhausted.mock.calls.length > 0, 5_000);
    expect(budgetExhausted).toHaveBeenCalledWith("component-crashy");
  }, 30_000);

  it("still errors with restart-budget-exhausted after fired pre-restart hooks (AC4)", async () => {
    const preRestart = vi.fn();
    sandbox = await makeSandbox({ bundled: ["component-crashy"] });
    mgr = await loadManager();
    pluginManager.registerComponentPluginHooks({ onComponentPluginPreRestart: preRestart });
    await mgr.initialize();
    await waitFor(() => {
      const r = getManager()
        .listInstalled()
        .find((p) => p.id === "component-crashy");
      return !!r && r.status === "errored";
    }, 15_000);
    const rec = findRecord(mgr.listInstalled(), "component-crashy");
    expect(rec.lastError?.code).toBe("restart-budget-exhausted");
    // The cleanup hook fired on the way down (once per unexpected exit).
    expect(preRestart).toHaveBeenCalledWith("component-crashy");
  }, 30_000);
});

describe("lifecycle", () => {
  it("spawns an isolated child Node process per enabled plugin (IP-TC-001, IP-TC-004)", async () => {
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    const echo = findRecord(mgr.listInstalled(), "echo");
    expect(echo.status).toBe("enabled");
    expect(typeof echo.pid).toBe("number");
    const pid = need(echo.pid, "pid");
    expect(() => process.kill(pid, 0)).not.toThrow();
  });

  it("round-trips a JSON-RPC request via invoke (IP-TC-005)", async () => {
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    const result = await mgr.invoke<{ payload: number }>("echo", "echo", { payload: 42 });
    expect(result).toEqual({ payload: 42 });
  });

  it("supports IP-TC-033 by routing listIssueTypes through invoke", async () => {
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    const result = await mgr.invoke<{ id: string; name: string }[]>("echo", "listIssueTypes", {});
    expect(result).toEqual([
      { id: "bug", name: "Bug" },
      { id: "task", name: "Task" },
    ]);
  });

  // IP-WU-066 / IP-FR-061 (IP-TC-172): enable() must throw when the plugin dies during
  // startup so the route handler can return 409 and the Enable-plugin prompt
  // modal can render the inline error. spawnPlugin captures sync failures
  // into entry.record without throwing, and a plugin that exits immediately
  // dies AFTER spawnPlugin returns. The setImmediate yield inside enable()
  // gives the exit handler a chance to fire so we can detect the death and
  // throw before the route returns.
  it("throws when a plugin exits during startup, leaving status=errored (IP-WU-066)", async () => {
    sandbox = await makeSandbox({ bundled: ["echo", "crashy"] });
    mgr = await loadManager();
    await mgr.initialize();

    // crashy auto-restarts up to the budget on initialize; wait for the
    // budget exhaustion so we start from a deterministic errored baseline,
    // then disable to drop the in-memory process state cleanly.
    await waitFor(() => {
      const rec = getManager()
        .listInstalled()
        .find((p) => p.id === "crashy");
      return !!rec && rec.status === "errored";
    }, 15_000);
    await mgr.disable("crashy");

    await expect(mgr.enable("crashy")).rejects.toThrow(/exit/i);

    // IP-TC-154 (#261): enable() rolls the record back to "disabled" (not
    // "errored") when the spawned process dies during startup, so the user
    // can retry without a restart cycle and the UI reflects a clean state.
    const rec = findRecord(mgr.listInstalled(), "crashy");
    expect(rec.status).toBe("disabled");
    // The persisted state was rolled back so the next boot doesn't keep
    // respawning the broken plugin.
    expect(enableStateMocks.setPluginEnabled).toHaveBeenCalledWith("crashy", false);
  }, 30_000);

  it("disables and re-enables a plugin (IP-TC-013)", async () => {
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    const before = findRecord(mgr.listInstalled(), "echo");
    const firstPid = need(before.pid, "first pid");
    await mgr.disable("echo");
    const disabled = findRecord(mgr.listInstalled(), "echo");
    expect(disabled.status).toBe("disabled");
    expect(disabled.pid).toBeNull();
    // FR-004 / NFR-001 (Spike 553, #576): disable EVICTS the persistent disk
    // cache (distinct from the in-memory cache kept warm for the IP-FR-014
    // fallback).
    expect(cutListMocks.evictPlugin).toHaveBeenCalledWith("echo");
    await waitFor(() => {
      try {
        process.kill(firstPid, 0);
        return false;
      } catch {
        return true;
      }
    });
    await mgr.enable("echo");
    const reenabled = findRecord(mgr.listInstalled(), "echo");
    expect(reenabled.status).toBe("enabled");
    expect(reenabled.pid).not.toBeNull();
    expect(reenabled.pid).not.toBe(firstPid);
  });

  it("dispatches host.credentials.* with slot-scope enforcement (IP-TC-070)", async () => {
    sandbox = await makeSandbox({ bundled: ["host-credentials-caller"] });
    mgr = await loadManager();
    await mgr.initialize();

    // Undeclared slot → structured permission-denied error reaches the plugin.
    const denied = await mgr.invoke<{
      ok: false;
      error: {
        message: string;
        code: number;
        data: { code: string; reason: string; slot: string };
      };
    }>("host-credentials-caller", "getCredential", { slot: "undeclared-slot" });
    expect(denied.ok).toBe(false);
    expect(denied.error.data).toEqual({
      code: "permission-denied",
      category: "credentials",
      slot: "undeclared-slot",
      reason: "slot-not-declared",
    });

    // Read-only-declared slot: set is denied with scope-read-only.
    const writeDenied = await mgr.invoke<{
      ok: false;
      error: { data: { reason: string } };
    }>("host-credentials-caller", "setCredential", { slot: "declared-ro", value: "x" });
    expect(writeDenied.ok).toBe(false);
    expect(writeDenied.error.data.reason).toBe("scope-read-only");

    // Denials are logged with the stable pluginId.methodName identifier.
    const logs = await mgr.readLogs("host-credentials-caller", "current", 200);
    expect(
      logs.some(
        (line) =>
          line.source === "host" &&
          line.text.includes("host-credentials-caller.host.credentials.get") &&
          line.text.includes("slot-not-declared"),
      ),
    ).toBe(true);
    expect(
      logs.some(
        (line) =>
          line.source === "host" &&
          line.text.includes("host-credentials-caller.host.credentials.set") &&
          line.text.includes("scope-read-only"),
      ),
    ).toBe(true);
  });

  it("rejects off-allowlist host.fetch before any network I/O (IP-TC-150)", async () => {
    sandbox = await makeSandbox({ bundled: ["host-fetch-caller"] });
    mgr = await loadManager();
    await mgr.initialize();

    const denied = await mgr.invoke<{
      ok: false;
      error: {
        message: string;
        code: number;
        data: {
          code: string;
          category: string;
          host: string;
          url: string;
          reason: string;
        };
      };
    }>("host-fetch-caller", "fetch", { url: "https://malicious.example.com/anything" });

    expect(denied.ok).toBe(false);
    expect(denied.error.data).toMatchObject({
      code: "network-denied",
      category: "network",
      host: "malicious.example.com",
      url: "https://malicious.example.com/anything",
    });

    const logs = await mgr.readLogs("host-fetch-caller", "current", 200);
    expect(
      logs.some(
        (line) =>
          line.source === "host" &&
          line.text.includes("host-fetch-caller.host.fetch denied") &&
          line.text.includes('host="malicious.example.com"'),
      ),
    ).toBe(true);
  });

  it("runs the @roubo/plugin-sdk reference fixture end-to-end (IP-TC-035)", async () => {
    const { createServer } = await import("node:http");
    const issuePayload = {
      items: [
        {
          integrationId: "sdk-reference",
          externalId: "ISSUE-1",
          externalUrl: "http://example/ISSUE-1",
          title: "First",
          body: null,
          currentState: "open",
          allowedTransitions: [],
          assignees: [],
          labels: [],
          issueType: null,
          blocks: [],
          blockedBy: [],
          updatedAt: "2026-05-22T00:00:00.000Z",
          raw: null,
        },
      ],
      nextCursor: "page-2",
    };
    const server = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(issuePayload));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port =
      typeof address === "object" && address && "port" in address
        ? (address as { port: number }).port
        : null;
    if (port === null) throw new Error("expected test HTTP server to have a port");
    process.env.SDK_REFERENCE_FETCH_URL = `http://127.0.0.1:${port}/issues`;

    try {
      sandbox = await makeSandbox({ bundled: ["sdk-reference"] });
      mgr = await loadManager();
      await mgr.initialize();

      const installed = findRecord(mgr.listInstalled(), "sdk-reference");
      expect(installed.status).toBe("enabled");

      // validateConfig: exercises a basic contract method + host.logger.warn
      const validation = await mgr.invoke<{ ok: boolean }>("sdk-reference", "validateConfig", {
        config: {},
      });
      expect(validation).toEqual({ ok: true });

      // listIssues: exercises host.fetch round-trip and the pagination shape
      const page = await mgr.invoke<{
        items: Array<{ externalId: string }>;
        nextCursor: string | null;
      }>("sdk-reference", "listIssues", { cursor: null, pageSize: 25 });
      expect(page.nextCursor).toBe("page-2");
      expect(page.items.map((i) => i.externalId)).toEqual(["ISSUE-1"]);

      // getCurrentUser: exercises host.credentials.get + host.logger.info.
      // The keyring may be empty in CI; either way the SDK returns cleanly.
      const user = await mgr.invoke<{ externalId: string }>("sdk-reference", "getCurrentUser", {});
      expect(typeof user.externalId).toBe("string");

      // host.logger.* are fire-and-forget JSON-RPC notifications; readLogs() now
      // drains pending writes internally so the info line is visible without an
      // explicit flushLogs here.
      const logs = await mgr.readLogs("sdk-reference", "current", 500);
      expect(
        logs.some(
          (line) =>
            line.source === "host" &&
            line.level === "warn" &&
            line.text.includes("validateConfig is a no-op"),
        ),
      ).toBe(true);
      expect(
        logs.some(
          (line) =>
            line.source === "host" &&
            line.level === "info" &&
            line.text.includes("getCurrentUser called"),
        ),
      ).toBe(true);
    } finally {
      delete process.env.SDK_REFERENCE_FETCH_URL;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("shutdown tears children down within 5s and clears the registry (IP-TC-077)", async () => {
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    const pid = need(findRecord(mgr.listInstalled(), "echo").pid, "pid");
    const t0 = Date.now();
    await mgr.shutdown();
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeLessThan(5_500);
    expect(mgr.listInstalled()).toHaveLength(0);
    await waitFor(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    }, 5_000);
    mgr = null;
  });
});

describe("invoke timeouts and errors (IP-TC-014, IP-TC-073, IP-TC-074)", () => {
  it("cancels a hanging call without orphaning the child (IP-TC-014)", async () => {
    sandbox = await makeSandbox({ bundled: ["slow"] });
    mgr = await loadManager();
    await mgr.initialize();
    const pidBefore = need(findRecord(mgr.listInstalled(), "slow").pid, "pid");
    await expect(mgr.invoke("slow", "hang", {}, { timeoutMs: 150 })).rejects.toMatchObject({
      code: "timeout",
    });
    expect(() => process.kill(pidBefore, 0)).not.toThrow();
    const pong = await mgr.invoke<string>("slow", "ping", {}, { timeoutMs: 2_000 });
    expect(pong).toBe("pong");
  });

  it("survives a malformed JSON-RPC reply (IP-TC-073)", async () => {
    sandbox = await makeSandbox({ bundled: ["echo", "garbage-bytes"] });
    mgr = await loadManager();
    await mgr.initialize();
    const result = await mgr.invoke<string>("echo", "ping", {});
    expect(result).toBe("pong");
    const garbage = findRecord(mgr.listInstalled(), "garbage-bytes");
    expect(garbage.pid).not.toBeNull();
  });

  it("handles an oversized JSON-RPC reply (IP-TC-074)", async () => {
    sandbox = await makeSandbox({ bundled: ["oversized"] });
    mgr = await loadManager();
    await mgr.initialize();
    try {
      const result = await mgr.invoke<{ payload: string }>(
        "oversized",
        "oversized",
        {},
        { timeoutMs: 15_000 },
      );
      expect(result.payload.length).toBeGreaterThan(10_000_000);
    } catch (err) {
      expect(err).toBeTruthy();
    }
    const pong = await mgr.invoke<string>("oversized", "ping", {}, { timeoutMs: 2_000 });
    expect(pong).toBe("pong");
  }, 30_000);

  it("rejects invoke for an unknown plugin", async () => {
    sandbox = await makeSandbox({});
    mgr = await loadManager();
    await mgr.initialize();
    await expect(mgr.invoke("nope", "ping", {})).rejects.toMatchObject({
      code: "unknown-plugin",
    });
  });

  it("rejects invoke for a disabled plugin", async () => {
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    await mgr.disable("echo");
    await expect(mgr.invoke("echo", "ping", {})).rejects.toMatchObject({
      code: "plugin-not-enabled",
      pluginStatus: "disabled",
    });
  });

  // #1874: a caller must tell a plugin that the user turned off from a plugin
  // that is enabled and has an error. The fix is different for each.
  it("rejects invoke for a plugin that has an error, and says that it has one", async () => {
    sandbox = await makeSandbox({ bundled: ["crashy"] });
    mgr = await loadManager();
    await mgr.initialize();
    await waitFor(() => {
      const rec = getManager()
        .listInstalled()
        .find((p) => p.id === "crashy");
      return !!rec && rec.status === "errored";
    }, 15_000);

    await expect(mgr.invoke("crashy", "ping", {})).rejects.toMatchObject({
      code: "plugin-not-enabled",
      pluginStatus: "errored",
    });
  }, 30_000);
});

describe("restart budget (IP-TC-015)", () => {
  it("auto-restarts up to 3 times then marks errored", async () => {
    sandbox = await makeSandbox({ bundled: ["crashy"] });
    mgr = await loadManager();
    await mgr.initialize();
    await waitFor(() => {
      const rec = getManager()
        .listInstalled()
        .find((p) => p.id === "crashy");
      return !!rec && rec.status === "errored";
    }, 15_000);
    const rec = findRecord(mgr.listInstalled(), "crashy");
    expect(rec.status).toBe("errored");
    expect(rec.lastError?.code).toBe("restart-budget-exhausted");
    expect(rec.restartHistory.length).toBeGreaterThanOrEqual(3);
  }, 30_000);

  // IP-TC-163 (#272): the e2e harness uses `__test.crashRunningPlugin` to drive
  // the supervisor through the same restart-budget arithmetic that IP-TC-015
  // exercises via a self-crashing fixture. This test pins the helper's
  // contract independently: a healthy `echo` plugin SIGKILLed three times in
  // quick succession should land in `errored` with `restart-budget-exhausted`
  // and a `restartHistory` of length 3.
  it("crashRunningPlugin (IP-TC-163) drives a healthy plugin to errored after 3 crashes", async () => {
    const originalE2E = process.env.ROUBO_E2E;
    process.env.ROUBO_E2E = "1";
    try {
      sandbox = await makeSandbox({ bundled: ["echo"] });
      mgr = await loadManager();
      await mgr.initialize();
      await waitFor(() => {
        const r = getManager()
          .listInstalled()
          .find((p) => p.id === "echo");
        return !!r && r.status === "enabled" && r.pid !== null;
      });
      for (let i = 0; i < 3; i++) {
        const expectedHistory = i + 1;
        mgr.__test.crashRunningPlugin("echo");
        // First wait for the SIGKILL to register through handleChildExit: the
        // restartHistory entry is pushed synchronously on the child's `exit`
        // event, so seeing history grow guards against the race where a fast
        // `pid !== null` check passes before the kill has taken effect.
        await waitFor(() => {
          const r = getManager()
            .listInstalled()
            .find((p) => p.id === "echo");
          return !!r && r.restartHistory.length >= expectedHistory;
        }, 8_000);
        // Then wait for the supervisor's next action: respawn on the first
        // two crashes, transition to errored on the third.
        await waitFor(() => {
          const r = getManager()
            .listInstalled()
            .find((p) => p.id === "echo");
          if (!r) return false;
          if (i < 2) return r.status === "enabled" && r.pid !== null;
          return r.status === "errored";
        }, 8_000);
      }
      const rec = findRecord(mgr.listInstalled(), "echo");
      expect(rec.status).toBe("errored");
      expect(rec.lastError?.code).toBe("restart-budget-exhausted");
      expect(rec.restartHistory.length).toBe(3);
    } finally {
      if (originalE2E === undefined) {
        delete process.env.ROUBO_E2E;
      } else {
        process.env.ROUBO_E2E = originalE2E;
      }
    }
  }, 30_000);

  it("crashRunningPlugin refuses to run without ROUBO_E2E=1", async () => {
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    delete process.env.ROUBO_E2E;
    const m = need(mgr, "manager");
    expect(() => m.__test.crashRunningPlugin("echo")).toThrow(/ROUBO_E2E=1/);
  });

  // spawnPlugin publishes the child (pid set, status "enabled") before it awaits
  // registerHostHandlers. A child that dies inside that window must still reach
  // handleChildExit, or the supervisor never sees the crash: the record stays
  // "enabled" with a dead pid and no restart is scheduled. This window is what
  // made IP-TC-163 flake on CI, where its crash could land before the exit
  // listener existed.
  it("supervises a child that dies while its host handlers are still wiring", async () => {
    let release!: () => void;
    hostHandlersControl.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    const init = mgr.initialize();
    await waitFor(() => {
      const r = getManager()
        .listInstalled()
        .find((p) => p.id === "echo");
      return !!r && r.pid !== null;
    }, 8_000);
    const pid = need(findRecord(mgr.listInstalled(), "echo").pid, "pid");
    process.kill(pid, "SIGKILL");
    await waitForProcessGone(pid);
    release();
    await init;

    await waitFor(() => {
      const r = getManager()
        .listInstalled()
        .find((p) => p.id === "echo");
      return !!r && r.status === "enabled" && r.pid !== null && r.pid !== pid;
    }, 8_000);
    const rec = findRecord(mgr.listInstalled(), "echo");
    expect(rec.restartHistory.map((e) => e.reason)).toEqual(["unexpected-exit"]);
  }, 30_000);

  it("rolls enable() back when the child dies while its host handlers are still wiring", async () => {
    enableStateMocks.loadEnableState.mockReturnValueOnce({
      schemaVersion: 1,
      installInitialized: true,
      plugins: { echo: "disabled" },
    });
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    let release!: () => void;
    hostHandlersControl.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const enabling = mgr.enable("echo");
    await waitFor(() => findRecord(getManager().listInstalled(), "echo").pid !== null, 8_000);
    const pid = need(findRecord(mgr.listInstalled(), "echo").pid, "pid");
    process.kill(pid, "SIGKILL");
    await waitForProcessGone(pid);
    release();

    await expect(enabling).rejects.toThrow(/failed to start/i);
    expect(enableStateMocks.setPluginEnabled).not.toHaveBeenCalled();
    const rec = findRecord(mgr.listInstalled(), "echo");
    expect(rec.status).toBe("disabled");
    expect(rec.pid).toBeNull();
    expect(rec.restartHistory).toHaveLength(0);
    expect(mgr.__test.getEntry("echo")?.restartTimer ?? null).toBeNull();
  }, 30_000);

  // A child that dies mid-wiring closes its connection, and the wiring then
  // throws on it. Node does not order the child's `exit` event against its
  // stdout reaching EOF, so the two tests below pin each order in turn. When the
  // close is processed first, the throw reaches spawnPlugin while the child
  // still looks live. That is still a crash: it must be charged to the budget
  // and respawned, not filed as an RPC init failure the host stopped on purpose.
  it("treats wiring that fails on a connection closed by a crash as a crash", async () => {
    hostHandlersControl.failOnClose = true;
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    const init = mgr.initialize();
    await waitFor(() => {
      const r = getManager()
        .listInstalled()
        .find((p) => p.id === "echo");
      return !!r && r.pid !== null;
    }, 8_000);
    const pid = need(findRecord(mgr.listInstalled(), "echo").pid, "pid");
    const stdout = need(mgr.__test.getEntry("echo")?.process?.stdout, "echo stdout");
    // Close the connection before the crash, so the close is processed while
    // the child is still alive and its `exit` cannot have landed yet.
    const stdoutClosed = new Promise<void>((resolve) => stdout.once("close", () => resolve()));
    stdout.destroy();
    await stdoutClosed;
    process.kill(pid, "SIGKILL");
    await init;
    // spawnPlugin resolves only once the crash is handled, never "enabled"
    // for the dead child.
    const settled = findRecord(mgr.listInstalled(), "echo");
    expect(settled.pid).toBeNull();
    expect(settled.restartHistory).toHaveLength(1);

    await waitFor(() => {
      const r = getManager()
        .listInstalled()
        .find((p) => p.id === "echo");
      return !!r && r.status === "enabled" && r.pid !== null && r.pid !== pid;
    }, 8_000);
    const rec = findRecord(mgr.listInstalled(), "echo");
    expect(rec.restartHistory.map((e) => e.reason)).toEqual(["unexpected-exit"]);
    expect(rec.lastError).toBeNull();
  }, 30_000);

  // The other order: the child's `exit` lands before its stdout EOF.
  // handleChildExit then disposes the connection, and a disposed connection
  // never reports its close, so the wiring has to fail on the dispose instead.
  it("treats wiring that fails on a connection disposed by a crash's exit as a crash", async () => {
    hostHandlersControl.failOnClose = true;
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    const init = mgr.initialize();
    await waitFor(() => {
      const r = getManager()
        .listInstalled()
        .find((p) => p.id === "echo");
      return !!r && r.pid !== null;
    }, 8_000);
    const pid = need(findRecord(mgr.listInstalled(), "echo").pid, "pid");
    const child = need(mgr.__test.getEntry("echo")?.process, "echo child");
    // Hold back the `close` of the streams the connection reads and writes, so
    // the connection cannot close before the exit is handled. Replay any held
    // close once spawnPlugin has settled.
    const releases = [child.stdout, child.stdin].map((stream) => {
      const s = need(stream, "echo stdio");
      const emit = s.emit.bind(s);
      let held = false;
      s.emit = ((event: string | symbol, ...args: unknown[]) => {
        if (event === "close") {
          held = true;
          return true;
        }
        return emit(event, ...args);
      }) as typeof s.emit;
      return () => {
        s.emit = emit;
        if (held) s.emit("close");
      };
    });
    process.kill(pid, "SIGKILL");
    await init;
    for (const release of releases) release();
    // spawnPlugin resolves only once the crash is handled, never "enabled"
    // for the dead child.
    const settled = findRecord(mgr.listInstalled(), "echo");
    expect(settled.pid).toBeNull();
    expect(settled.restartHistory).toHaveLength(1);

    await waitFor(() => {
      const r = getManager()
        .listInstalled()
        .find((p) => p.id === "echo");
      return !!r && r.status === "enabled" && r.pid !== null && r.pid !== pid;
    }, 8_000);
    const rec = findRecord(mgr.listInstalled(), "echo");
    expect(rec.restartHistory.map((e) => e.reason)).toEqual(["unexpected-exit"]);
    expect(rec.lastError).toBeNull();
  }, 30_000);

  // The rpc-init-failed path kills its own child. That kill is the host's
  // doing, so it must not be charged to the restart budget or respawned.
  it("does not count the host's own kill after an RPC init failure as a crash", async () => {
    const failure = Promise.reject(new Error("host handler wiring failed"));
    failure.catch(() => {});
    hostHandlersControl.gate = failure;
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();

    await waitFor(() => findRecord(getManager().listInstalled(), "echo").pid === null, 8_000);
    // Outlast the first restart backoff so a wrongly scheduled respawn shows.
    await new Promise((r) => setTimeout(r, pluginManager.BACKOFF_SCHEDULE_MS[0] + 250));
    const rec = findRecord(mgr.listInstalled(), "echo");
    expect(rec.status).toBe("errored");
    expect(rec.lastError?.code).toBe("rpc-init-failed");
    expect(rec.restartHistory).toHaveLength(0);
    expect(rec.pid).toBeNull();
  }, 30_000);

  it("crashRunningPlugin throws when the plugin is unknown or not running", async () => {
    const originalE2E = process.env.ROUBO_E2E;
    process.env.ROUBO_E2E = "1";
    try {
      sandbox = await makeSandbox({ bundled: ["echo"] });
      mgr = await loadManager();
      await mgr.initialize();
      const m = need(mgr, "manager");
      expect(() => m.__test.crashRunningPlugin("does-not-exist")).toThrow(/Unknown plugin/);
      await mgr.disable("echo");
      expect(() => m.__test.crashRunningPlugin("echo")).toThrow(/not running/);
    } finally {
      if (originalE2E === undefined) {
        delete process.env.ROUBO_E2E;
      } else {
        process.env.ROUBO_E2E = originalE2E;
      }
    }
  });

  it("manual restart clears the history and respawns a healthy plugin", async () => {
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    const entry = need(mgr.__test.getEntry("echo"), "echo entry");
    entry.record.restartHistory.push(
      { at: new Date().toISOString(), reason: "unexpected-exit", exitCode: 1 },
      { at: new Date().toISOString(), reason: "unexpected-exit", exitCode: 1 },
    );
    await mgr.restart("echo");
    const rec = findRecord(mgr.listInstalled(), "echo");
    expect(rec.status).toBe("enabled");
    expect(rec.restartHistory).toHaveLength(0);
    expect(rec.pid).not.toBeNull();
  });
});

describe("logs", () => {
  it("writes plugin stderr to current.log via readLogs", async () => {
    sandbox = await makeSandbox({ bundled: ["crashy"] });
    mgr = await loadManager();
    await mgr.initialize();
    await waitFor(() => {
      const rec = getManager()
        .listInstalled()
        .find((p) => p.id === "crashy");
      return !!rec && rec.status === "errored";
    }, 15_000);
    const logs = await mgr.readLogs("crashy", "current", 100);
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.some((l) => l.text.includes("exiting with code 1"))).toBe(true);
  }, 30_000);

  it("rejects plugin ids that contain path traversal characters", async () => {
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    await expect(mgr.readLogs("../etc", "current", 10)).rejects.toThrow(/Invalid pluginId/);
    await expect(mgr.readLogs("a/b", "current", 10)).rejects.toThrow(/Invalid pluginId/);
    await expect(mgr.readLogs("", "current", 10)).rejects.toThrow(/Invalid pluginId/);
  }, 15_000);

  it("rotates current.log to previous.log when threshold exceeded", async () => {
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    mgr.__test.setLogRotationBytes(256);
    await mgr.initialize();
    // Each log line is ~120 bytes once timestamped; 5 lines comfortably crosses 256.
    for (let i = 0; i < 5; i++) {
      await mgr.__test.appendLog("echo", "stdout", `line ${i} ${"x".repeat(70)}`);
    }
    const previousPath = path.join(sandbox.userDir, "echo", "logs", "previous.log");
    const exists = await stat(previousPath)
      .then(() => true)
      .catch(() => false);
    expect(exists).toBe(true);
  });

  it("round-trips multi-line text as a single log entry", async () => {
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    const multi = "spawn failed: [vitest] No 'cleanEnv' export\nIf you need to mock partially";
    await mgr.__test.appendLog("echo", "host", multi);
    await mgr.__test.flushLogs();
    const logs = await mgr.readLogs("echo", "current", 100);
    const match = logs.find((l) => l.text.startsWith("spawn failed:"));
    expect(match).toBeDefined();
    // The embedded newline survives the round-trip and the entry isn't fragmented.
    expect(match?.text).toBe(multi);
    expect(logs.filter((l) => l.text.startsWith("If you need to mock"))).toEqual([]);
  });

  it("returns ts: '' for malformed log lines (no synthesised 'now' timestamp)", async () => {
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    // Simulate a pre-fix legacy log entry that doesn't match the strict format. To exercise
    // parseLogLine directly we write straight to current.log here (bypassing writeLog/openLogStream
    // so the legacy-rotation guard doesn't kick in on the same call).
    const logFile = path.join(sandbox.userDir, "echo", "logs", "current.log");
    await mkdir(path.dirname(logFile), { recursive: true });
    await writeFile(logFile, "this line has no timestamp prefix at all\n");
    // openLogStream will detect the legacy entry and rotate it to previous.log; read from there.
    await mgr.__test.appendLog("echo", "host", "after rotation");
    await mgr.__test.flushLogs();
    const previous = await mgr.readLogs("echo", "previous", 100);
    const malformed = previous.find((l) => l.text.includes("no timestamp prefix"));
    expect(malformed).toBeDefined();
    expect(malformed?.ts).toBe("");
  });

  it("auto-rotates a legacy log on first open and starts current.log clean", async () => {
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    const logDir = path.join(sandbox.userDir, "echo", "logs");
    await mkdir(logDir, { recursive: true });
    const current = path.join(logDir, "current.log");
    // Mix of one well-formed entry and one legacy multi-line record (no newline escape).
    await writeFile(
      current,
      "2026-05-01T00:00:00.000Z host [error] line A\n2026-05-01T00:00:00.001Z host [error] line B\nleaked continuation with no prefix\n",
    );
    // First writeLog after process start triggers the one-time rotation.
    await mgr.__test.appendLog("echo", "host", "fresh entry after rotation");
    await mgr.__test.flushLogs();
    const fresh = await mgr.readLogs("echo", "current", 100);
    expect(fresh.map((l) => l.text)).toEqual(["fresh entry after rotation"]);
    const archived = await mgr.readLogs("echo", "previous", 100);
    expect(archived.some((l) => l.text === "line A")).toBe(true);
    expect(archived.some((l) => l.text.includes("leaked continuation"))).toBe(true);
  });

  it("refuses to write to the real user plugins dir under NODE_ENV=test without an override", async () => {
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    // Strip the isolation env var to simulate the leaky race: a writeLog scheduled before the
    // test's afterEach runs, resolving after cleanup has cleared ROUBO_USER_PLUGINS_DIR.
    const saved = process.env.ROUBO_USER_PLUGINS_DIR;
    delete process.env.ROUBO_USER_PLUGINS_DIR;
    try {
      await expect(mgr.__test.appendLog("echo", "host", "y")).rejects.toThrow(
        /refusing to write logs to the real user plugins dir/,
      );
    } finally {
      // Restore for the rest of the test lifecycle (sandbox.cleanup expects it set).
      if (saved !== undefined) process.env.ROUBO_USER_PLUGINS_DIR = saved;
    }
  });
});

describe("entry path validation", () => {
  it("rejects an absolute entry", async () => {
    sandbox = await makeSandbox({});
    const dir = path.join(sandbox.bundledDir, "bad-entry");
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "roubo-plugin.yaml"),
      `id: bad-entry
name: Bad
version: 0.0.0
description: x
kind: integration
roubo: ^1.0.0
entry: /etc/passwd
permissions:
  network:
    hosts: []
  credentials:
    slots: []
  filesystem:
    paths: []
  processes: false
`,
    );
    mgr = await loadManager();
    await mgr.initialize();
    const rec = findRecord(mgr.listInstalled(), "bad-entry");
    expect(rec.status).toBe("invalid");
    expect(rec.lastError?.code).toBe("invalid-entry");
  });

  it("rejects a parent-escaping entry", async () => {
    sandbox = await makeSandbox({});
    const dir = path.join(sandbox.bundledDir, "escape");
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "roubo-plugin.yaml"),
      `id: escape
name: Escape
version: 0.0.0
description: x
kind: integration
roubo: ^1.0.0
entry: ../outside.js
permissions:
  network:
    hosts: []
  credentials:
    slots: []
  filesystem:
    paths: []
  processes: false
`,
    );
    mgr = await loadManager();
    await mgr.initialize();
    const rec = findRecord(mgr.listInstalled(), "escape");
    expect(rec.status).toBe("invalid");
    expect(rec.lastError?.code).toBe("invalid-entry");
  });

  // #760: a component plugin whose manifest entry points at a file that does
  // not exist on disk (e.g. dist/index.js never built) must fail fast with an
  // actionable, plugin-scoped "missing-entry" error rather than crash-looping
  // on a raw Node MODULE_NOT_FOUND until the restart budget is exhausted.
  it("errors a plugin whose entry file is missing and never spawns it", async () => {
    sandbox = await makeSandbox({});
    const dir = path.join(sandbox.bundledDir, "unbuilt");
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "roubo-plugin.yaml"),
      `id: unbuilt
name: Unbuilt
version: 0.0.0
description: x
kind: component
roubo: ^1.0.0
entry: ./dist/index.js
permissions:
  network:
    hosts: []
  credentials:
    slots: []
  filesystem:
    paths: []
  processes: false
`,
    );
    mgr = await loadManager();
    await mgr.initialize();
    const rec = findRecord(mgr.listInstalled(), "unbuilt");
    expect(rec.status).toBe("errored");
    expect(rec.lastError?.code).toBe("missing-entry");
    expect(rec.lastError?.message).toContain("dist/index.js");
    // #945: a component plugin is installed from the marketplace, so its
    // recovery guidance points there, not at a local build.
    expect(rec.lastError?.message).toContain("reinstall it from the marketplace");
    expect(rec.lastError?.message).not.toContain("check its build output exists");
    // The doomed restart loop never started: no process, no restart history.
    expect(rec.pid).toBeNull();
    expect(rec.restartHistory).toEqual([]);
  });

  // #945: the missing-entry recovery hint is kind-aware. A non-component plugin
  // (e.g. integration) has no marketplace-reinstall recovery, so it keeps the
  // build-output guidance rather than the marketplace copy.
  it("keeps the build-output guidance for a non-component plugin whose entry file is missing", async () => {
    sandbox = await makeSandbox({});
    const dir = path.join(sandbox.bundledDir, "unbuilt-integration");
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "roubo-plugin.yaml"),
      `id: unbuilt-integration
name: Unbuilt Integration
version: 0.0.0
description: x
kind: integration
roubo: ^1.0.0
entry: ./dist/index.js
permissions:
  network:
    hosts: []
  credentials:
    slots: []
  filesystem:
    paths: []
  processes: false
`,
    );
    mgr = await loadManager();
    await mgr.initialize();
    const rec = findRecord(mgr.listInstalled(), "unbuilt-integration");
    expect(rec.status).toBe("errored");
    expect(rec.lastError?.code).toBe("missing-entry");
    expect(rec.lastError?.message).toContain("dist/index.js");
    expect(rec.lastError?.message).toContain("check its build output exists");
    expect(rec.lastError?.message).not.toContain("reinstall it from the marketplace");
    expect(rec.pid).toBeNull();
    expect(rec.restartHistory).toEqual([]);
  });

  // #763: existsSync/statSync follow symlinks, so an entry symlinked to a real
  // file OUTSIDE the plugin dir passes the host existence check yet is
  // unresolvable inside the read-only /roubo-plugin bind mount (only the plugin
  // dir is mounted). The container follows the symlink to an unmounted path and
  // exits 1 with a raw MODULE_NOT_FOUND, charging the restart budget. Resolve
  // the entry's real path and fail fast with the same missing-entry error when
  // the target escapes the plugin dir, so the doomed restart loop never starts.
  it("errors a plugin whose entry symlink resolves outside the plugin dir and never spawns it", async () => {
    sandbox = await makeSandbox({});
    const dir = path.join(sandbox.bundledDir, "symlink-escape");
    await mkdir(dir, { recursive: true });
    // A real entry file that lives OUTSIDE the plugin dir.
    const outside = path.join(sandbox.bundledDir, "outside-index.cjs");
    await writeFile(outside, "setInterval(() => {}, 60000);\n");
    // The manifest entry is a symlink inside the plugin dir pointing at it. The
    // host existsSync/statSync follow the symlink and see a real file; only
    // realpath resolution reveals it escapes the dir.
    await symlink(outside, path.join(dir, "index.cjs"));
    await writeFile(
      path.join(dir, "roubo-plugin.yaml"),
      `id: symlink-escape
name: Symlink Escape
version: 0.0.0
description: x
kind: component
roubo: ^1.0.0
entry: ./index.cjs
permissions:
  network:
    hosts: []
  credentials:
    slots: []
  filesystem:
    paths: []
  processes: false
`,
    );
    mgr = await loadManager();
    await mgr.initialize();
    const rec = findRecord(mgr.listInstalled(), "symlink-escape");
    expect(rec.status).toBe("errored");
    expect(rec.lastError?.code).toBe("missing-entry");
    // The doomed restart loop never started: no process, no restart history.
    expect(rec.pid).toBeNull();
    expect(rec.restartHistory).toEqual([]);
  });

  // #763: the containment guard must not over-reach. A symlinked entry whose
  // real target stays INSIDE the plugin dir is mounted too, so it resolves in
  // the container and must still spawn normally.
  it("still spawns a plugin whose entry symlink resolves inside the plugin dir", async () => {
    sandbox = await makeSandbox({});
    const dir = path.join(sandbox.bundledDir, "symlink-inside");
    await mkdir(dir, { recursive: true });
    // The real entry file lives inside the plugin dir; the manifest entry is a
    // symlink (also inside the dir) pointing at it, so realpath stays contained.
    await writeFile(path.join(dir, "real-index.cjs"), "setInterval(() => {}, 60000);\n");
    await symlink(path.join(dir, "real-index.cjs"), path.join(dir, "index.cjs"));
    await writeFile(
      path.join(dir, "roubo-plugin.yaml"),
      `id: symlink-inside
name: Symlink Inside
version: 0.0.0
description: x
kind: component
roubo: ^1.0.0
entry: ./index.cjs
permissions:
  network:
    hosts: []
  credentials:
    slots: []
  filesystem:
    paths: []
  processes: false
`,
    );
    mgr = await loadManager();
    await mgr.initialize();
    const rec = findRecord(mgr.listInstalled(), "symlink-inside");
    // The containment guard did not block the spawn: it was attempted and the
    // process is live (status flips to "enabled" on a successful spawn, before
    // any JSON-RPC handshake).
    expect(rec.status).not.toBe("errored");
    expect(rec.lastError?.code).not.toBe("missing-entry");
    expect(rec.status).toBe("enabled");
    expect(typeof rec.pid).toBe("number");
  });
});

describe("uninstall", () => {
  async function makeRealUserPluginDir(parent: string, id: string): Promise<string> {
    const dir = path.join(parent, id);
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "roubo-plugin.yaml"),
      `id: ${id}
name: ${id}
version: 0.0.0
description: x
kind: integration
roubo: ^1.0.0
entry: ./index.js
permissions:
  network:
    hosts: []
  credentials:
    slots: []
  filesystem:
    paths: []
  processes: false
`,
    );
    // The entry path doesn't need to be runnable: we won't initialize a
    // process, we'll register via registerInstalled which spawns it briefly,
    // OR we'll add the entry manually for cases where we don't want to spawn.
    await writeFile(
      path.join(dir, "index.js"),
      "// no-op for uninstall test\nsetInterval(()=>{}, 60000);\n",
    );
    return dir;
  }

  afterEach(() => {
    vi.mocked(projectRegistry.getProjects).mockReturnValue([]);
    vi.mocked(activePlugin.resolveActivePlugin).mockReturnValue(null);
  });

  it("removes the plugin directory and drops the entry from listInstalled", async () => {
    sandbox = await makeSandbox({});
    mgr = await loadManager();
    await mgr.initialize();

    const dir = await makeRealUserPluginDir(sandbox.userDir, "to-remove");
    await mgr.registerInstalled(dir);
    expect(findRecord(mgr.listInstalled(), "to-remove").source).toBe("user");

    await mgr.uninstall("to-remove");

    expect(mgr.listInstalled().find((p) => p.id === "to-remove")).toBeUndefined();
    const dirGone = await stat(dir)
      .then(() => false)
      .catch(() => true);
    expect(dirGone).toBe(true);
    // IP-WU-046: uninstall must also drop the plugin from plugins-state.json so
    // a future install of the same id starts from the default.
    expect(enableStateMocks.removePlugin).toHaveBeenCalledWith("to-remove");
    // #884 (CP-TC-096): uninstall drops the plugin's ConsentRecord so a
    // stale consent does not survive; a re-install must re-acknowledge.
    expect(consentStateMocks.removeConsent).toHaveBeenCalledWith("to-remove");
    // #966: and its marketplace provenance row, for the same reason. A
    // re-installed id is a fresh install-from choice, so a stale row must not
    // make it look like it still came from the previously chosen source.
    expect(provenanceStateMocks.removeProvenance).toHaveBeenCalledWith("to-remove");
    // FR-004 / NFR-001: uninstall evicts the persistent disk cache for the
    // plugin (additive to the in-memory clearSnapshot).
    expect(cutListMocks.evictPlugin).toHaveBeenCalledWith("to-remove");
  });

  it("refuses to uninstall a bundled plugin", async () => {
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();

    await expect(mgr.uninstall("echo")).rejects.toThrow(/bundled plugins cannot be uninstalled/i);
    // Still present on disk and in the registry.
    expect(findRecord(mgr.listInstalled(), "echo").source).toBe("bundled");
  });

  it("throws for an unknown plugin id", async () => {
    sandbox = await makeSandbox({});
    mgr = await loadManager();
    await mgr.initialize();

    await expect(mgr.uninstall("does-not-exist")).rejects.toThrow(/unknown plugin/i);
  });

  it("refuses when the plugin is the active integration for one or more projects", async () => {
    sandbox = await makeSandbox({});
    mgr = await loadManager();
    await mgr.initialize();

    const dir = await makeRealUserPluginDir(sandbox.userDir, "still-active");
    await mgr.registerInstalled(dir);

    vi.mocked(projectRegistry.getProjects).mockReturnValue([
      { id: "proj-a" },
      { id: "proj-b" },
      { id: "proj-c" },
    ] as never);
    vi.mocked(activePlugin.resolveActivePlugin).mockImplementation((projectId: string) =>
      projectId === "proj-a" || projectId === "proj-c"
        ? { pluginId: "still-active", integrationId: "still-active", pageSize: 50 }
        : null,
    );

    await expect(mgr.uninstall("still-active")).rejects.toThrow(/proj-a.*proj-c|proj-c.*proj-a/);

    // Plugin still installed and on disk.
    expect(findRecord(mgr.listInstalled(), "still-active").id).toBe("still-active");
    const exists = await stat(dir)
      .then(() => true)
      .catch(() => false);
    expect(exists).toBe(true);
  });

  it("succeeds even when the plugin process is already stopped", async () => {
    sandbox = await makeSandbox({});
    mgr = await loadManager();
    await mgr.initialize();

    const dir = await makeRealUserPluginDir(sandbox.userDir, "already-stopped");
    await mgr.registerInstalled(dir);
    await mgr.disable("already-stopped");
    expect(findRecord(mgr.listInstalled(), "already-stopped").pid).toBeNull();

    await mgr.uninstall("already-stopped");
    expect(mgr.listInstalled().find((p) => p.id === "already-stopped")).toBeUndefined();
  });
});

describe("uninstallForUpdate (#688)", () => {
  async function makeRealUserPluginDir(parent: string, id: string): Promise<string> {
    const dir = path.join(parent, id);
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "roubo-plugin.yaml"),
      `id: ${id}
name: ${id}
version: 0.0.0
description: x
kind: integration
roubo: ^1.0.0
entry: ./index.js
permissions:
  network:
    hosts: []
  credentials:
    slots: []
  filesystem:
    paths: []
  processes: false
`,
    );
    await writeFile(path.join(dir, "index.js"), "setInterval(()=>{}, 60000);\n");
    return dir;
  }

  afterEach(() => {
    vi.mocked(projectRegistry.getProjects).mockReturnValue([]);
    vi.mocked(activePlugin.resolveActivePlugin).mockReturnValue(null);
  });

  it("drops the registry entry and bookkeeping but leaves the directory on disk", async () => {
    sandbox = await makeSandbox({});
    mgr = await loadManager();
    await mgr.initialize();

    const dir = await makeRealUserPluginDir(sandbox.userDir, "to-update");
    await mgr.registerInstalled(dir);
    expect(findRecord(mgr.listInstalled(), "to-update").source).toBe("user");

    await mgr.uninstallForUpdate("to-update");

    // Registry entry and bookkeeping are cleared (the update re-registers a
    // fresh deployment), but the directory is NOT removed: the installer owns
    // the on-disk swap and backup.
    expect(mgr.listInstalled().find((p) => p.id === "to-update")).toBeUndefined();
    const dirStillThere = await stat(dir)
      .then(() => true)
      .catch(() => false);
    expect(dirStillThere).toBe(true);
    expect(enableStateMocks.removePlugin).toHaveBeenCalledWith("to-update");
    expect(cutListMocks.evictPlugin).toHaveBeenCalledWith("to-update");
    // #884 (CP-TC-096): an in-place update keeps the same id, so its
    // ConsentRecord is preserved. uninstallForUpdate must NOT remove consent.
    expect(consentStateMocks.removeConsent).not.toHaveBeenCalled();
    // #966: likewise the provenance row. The update re-stamps it itself,
    // so dropping it here would strand the copy on disk with no recorded source.
    expect(provenanceStateMocks.removeProvenance).not.toHaveBeenCalled();
  });

  it("does NOT apply the active-integration guard (an in-use integration is updatable)", async () => {
    sandbox = await makeSandbox({});
    mgr = await loadManager();
    await mgr.initialize();

    const dir = await makeRealUserPluginDir(sandbox.userDir, "active-int");
    await mgr.registerInstalled(dir);

    vi.mocked(projectRegistry.getProjects).mockReturnValue([{ id: "proj-a" }] as never);
    vi.mocked(activePlugin.resolveActivePlugin).mockImplementation((projectId: string) =>
      projectId === "proj-a"
        ? { pluginId: "active-int", integrationId: "active-int", pageSize: 50 }
        : null,
    );

    // uninstall would throw here; uninstallForUpdate must not (the id is
    // unchanged across an update, so the project binding stays valid).
    await expect(mgr.uninstallForUpdate("active-int")).resolves.toBeUndefined();
    expect(mgr.listInstalled().find((p) => p.id === "active-int")).toBeUndefined();
  });

  it("refuses a bundled plugin and throws for an unknown id", async () => {
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();

    await expect(mgr.uninstallForUpdate("echo")).rejects.toThrow(
      /bundled plugins cannot be updated in place/i,
    );
    await expect(mgr.uninstallForUpdate("nope")).rejects.toThrow(/unknown plugin/i);
  });
});

describe("registerInstalled (IP-WU-011)", () => {
  async function makeUserPluginDir(parent: string, id: string): Promise<string> {
    const dir = path.join(parent, id);
    await symlink(path.join(FIXTURES_ROOT, "echo"), dir, "dir");
    return dir;
  }

  it("registers a freshly-installed plugin dir and spawns it", async () => {
    sandbox = await makeSandbox({ bundled: [] });
    mgr = await loadManager();
    await mgr.initialize();
    expect(mgr.listInstalled()).toHaveLength(0);

    const target = await makeUserPluginDir(sandbox.userDir, "echo");
    const record = await mgr.registerInstalled(target);

    expect(record.id).toBe("echo");
    expect(record.status).toBe("enabled");
    expect(record.source).toBe("user");
    const installed = findRecord(mgr.listInstalled(), "echo");
    expect(installed.status).toBe("enabled");
    expect(typeof installed.pid).toBe("number");
  });

  it("throws if the plugin id is already registered", async () => {
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();

    const target = await makeUserPluginDir(sandbox.userDir, "echo");
    await expect(mgr.registerInstalled(target)).rejects.toThrow(/already registered/);
  });

  it("throws if the directory contains no manifest", async () => {
    sandbox = await makeSandbox({});
    mgr = await loadManager();
    await mgr.initialize();

    const empty = path.join(sandbox.userDir, "empty");
    await mkdir(empty, { recursive: true });
    await expect(mgr.registerInstalled(empty)).rejects.toThrow(/No roubo-plugin manifest/);
  });
});

describe("reinstallIntoUserRoot (#758)", () => {
  // A self-contained bundled plugin built as REAL files (not a symlink to the
  // shared fixtures) with a zero-dependency keep-alive entry, so the copied
  // user copy spawns successfully from the temp user root (which has no
  // node_modules to resolve vscode-jsonrpc from). The keep-alive process gets a
  // pid, so the supervisor marks the record "enabled" without exchanging RPC.
  async function makeRealBundledPlugin(parent: string, id: string): Promise<string> {
    const dir = path.join(parent, id);
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "roubo-plugin.yaml"),
      [
        `id: ${id}`,
        `name: ${id} fixture`,
        "version: 0.0.0",
        "description: real-files bundled fixture",
        "kind: integration",
        "roubo: ^1.0.0",
        "entry: ./index.cjs",
        "permissions:",
        "  network:",
        "    hosts: []",
        "  credentials:",
        "    slots: []",
        "  filesystem:",
        "    paths: []",
        "  processes: false",
      ].join("\n") + "\n",
    );
    // Keep-alive: stays running (an unref'd interval) so the host sees a live
    // pid. No external requires, so it runs from any directory.
    await writeFile(
      path.join(dir, "index.cjs"),
      "setInterval(() => {}, 60000).unref();\nprocess.stdin.resume();\n",
    );
    return dir;
  }

  it("copies a bundled plugin into the user root and supersedes it with a single user entry", async () => {
    sandbox = await makeSandbox({});
    await makeRealBundledPlugin(sandbox.bundledDir, "shareme");
    mgr = await loadManager();
    await mgr.initialize();

    const before = findRecord(mgr.listInstalled(), "shareme");
    expect(before.source).toBe("bundled");

    const record = await mgr.reinstallIntoUserRoot("shareme");
    expect(record.id).toBe("shareme");
    expect(record.source).toBe("user");
    expect(record.status).toBe("enabled");

    // The copy landed under the user root.
    const copied = await stat(path.join(sandbox.userDir, "shareme", "index.cjs"));
    expect(copied.isFile()).toBe(true);

    // Exactly one visible entry, now sourced from user (no duplicate-id error).
    const entries = mgr.listInstalled().filter((r) => r.id === "shareme");
    expect(entries).toHaveLength(1);
    expect(entries[0].source).toBe("user");
    expect(entries[0].pluginDir).toBe(path.join(sandbox.userDir, "shareme"));
  });

  it("starts the user copy from the shared path", async () => {
    sandbox = await makeSandbox({});
    await makeRealBundledPlugin(sandbox.bundledDir, "shareme");
    mgr = await loadManager();
    await mgr.initialize();

    const record = await mgr.reinstallIntoUserRoot("shareme");
    expect(record.status).toBe("enabled");
    expect(typeof record.pid).toBe("number");
    expect(record.pluginDir).toBe(path.join(sandbox.userDir, "shareme"));
  });

  it("rejects a non-bundled (user) plugin", async () => {
    sandbox = await makeSandbox({});
    mgr = await loadManager();
    await mgr.initialize();

    const userDir = path.join(sandbox.userDir, "echo");
    await symlink(path.join(FIXTURES_ROOT, "echo"), userDir, "dir");
    await mgr.registerInstalled(userDir);

    await expect(mgr.reinstallIntoUserRoot("echo")).rejects.toThrow(/Only bundled plugins/);
  });

  it("rejects an unknown plugin", async () => {
    sandbox = await makeSandbox({});
    mgr = await loadManager();
    await mgr.initialize();
    await expect(mgr.reinstallIntoUserRoot("nope")).rejects.toThrow(/Unknown plugin/);
  });

  it("leaves the bundled entry intact when the copy fails (no teardown on error)", async () => {
    sandbox = await makeSandbox({});
    await makeRealBundledPlugin(sandbox.bundledDir, "shareme");
    mgr = await loadManager();
    await mgr.initialize();

    // Force the copy target to fail by pre-creating it as a FILE where a
    // directory is expected, so cp() rejects.
    await writeFile(path.join(sandbox.userDir, "shareme"), "not a dir");

    await expect(mgr.reinstallIntoUserRoot("shareme")).rejects.toThrow();

    // The bundled entry survives the failed copy: still present, still bundled,
    // still running.
    const after = findRecord(mgr.listInstalled(), "shareme");
    expect(after.source).toBe("bundled");
    expect(after.status).toBe("enabled");
    expect(after.pid).not.toBeNull();
  });
});

describe("plugin-enable-state integration (IP-WU-046)", () => {
  it("does not spawn plugins whose persisted state is 'disabled'", async () => {
    enableStateMocks.loadEnableState.mockReturnValueOnce({
      schemaVersion: 1,
      installInitialized: true,
      plugins: { echo: "disabled" },
    });
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();

    const echo = findRecord(mgr.listInstalled(), "echo");
    expect(echo.status).toBe("disabled");
    expect(echo.pid).toBeNull();
  });

  it("spawns plugins whose persisted state is 'enabled'", async () => {
    enableStateMocks.loadEnableState.mockReturnValueOnce({
      schemaVersion: 1,
      installInitialized: true,
      plugins: { echo: "enabled" },
    });
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();

    const echo = findRecord(mgr.listInstalled(), "echo");
    expect(echo.status).toBe("enabled");
    expect(echo.pid).not.toBeNull();
  });

  it("treats a missing plugins-state.json file as 'enable everything' (legacy install)", async () => {
    enableStateMocks.loadEnableState.mockReturnValueOnce(null);
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();

    const echo = findRecord(mgr.listInstalled(), "echo");
    expect(echo.status).toBe("enabled");
  });

  it("treats a plugin missing from the persisted map as enabled (preserves discovery default)", async () => {
    enableStateMocks.loadEnableState.mockReturnValueOnce({
      schemaVersion: 1,
      installInitialized: true,
      plugins: { "some-other-plugin": "disabled" },
    });
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();

    const echo = findRecord(mgr.listInstalled(), "echo");
    expect(echo.status).toBe("enabled");
  });

  it("write-throughs enable() to setPluginEnabled after a successful spawn (IP-TC-154)", async () => {
    enableStateMocks.loadEnableState.mockReturnValueOnce({
      schemaVersion: 1,
      installInitialized: true,
      plugins: { echo: "disabled" },
    });
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    expect(findRecord(mgr.listInstalled(), "echo").status).toBe("disabled");

    await mgr.enable("echo");

    expect(enableStateMocks.setPluginEnabled).toHaveBeenCalledWith("echo", true);
    expect(findRecord(mgr.listInstalled(), "echo").status).toBe("enabled");
  });

  // IP-TC-154 (#261): IP-NFR-024 ("plugin remains in its previous disabled state"
  // on spawn failure) is the invariant that broke when IP-WU-046 ordered the
  // plugins-state.json write before the spawn attempt. This test pins the
  // corrected ordering: a plugin whose entry script crashes on launch must
  // (a) leave plugins-state.json unchanged, (b) surface a thrown error so
  // the route returns 4xx and EnablePluginPromptModal's onError fires, and
  // (c) leave the in-memory record back in "disabled" (not "errored" mid-
  // restart-cycle and not silently "enabled").
  it("does not write-through enable() on spawn failure and surfaces the error (IP-TC-154, IP-NFR-024)", async () => {
    enableStateMocks.loadEnableState.mockReturnValueOnce({
      schemaVersion: 1,
      installInitialized: true,
      plugins: { crashy: "disabled" },
    });
    sandbox = await makeSandbox({ bundled: ["crashy"] });
    mgr = await loadManager();
    await mgr.initialize();
    expect(findRecord(mgr.listInstalled(), "crashy").status).toBe("disabled");
    expect(enableStateMocks.setPluginEnabled).not.toHaveBeenCalled();

    await expect(mgr.enable("crashy")).rejects.toThrow(/failed to start/i);

    expect(enableStateMocks.setPluginEnabled).not.toHaveBeenCalled();
    const rec = findRecord(mgr.listInstalled(), "crashy");
    expect(rec.status).toBe("disabled");
    expect(rec.restartHistory).toHaveLength(0);
  }, 15_000);

  it("write-throughs disable() to setPluginEnabled before stopping the process", async () => {
    enableStateMocks.loadEnableState.mockReturnValueOnce({
      schemaVersion: 1,
      installInitialized: true,
      plugins: { echo: "enabled" },
    });
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    expect(findRecord(mgr.listInstalled(), "echo").status).toBe("enabled");

    await mgr.disable("echo");

    expect(enableStateMocks.setPluginEnabled).toHaveBeenCalledWith("echo", false);
    expect(findRecord(mgr.listInstalled(), "echo").status).toBe("disabled");
  });

  it("HR-TC-028 reloadEnableState stops a running plugin that a hand edit of plugins-state.json disables", async () => {
    enableStateMocks.loadEnableState.mockReturnValueOnce({
      schemaVersion: 1,
      installInitialized: true,
      plugins: { echo: "enabled" },
    });
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    expect(findRecord(mgr.listInstalled(), "echo").pid).not.toBeNull();

    enableStateMocks.loadEnableState.mockReturnValueOnce({
      schemaVersion: 1,
      installInitialized: true,
      plugins: { echo: "disabled" },
    });
    const reload = await mgr.reloadEnableState();

    expect(reload).toEqual({ disabled: ["echo"], enabled: [] });
    const echo = findRecord(mgr.listInstalled(), "echo");
    expect(echo.status).toBe("disabled");
    expect(echo.pid).toBeNull();
    expect(cutListMocks.evictPlugin).toHaveBeenCalledWith("echo");
    // The file already holds the edit: nothing is written back.
    expect(enableStateMocks.setPluginEnabled).not.toHaveBeenCalled();
  });

  it("reloadEnableState starts a stopped plugin that a hand edit of plugins-state.json enables", async () => {
    enableStateMocks.loadEnableState.mockReturnValueOnce({
      schemaVersion: 1,
      installInitialized: true,
      plugins: { echo: "disabled" },
    });
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    expect(findRecord(mgr.listInstalled(), "echo").pid).toBeNull();

    enableStateMocks.loadEnableState.mockReturnValueOnce({
      schemaVersion: 1,
      installInitialized: true,
      plugins: { echo: "enabled" },
    });
    const reload = await mgr.reloadEnableState();

    expect(reload).toEqual({ disabled: [], enabled: ["echo"] });
    expect(findRecord(mgr.listInstalled(), "echo").pid).not.toBeNull();
  });

  it("reloadEnableState leaves a plugin whose value did not change as it is", async () => {
    const same: PluginEnableState = {
      schemaVersion: 1,
      installInitialized: true,
      plugins: { echo: "enabled" },
    };
    enableStateMocks.loadEnableState.mockReturnValueOnce(same);
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    const pid = findRecord(mgr.listInstalled(), "echo").pid;

    enableStateMocks.loadEnableState.mockReturnValueOnce(same);
    const reload = await mgr.reloadEnableState();

    expect(reload).toEqual({ disabled: [], enabled: [] });
    expect(findRecord(mgr.listInstalled(), "echo").pid).toBe(pid);
  });

  it.each([
    ["set to enabled", { "component-echo": "enabled" } as PluginEnableState["plugins"]],
    ["removed", {} as PluginEnableState["plugins"]],
  ])(
    "reloadEnableState does not start a consent-gated plugin with no consent whose held value a hand edit %s",
    async (_edit, edited) => {
      consentStateMocks.hasConsent.mockReturnValue(false);
      enableStateMocks.loadEnableState.mockReturnValueOnce({
        schemaVersion: 1,
        installInitialized: true,
        plugins: { "component-echo": "awaiting-consent" },
      });
      sandbox = await makeSandbox({ bundled: ["component-echo"] });
      mgr = await loadManager();
      await mgr.initialize();
      expect(findRecord(mgr.listInstalled(), "component-echo").pid).toBeNull();

      enableStateMocks.loadEnableState.mockReturnValueOnce({
        schemaVersion: 1,
        installInitialized: true,
        plugins: edited,
      });
      const reload = await mgr.reloadEnableState();

      expect(reload).toEqual({ disabled: [], enabled: [] });
      const rec = findRecord(mgr.listInstalled(), "component-echo");
      expect(rec.pid).toBeNull();
      expect(rec.status).toBe("disabled");
      // The hold is written back, as a relaunch would keep it.
      expect(enableStateMocks.setPluginEnableValue).toHaveBeenCalledWith(
        "component-echo",
        "awaiting-consent",
      );
      await expect(mgr.enable("component-echo")).rejects.toThrow(/has no consent yet/);
    },
  );

  // A disabled component or agent plugin that was never held for consent,
  // such as an e2e fixture that /test/__reset disables, enables and restarts
  // before it is consented, as it did before the hold existed (HR-FR-008).
  it.each(["component-echo", "agent-echo"])(
    "HR-FR-008 enable and restart start a disabled, never-held %s plugin with no consent",
    async (id) => {
      consentStateMocks.hasConsent.mockReturnValue(false);
      enableStateMocks.loadEnableState.mockReturnValueOnce({
        schemaVersion: 1,
        installInitialized: true,
        plugins: { [id]: "disabled" },
      });
      sandbox = await makeSandbox({ bundled: [id] });
      mgr = await loadManager();
      // A bundled plugin is never taken as held at launch.
      await mgr.initialize({ holdUnconsented: true });
      expect(enableStateMocks.setPluginEnableValue).not.toHaveBeenCalled();
      expect(findRecord(mgr.listInstalled(), id).pid).toBeNull();

      await mgr.enable(id);
      expect(findRecord(mgr.listInstalled(), id).status).toBe("enabled");
      expect(findRecord(mgr.listInstalled(), id).pid).not.toBeNull();

      await mgr.disable(id);
      expect(findRecord(mgr.listInstalled(), id).pid).toBeNull();
      await mgr.restart(id);
      expect(findRecord(mgr.listInstalled(), id).pid).not.toBeNull();
    },
  );

  it("HR-FR-008 enable and restart refuse a plugin held for consent, also after a disable during the hold, until it is consented", async () => {
    consentStateMocks.hasConsent.mockReturnValue(false);
    enableStateMocks.loadEnableState.mockReturnValueOnce({
      schemaVersion: 1,
      installInitialized: true,
      plugins: { "component-echo": "awaiting-consent" },
    });
    sandbox = await makeSandbox({ bundled: ["component-echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    expect(findRecord(mgr.listInstalled(), "component-echo").pid).toBeNull();

    await expect(mgr.enable("component-echo")).rejects.toThrow(/has no consent yet/);
    await expect(mgr.restart("component-echo")).rejects.toThrow(/has no consent yet/);

    // A disable during the hold writes the hold with the disable.
    await mgr.disable("component-echo");
    expect(enableStateMocks.setPluginEnableValue).toHaveBeenCalledWith(
      "component-echo",
      "disabled-awaiting-consent",
    );
    expect(enableStateMocks.setPluginEnabled).not.toHaveBeenCalled();
    await expect(mgr.enable("component-echo")).rejects.toThrow(/has no consent yet/);
    await expect(mgr.restart("component-echo")).rejects.toThrow(/has no consent yet/);
    expect(findRecord(mgr.listInstalled(), "component-echo").pid).toBeNull();

    // A relaunch, with the module state reset, reads the hold back from the
    // file the disable wrote, and enable and restart still refuse it.
    await mgr.shutdown();
    mgr = await loadManager();
    enableStateMocks.loadEnableState.mockReturnValueOnce({
      schemaVersion: 1,
      installInitialized: true,
      plugins: { "component-echo": "disabled-awaiting-consent" },
    });
    await mgr.initialize({ holdUnconsented: true });
    expect(findRecord(mgr.listInstalled(), "component-echo").pid).toBeNull();
    await expect(mgr.enable("component-echo")).rejects.toThrow(/has no consent yet/);
    await expect(mgr.restart("component-echo")).rejects.toThrow(/has no consent yet/);
    expect(findRecord(mgr.listInstalled(), "component-echo").pid).toBeNull();

    // Once consented, the plugin enables as any other.
    consentStateMocks.hasConsent.mockReturnValue(true);
    await mgr.enable("component-echo");
    expect(findRecord(mgr.listInstalled(), "component-echo").pid).not.toBeNull();
  });

  it("HR-FR-008 enable and restart refuse a held plugin that a hand edit of plugins-state.json sets to disabled", async () => {
    consentStateMocks.hasConsent.mockReturnValue(false);
    enableStateMocks.loadEnableState.mockReturnValueOnce({
      schemaVersion: 1,
      installInitialized: true,
      plugins: { "component-echo": "awaiting-consent" },
    });
    sandbox = await makeSandbox({ bundled: ["component-echo"] });
    mgr = await loadManager();
    await mgr.initialize();

    enableStateMocks.loadEnableState.mockReturnValueOnce({
      schemaVersion: 1,
      installInitialized: true,
      plugins: { "component-echo": "disabled" },
    });
    await mgr.reloadEnableState();

    await expect(mgr.enable("component-echo")).rejects.toThrow(/has no consent yet/);
    await expect(mgr.restart("component-echo")).rejects.toThrow(/has no consent yet/);
    expect(findRecord(mgr.listInstalled(), "component-echo").pid).toBeNull();
  });
});

describe("getConnectionStatus (IP-WU-044)", () => {
  const PLUGIN_ID = "github-com";
  // github.com has a fixed API host and no plugin-wide `instance`, so the
  // connection-status flow never pushes setActiveConfig for it (see the
  // instance-gated push below). Model that here so these cases exercise the
  // single-RPC path; the instance-bearing (GHE-like) push has its own block.
  const CONFIG = { plugin: "github-com" };
  const FROZEN_TIME = new Date("2026-05-25T12:00:00.000Z");

  type InvokerArgs = [string, string, unknown, { timeoutMs?: number } | undefined];
  let invokerMock: ReturnType<typeof vi.fn<(...a: InvokerArgs) => Promise<unknown>>>;

  function methodNotFound(method: string): Error & { code: string } {
    const err = new Error(`Method not found: ${method}`) as Error & { code: string };
    err.code = "MethodNotFound";
    return err;
  }

  beforeEach(() => {
    pluginManager.__test.reset();
    vi.useFakeTimers();
    vi.setSystemTime(FROZEN_TIME);
    invokerMock = vi.fn();
    pluginManager.__test.setConnectionStatusInvoker(invokerMock);
    // IP-TC-153 / IP-NFR-023: every observed state transition is written to the
    // host structured logger (console.info JSON line). Suppress here so the
    // tests that don't care about the log do not leak it to stdout; the
    // IP-TC-153 sub-describe below reads the captured calls off this spy.
    vi.spyOn(console, "info").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    pluginManager.__test.setConnectionStatusInvoker(null);
    pluginManager.__test.resetConnectionStatusCache();
    vi.restoreAllMocks();
  });

  it("returns the plugin's reported status when getConnectionStatus is implemented", async () => {
    invokerMock.mockResolvedValueOnce({
      state: "connected",
      checkedAt: "2026-05-25T11:59:59.000Z",
    });

    const status = await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);

    expect(status).toEqual({ state: "connected", checkedAt: "2026-05-25T11:59:59.000Z" });
    expect(invokerMock).toHaveBeenCalledExactlyOnceWith(
      PLUGIN_ID,
      "getConnectionStatus",
      undefined,
      { timeoutMs: 5_000 },
    );
  });

  it("falls back to validateConfig and reports connected when ok (IP-TC-113)", async () => {
    invokerMock
      .mockRejectedValueOnce(methodNotFound("getConnectionStatus"))
      .mockResolvedValueOnce({ ok: true });

    const status = await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);

    expect(status).toEqual({ state: "connected", checkedAt: FROZEN_TIME.toISOString() });
    expect(invokerMock).toHaveBeenNthCalledWith(
      2,
      PLUGIN_ID,
      "validateConfig",
      { config: CONFIG },
      { timeoutMs: 5_000 },
    );
  });

  it("falls back to validateConfig and reports auth-problem with detail when not ok", async () => {
    invokerMock.mockRejectedValueOnce(methodNotFound("getConnectionStatus")).mockResolvedValueOnce({
      ok: false,
      errors: [{ field: "token", message: "Token expired" }],
    });

    const status = await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);

    expect(status).toEqual({
      state: "auth-problem",
      detail: "Token expired",
      checkedAt: FROZEN_TIME.toISOString(),
    });
  });

  it("reports auth-problem with undefined detail when validateConfig returns no errors array", async () => {
    invokerMock
      .mockRejectedValueOnce(methodNotFound("getConnectionStatus"))
      .mockResolvedValueOnce({ ok: false });

    const status = await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);

    expect(status).toEqual({
      state: "auth-problem",
      detail: undefined,
      checkedAt: FROZEN_TIME.toISOString(),
    });
  });

  it("treats both methods missing as connected (no plugin-wide config to validate)", async () => {
    invokerMock
      .mockRejectedValueOnce(methodNotFound("getConnectionStatus"))
      .mockRejectedValueOnce(methodNotFound("validateConfig"));

    const status = await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);

    expect(status).toEqual({ state: "connected", checkedAt: FROZEN_TIME.toISOString() });
  });

  it("reports errored when validateConfig throws a non-MethodNotFound error", async () => {
    const boom = Object.assign(new Error("upstream down"), { code: "rpc-error" });
    invokerMock
      .mockRejectedValueOnce(methodNotFound("getConnectionStatus"))
      .mockRejectedValueOnce(boom);

    const status = await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);

    expect(status).toEqual({
      state: "errored",
      detail: "upstream down",
      checkedAt: FROZEN_TIME.toISOString(),
    });
  });

  it("reports errored when getConnectionStatus throws a non-MethodNotFound error", async () => {
    const boom = Object.assign(new Error("connection refused"), { code: "rpc-error" });
    invokerMock.mockRejectedValueOnce(boom);

    const status = await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);

    expect(status).toEqual({
      state: "errored",
      detail: "connection refused",
      checkedAt: FROZEN_TIME.toISOString(),
    });
    expect(invokerMock).toHaveBeenCalledTimes(1);
  });

  it("produces a parseable ISO-8601 checkedAt in fallback paths", async () => {
    invokerMock
      .mockRejectedValueOnce(methodNotFound("getConnectionStatus"))
      .mockResolvedValueOnce({ ok: true });

    const status = await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);

    expect(Number.isNaN(Date.parse(status.checkedAt))).toBe(false);
  });

  it("returns the cached value for subsequent calls within the 30s TTL", async () => {
    invokerMock.mockResolvedValueOnce({
      state: "connected",
      checkedAt: FROZEN_TIME.toISOString(),
    });

    const first = await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);
    vi.advanceTimersByTime(pluginManager.CONNECTION_STATUS_TTL_MS - 1);
    const second = await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);

    expect(second).toEqual(first);
    expect(invokerMock).toHaveBeenCalledTimes(1);
  });

  it("re-fetches after the 30s TTL expires", async () => {
    invokerMock
      .mockResolvedValueOnce({ state: "connected", checkedAt: FROZEN_TIME.toISOString() })
      .mockResolvedValueOnce({
        state: "auth-problem",
        detail: "token expired",
        checkedAt: new Date(FROZEN_TIME.getTime() + 31_000).toISOString(),
      });

    await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);
    vi.advanceTimersByTime(pluginManager.CONNECTION_STATUS_TTL_MS + 1);
    const second = await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);

    expect(second.state).toBe("auth-problem");
    expect(invokerMock).toHaveBeenCalledTimes(2);
  });

  it("de-dups concurrent in-flight calls for the same plugin (acceptance criterion)", async () => {
    let resolveInvoker: (value: ConnectionStatus) => void = () => {};
    invokerMock.mockReturnValueOnce(
      new Promise<ConnectionStatus>((resolve) => {
        resolveInvoker = resolve;
      }),
    );

    const inFlight = pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);
    const piggyback = pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);

    resolveInvoker({ state: "connected", checkedAt: FROZEN_TIME.toISOString() });
    const [a, b] = await Promise.all([inFlight, piggyback]);

    expect(a).toEqual(b);
    expect(invokerMock).toHaveBeenCalledTimes(1);
  });

  it("releases the in-flight slot after settle so the next call can refresh post-TTL", async () => {
    invokerMock
      .mockResolvedValueOnce({ state: "connected", checkedAt: FROZEN_TIME.toISOString() })
      .mockResolvedValueOnce({
        state: "connected",
        checkedAt: new Date(FROZEN_TIME.getTime() + 31_000).toISOString(),
      });

    await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);
    vi.advanceTimersByTime(pluginManager.CONNECTION_STATUS_TTL_MS + 1);
    await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);

    expect(invokerMock).toHaveBeenCalledTimes(2);
  });

  describe("force option (IP-WU-050)", () => {
    it("bypasses the value cache so the next call re-probes the plugin", async () => {
      invokerMock
        .mockResolvedValueOnce({ state: "auth-problem", checkedAt: FROZEN_TIME.toISOString() })
        .mockResolvedValueOnce({ state: "connected", checkedAt: FROZEN_TIME.toISOString() });

      await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);
      const fresh = await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG, { force: true });

      expect(fresh.state).toBe("connected");
      expect(invokerMock).toHaveBeenCalledTimes(2);
    });

    it("still participates in per-plugin in-flight dedup", async () => {
      let resolveInvoker: (value: ConnectionStatus) => void = () => {};
      invokerMock.mockReturnValueOnce(
        new Promise<ConnectionStatus>((resolve) => {
          resolveInvoker = resolve;
        }),
      );

      const forced = pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG, { force: true });
      const piggyback = pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG, { force: true });

      resolveInvoker({ state: "connected", checkedAt: FROZEN_TIME.toISOString() });
      const [a, b] = await Promise.all([forced, piggyback]);

      expect(a).toEqual(b);
      expect(invokerMock).toHaveBeenCalledTimes(1);
    });

    it("piggy-backs on an in-flight non-forced call instead of starting a second RPC", async () => {
      let resolveInvoker: (value: ConnectionStatus) => void = () => {};
      invokerMock.mockReturnValueOnce(
        new Promise<ConnectionStatus>((resolve) => {
          resolveInvoker = resolve;
        }),
      );

      const cached = pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);
      const forced = pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG, { force: true });

      resolveInvoker({ state: "connected", checkedAt: FROZEN_TIME.toISOString() });
      await Promise.all([cached, forced]);

      expect(invokerMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("invalidateConnectionStatus (IP-WU-031)", () => {
    it("drops the cached value so the next call re-probes the plugin", async () => {
      invokerMock
        .mockResolvedValueOnce({ state: "auth-problem", checkedAt: FROZEN_TIME.toISOString() })
        .mockResolvedValueOnce({ state: "connected", checkedAt: FROZEN_TIME.toISOString() });

      await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);
      pluginManager.invalidateConnectionStatus(PLUGIN_ID);
      const fresh = await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);

      expect(fresh.state).toBe("connected");
      expect(invokerMock).toHaveBeenCalledTimes(2);
    });

    it("only invalidates the named plugin, leaving other caches intact", async () => {
      invokerMock
        .mockResolvedValueOnce({ state: "auth-problem", checkedAt: FROZEN_TIME.toISOString() })
        .mockResolvedValueOnce({ state: "connected", checkedAt: FROZEN_TIME.toISOString() });

      await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);
      await pluginManager.getConnectionStatus("ghe", CONFIG);
      pluginManager.invalidateConnectionStatus(PLUGIN_ID);

      const ghe = await pluginManager.getConnectionStatus("ghe", CONFIG);
      expect(ghe.state).toBe("connected");
      expect(invokerMock).toHaveBeenCalledTimes(2);
    });

    it("is a no-op when called with an unknown pluginId", () => {
      expect(() => pluginManager.invalidateConnectionStatus("does-not-exist")).not.toThrow();
    });
  });

  // IP-TC-153 / IP-NFR-023: every transition is written to the host's structured
  // logger (console.info as a JSON line). Under ROUBO_E2E=1 the same entries
  // are mirrored to an in-memory tap so Playwright specs (IP-TC-169) can poll
  // without scraping the server's stdout. These tests reuse the parent
  // describe's `console.info` spy (installed in the outer beforeEach).
  describe("connection-state structured logging (IP-TC-153)", () => {
    const originalRouboE2E = process.env.ROUBO_E2E;

    afterEach(() => {
      if (originalRouboE2E === undefined) {
        delete process.env.ROUBO_E2E;
      } else {
        process.env.ROUBO_E2E = originalRouboE2E;
      }
    });

    function decodeEmittedEntries(): unknown[] {
      const spy = vi.mocked(console.info);
      return spy.mock.calls.map((args) => {
        const first = args[0];
        if (typeof first !== "string") {
          throw new Error("console.info expected a JSON string, got " + typeof first);
        }
        return JSON.parse(first) as unknown;
      });
    }

    it("emits a JSON log line on the first observation (null → state)", async () => {
      invokerMock.mockResolvedValueOnce({
        state: "connected",
        checkedAt: FROZEN_TIME.toISOString(),
      });

      await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG, { trigger: "ui-recheck" });

      const entries = decodeEmittedEntries();
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        event: "plugin.connection-state.changed",
        pluginId: PLUGIN_ID,
        previousState: null,
        newState: "connected",
        trigger: "ui-recheck",
      });
      const at = (entries[0] as { at: string }).at;
      expect(Number.isNaN(Date.parse(at))).toBe(false);
    });

    it("emits a second JSON log line when the state changes between calls", async () => {
      invokerMock
        .mockResolvedValueOnce({ state: "connected", checkedAt: FROZEN_TIME.toISOString() })
        .mockResolvedValueOnce({
          state: "auth-problem",
          detail: "Token expired",
          checkedAt: FROZEN_TIME.toISOString(),
        });

      await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG, { trigger: "ui-recheck" });
      await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG, {
        force: true,
        trigger: "ui-recheck",
      });

      const entries = decodeEmittedEntries();
      expect(entries).toHaveLength(2);
      expect(entries[1]).toMatchObject({
        event: "plugin.connection-state.changed",
        pluginId: PLUGIN_ID,
        previousState: "connected",
        newState: "auth-problem",
        trigger: "ui-recheck",
      });
    });

    it("emits nothing when the state is unchanged between calls", async () => {
      invokerMock
        .mockResolvedValueOnce({ state: "connected", checkedAt: FROZEN_TIME.toISOString() })
        .mockResolvedValueOnce({ state: "connected", checkedAt: FROZEN_TIME.toISOString() });

      await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);
      await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG, { force: true });

      const entries = decodeEmittedEntries();
      expect(entries).toHaveLength(1);
      expect((entries[0] as { newState: string }).newState).toBe("connected");
    });

    it("defaults the trigger to opportunistic-recheck when not provided", async () => {
      invokerMock.mockResolvedValueOnce({
        state: "connected",
        checkedAt: FROZEN_TIME.toISOString(),
      });

      await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);

      const entries = decodeEmittedEntries();
      expect((entries[0] as { trigger: string }).trigger).toBe("opportunistic-recheck");
    });

    it("mirrors emissions into the e2e tap only when ROUBO_E2E=1", async () => {
      invokerMock.mockResolvedValueOnce({
        state: "connected",
        checkedAt: FROZEN_TIME.toISOString(),
      });

      delete process.env.ROUBO_E2E;
      await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG, { trigger: "ui-recheck" });
      expect(pluginManager.__test.getE2EConnectionStateLogTap()).toEqual([]);

      // Same plugin, force-reload to drive a second transition under the tap.
      invokerMock.mockResolvedValueOnce({
        state: "auth-problem",
        detail: "Token expired",
        checkedAt: FROZEN_TIME.toISOString(),
      });
      process.env.ROUBO_E2E = "1";
      await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG, {
        force: true,
        trigger: "ui-recheck",
      });

      const tap = pluginManager.__test.getE2EConnectionStateLogTap();
      expect(tap).toHaveLength(1);
      expect(tap[0]).toMatchObject({
        event: "plugin.connection-state.changed",
        pluginId: PLUGIN_ID,
        previousState: "connected",
        newState: "auth-problem",
        trigger: "ui-recheck",
      });
    });

    it("resetE2EConnectionStateLogTap clears the tap", async () => {
      process.env.ROUBO_E2E = "1";
      invokerMock.mockResolvedValueOnce({
        state: "connected",
        checkedAt: FROZEN_TIME.toISOString(),
      });
      await pluginManager.getConnectionStatus(PLUGIN_ID, CONFIG);
      expect(pluginManager.__test.getE2EConnectionStateLogTap()).toHaveLength(1);

      pluginManager.__test.resetE2EConnectionStateLogTap();
      expect(pluginManager.__test.getE2EConnectionStateLogTap()).toEqual([]);
    });
  });

  // A plugin with plugin-wide config (e.g. GHE's `instance` URL) needs the
  // host to push that config before it can answer getConnectionStatus on a
  // cold process. Without the push it reports "No active configuration",
  // because it implements getConnectionStatus and so never reaches the
  // MethodNotFound -> validateConfig fallback.
  describe("plugin-wide config push before getConnectionStatus (GHE)", () => {
    const GHE_ID = "ghe";
    const GHE_CONFIG = { plugin: "ghe", instance: "https://ghe.example.com" };

    it("pushes setActiveConfig before getConnectionStatus when config carries an instance", async () => {
      invokerMock
        .mockResolvedValueOnce({ ok: true }) // setActiveConfig
        .mockResolvedValueOnce({ state: "connected", checkedAt: FROZEN_TIME.toISOString() });

      const status = await pluginManager.getConnectionStatus(GHE_ID, GHE_CONFIG);

      expect(status).toEqual({ state: "connected", checkedAt: FROZEN_TIME.toISOString() });
      expect(invokerMock).toHaveBeenCalledTimes(2);
      expect(invokerMock).toHaveBeenNthCalledWith(
        1,
        GHE_ID,
        "setActiveConfig",
        { config: GHE_CONFIG },
        { timeoutMs: 5_000 },
      );
      expect(invokerMock).toHaveBeenNthCalledWith(2, GHE_ID, "getConnectionStatus", undefined, {
        timeoutMs: 5_000,
      });
    });

    it("swallows MethodNotFound from setActiveConfig and still reports the plugin status", async () => {
      invokerMock
        .mockRejectedValueOnce(methodNotFound("setActiveConfig"))
        .mockResolvedValueOnce({ state: "connected", checkedAt: FROZEN_TIME.toISOString() });

      const status = await pluginManager.getConnectionStatus(GHE_ID, GHE_CONFIG);

      expect(status.state).toBe("connected");
      expect(invokerMock).toHaveBeenNthCalledWith(2, GHE_ID, "getConnectionStatus", undefined, {
        timeoutMs: 5_000,
      });
    });

    it("reports errored without probing when setActiveConfig throws a non-MethodNotFound error", async () => {
      const boom = Object.assign(new Error("instance unreachable"), { code: "rpc-error" });
      invokerMock.mockRejectedValueOnce(boom);

      const status = await pluginManager.getConnectionStatus(GHE_ID, GHE_CONFIG);

      expect(status).toEqual({
        state: "errored",
        detail: "instance unreachable",
        checkedAt: FROZEN_TIME.toISOString(),
      });
      expect(invokerMock).toHaveBeenCalledTimes(1);
    });

    it("does not push setActiveConfig when the config has no instance", async () => {
      invokerMock.mockResolvedValueOnce({
        state: "connected",
        checkedAt: FROZEN_TIME.toISOString(),
      });

      await pluginManager.getConnectionStatus(GHE_ID, { plugin: "ghe" });

      expect(invokerMock).toHaveBeenCalledExactlyOnceWith(
        GHE_ID,
        "getConnectionStatus",
        undefined,
        {
          timeoutMs: 5_000,
        },
      );
    });
  });
});

// IP-WU-063: when the Playwright harness pins a scenario + frozen-now via
// __test.setE2EConfig under ROUBO_E2E=1, the spawned plugin must receive the
// values as --scenario / --now argv. The echo fixture exposes process.argv
// over RPC so we can assert on the child's actual argv.
describe("e2e config argv propagation (IP-WU-063)", () => {
  const originalRouboE2E = process.env.ROUBO_E2E;

  afterEach(() => {
    if (originalRouboE2E === undefined) {
      delete process.env.ROUBO_E2E;
    } else {
      process.env.ROUBO_E2E = originalRouboE2E;
    }
  });

  it("appends --scenario / --now when set and ROUBO_E2E=1", async () => {
    process.env.ROUBO_E2E = "1";
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    mgr.__test.setE2EConfig({
      scenario: "github-com-multi-list",
      now: "2026-05-21T12:00:00.000Z",
    });
    await mgr.initialize();
    const argv = await mgr.invoke<string[]>("echo", "argv", {});
    expect(argv).toContain("--scenario=github-com-multi-list");
    expect(argv).toContain("--now=2026-05-21T12:00:00.000Z");
  });

  it("omits both flags when no e2e config is set", async () => {
    process.env.ROUBO_E2E = "1";
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    await mgr.initialize();
    const argv = await mgr.invoke<string[]>("echo", "argv", {});
    expect(argv.some((a) => a.startsWith("--scenario"))).toBe(false);
    expect(argv.some((a) => a.startsWith("--now"))).toBe(false);
  });

  it("omits both flags when ROUBO_E2E is not '1', even if config is set", async () => {
    delete process.env.ROUBO_E2E;
    sandbox = await makeSandbox({ bundled: ["echo"] });
    mgr = await loadManager();
    mgr.__test.setE2EConfig({ scenario: "any", now: "2026-01-01T00:00:00.000Z" });
    await mgr.initialize();
    const argv = await mgr.invoke<string[]>("echo", "argv", {});
    expect(argv.some((a) => a.startsWith("--scenario"))).toBe(false);
    expect(argv.some((a) => a.startsWith("--now"))).toBe(false);
  });

  it("__test.reset clears any pinned e2e config", async () => {
    mgr = await loadManager();
    mgr.__test.setE2EConfig({ scenario: "x", now: "2026-01-01T00:00:00.000Z" });
    expect(mgr.__test.getE2EConfig()).toEqual({
      scenario: "x",
      now: "2026-01-01T00:00:00.000Z",
    });
    mgr.__test.reset();
    expect(mgr.__test.getE2EConfig()).toEqual({ scenario: null, now: null });
  });
});

// PluginIsolationSandbox runtime wiring (F2.3, #676). These exercise the
// plugin-manager-side seam (tier resolution via injected probes and the
// OS-attributed sandbox audit log) without a live daemon, so they are
// deterministic. The pure sandbox model (egress derivation, spawn shape, tier
// degradation) is covered in plugin-isolation-sandbox.test.ts.
describe("PluginIsolationSandbox wiring (#676)", () => {
  beforeEach(() => {
    pluginManager.__test.reset();
  });
  afterEach(() => {
    pluginManager.__test.reset();
  });

  it("resolves the broker-only floor when no isolation runtime is available", async () => {
    pluginManager.setIsolationProbes({
      vzVm: () => false,
      appleContainer: () => false,
      docker: () => false,
    });
    expect(await pluginManager.__test.resolveIsolationTier()).toBe("broker-only");
  });

  it("selects the highest available rung (docker over the floor; vz-vm over all)", async () => {
    pluginManager.setIsolationProbes({
      vzVm: () => false,
      appleContainer: () => false,
      docker: () => true,
    });
    expect(await pluginManager.__test.resolveIsolationTier()).toBe("docker");
    pluginManager.setIsolationProbes({
      vzVm: () => true,
      appleContainer: () => true,
      docker: () => true,
    });
    expect(await pluginManager.__test.resolveIsolationTier()).toBe("vz-vm");
  });

  it("treats a throwing probe as not-available and degrades a rung (NFR-005)", async () => {
    pluginManager.setIsolationProbes({
      vzVm: () => {
        throw new Error("vz unavailable");
      },
      appleContainer: () => false,
      docker: () => true,
    });
    expect(await pluginManager.__test.resolveIsolationTier()).toBe("docker");
  });

  it("records an OS-attributed blocked attempt in the sandbox audit log (AC5/CP-TC-094)", () => {
    pluginManager.recordSandboxDenial({
      pluginId: "demo",
      benchId: 1,
      method: "os.network.connect",
      params: { host: "evil.example.com", port: 443 },
    });
    const entries = pluginManager.querySandboxAudit({ pluginId: "demo" });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      pluginId: "demo",
      benchId: 1,
      method: "os.network.connect",
      outcome: "denied",
      source: "sandbox",
    });
  });

  it("keeps the audit log queryable per plugin while a sibling stays unaffected (CP-TC-099)", () => {
    pluginManager.recordSandboxDenial({
      pluginId: "noisy",
      benchId: 2,
      method: "os.network.connect",
      params: {},
    });
    pluginManager.recordSandboxDenial({
      pluginId: "noisy",
      benchId: 2,
      method: "os.process.exec",
      params: {},
    });
    // The sibling made no blocked attempt; its query is empty, and the noisy
    // plugin's denials are still recorded and queryable.
    expect(pluginManager.querySandboxAudit({ pluginId: "sibling" })).toEqual([]);
    expect(pluginManager.querySandboxAudit({ pluginId: "noisy" })).toHaveLength(2);
    expect(pluginManager.querySandboxAudit({ benchId: 2 })).toHaveLength(2);
  });

  describe("boot-time real-probe install (#684)", () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevRouboE2e = process.env.ROUBO_E2E;
    beforeEach(() => {
      // Pin platform/arch so the appleContainer probe is deterministically off
      // regardless of the host running the suite, isolating the docker rung.
      vi.spyOn(os, "platform").mockReturnValue("linux");
      vi.spyOn(os, "arch").mockReturnValue("x64");
    });
    afterEach(() => {
      vi.restoreAllMocks();
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevRouboE2e === undefined) delete process.env.ROUBO_E2E;
      else process.env.ROUBO_E2E = prevRouboE2e;
      dockerPingMock = () => Promise.reject(new Error("no daemon"));
    });

    it("keeps the broker-only floor under NODE_ENV=test (no live-daemon probe at boot)", async () => {
      // The daemon would be reachable, but the test-env guard must keep the
      // conservative floor so the suite never probes a live Docker.
      dockerPingMock = () => Promise.resolve("OK");
      process.env.NODE_ENV = "test";
      sandbox = await makeSandbox({ bundled: [] });
      mgr = await loadManager();
      await mgr.initialize();
      expect(await mgr.__test.resolveIsolationTier()).toBe("broker-only");
    });

    it("installs the real probes outside test env so a reachable daemon engages the docker rung (AC2)", async () => {
      dockerPingMock = () => Promise.resolve("OK");
      process.env.NODE_ENV = "production";
      delete process.env.ROUBO_E2E;
      sandbox = await makeSandbox({ bundled: [] });
      mgr = await loadManager();
      await mgr.initialize();
      expect(await mgr.__test.resolveIsolationTier()).toBe("docker");
    });

    it("keeps the broker-only floor under ROUBO_E2E=1 even when a daemon is reachable", async () => {
      // The e2e harness launches local stub plugins via the direct spawn, not as
      // container images. A reachable Docker daemon on the runner must NOT engage
      // the docker rung there, or every fixture plugin would be wrapped in
      // `docker run` and fail to start. The ROUBO_E2E guard holds the floor.
      dockerPingMock = () => Promise.resolve("OK");
      process.env.NODE_ENV = "production";
      process.env.ROUBO_E2E = "1";
      sandbox = await makeSandbox({ bundled: [] });
      mgr = await loadManager();
      await mgr.initialize();
      expect(await mgr.__test.resolveIsolationTier()).toBe("broker-only");
    });

    it("degrades to the broker-only floor outside test env when the daemon is unreachable (NFR-005)", async () => {
      dockerPingMock = () => Promise.reject(new Error("daemon down"));
      process.env.NODE_ENV = "production";
      sandbox = await makeSandbox({ bundled: [] });
      mgr = await loadManager();
      await mgr.initialize();
      expect(await mgr.__test.resolveIsolationTier()).toBe("broker-only");
    });
  });

  describe("ensureImage gating and sandbox-fallback (#742)", () => {
    // These tests exercise the docker tier spawn path inside plugin-manager:
    // - When docker tier is selected and ensureImage succeeds, spawnPlugin
    //   uses the sandboxed command.
    // - When ensureImage fails, spawnPlugin falls back to the broker-only floor
    //   and logs a warning (no crash, no MODULE_NOT_FOUND loop).
    // - When the sandboxed spawn throws or returns no pid, the fallback retries
    //   once on the floor and records a "sandbox-fallback" restart event.
    //
    // Tests use the `echo` fixture (a real plugin that starts successfully on
    // the floor) under the docker tier selected via setIsolationProbes with
    // docker: () => true and NODE_ENV=production so the real probes run. We
    // then mock dockerode so the image inspect/pull path is deterministic.

    const prevNodeEnv = process.env.NODE_ENV;
    const prevRouboE2e = process.env.ROUBO_E2E;

    beforeEach(() => {
      vi.spyOn(os, "platform").mockReturnValue("linux");
      vi.spyOn(os, "arch").mockReturnValue("x64");
      // Default: image already present (no pull), ping succeeds.
      dockerInspectMock = () => Promise.resolve({ Id: "sha256:abc" });
      dockerPullMock = (_image, cb) => cb(null, { pipe: () => {} });
      dockerFollowProgressMock = (_stream, cb) => cb(null);
    });

    afterEach(() => {
      vi.restoreAllMocks();
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevRouboE2e === undefined) delete process.env.ROUBO_E2E;
      else process.env.ROUBO_E2E = prevRouboE2e;
      dockerPingMock = () => Promise.reject(new Error("no daemon"));
      dockerInspectMock = () =>
        Promise.reject(Object.assign(new Error("No such image"), { statusCode: 404 }));
      dockerPullMock = (_image, cb) => cb(null, { pipe: () => {} });
      dockerFollowProgressMock = (_stream, cb) => cb(null);
    });

    it("falls back to the broker-only floor (plugin starts on floor) when ensureImage fails (#742)", async () => {
      // Simulate: docker daemon reachable (tier = docker), but image pull fails.
      // The plugin should still start on the broker-only floor without a crash-loop.
      dockerPingMock = () => Promise.resolve("OK");
      dockerInspectMock = () =>
        Promise.reject(Object.assign(new Error("No such image"), { statusCode: 404 }));
      dockerPullMock = (_image, cb) => cb(new Error("registry unreachable"), null);
      process.env.NODE_ENV = "production";
      delete process.env.ROUBO_E2E;
      sandbox = await makeSandbox({ bundled: ["echo"] });
      mgr = await loadManager();
      await mgr.initialize();
      // The plugin should be enabled (started on the floor) despite the image
      // pull failure. The crash-loop from #742 must not occur.
      const rec = findRecord(mgr.listInstalled(), "echo");
      expect(rec.status).toBe("enabled");
      expect(typeof rec.pid).toBe("number");
    });

    it("retries once on the floor and records a sandbox-fallback event when the docker spawn fails (#742)", async () => {
      // The docker tier is selected and ensureImage succeeds, but the `docker`
      // spawn itself fails (e.g. the bind-mount path is not shared on macOS
      // Docker Desktop, or the CLI went missing after the probe ran). The host must retry ONCE on
      // the broker-only floor, record a `sandbox-fallback` restart event, and
      // start the plugin: the #742 crash-loop must not occur.
      dockerPingMock = () => Promise.resolve("OK");
      // Image present, so ensureImage resolves and the docker spawn is attempted.
      dockerInspectMock = () => Promise.resolve({ Id: "sha256:abc" });
      process.env.NODE_ENV = "production";
      delete process.env.ROUBO_E2E;

      // Fail the `docker` invocation exactly once; delegate the floor retry (and
      // every other spawn) to the real spawn so the echo fixture actually starts.
      const realSpawn = childProcessControl.real as (
        ...a: Parameters<SpawnFn>
      ) => ReturnType<SpawnFn>;
      let dockerSpawnFailed = false;
      childProcessControl.override = ((...args: Parameters<SpawnFn>) => {
        if (args[0] === "docker" && !dockerSpawnFailed) {
          dockerSpawnFailed = true;
          throw new Error("spawn docker ENOENT");
        }
        return realSpawn(...args);
      }) as SpawnFn;

      sandbox = await makeSandbox({ bundled: ["echo"] });
      mgr = await loadManager();
      await mgr.initialize();

      // The docker spawn was attempted and failed, then the floor retry started.
      expect(dockerSpawnFailed).toBe(true);
      const rec = findRecord(mgr.listInstalled(), "echo");
      expect(rec.status).toBe("enabled");
      expect(typeof rec.pid).toBe("number");
      // The fallback is observable as exactly one sandbox-fallback restart event.
      const fallbackEvents = rec.restartHistory.filter((e) => e.reason === "sandbox-fallback");
      expect(fallbackEvents).toHaveLength(1);
    });

    it("does not raise an uncaught exception when the selected docker rung's spawn fails with ENOENT", async () => {
      // A real ENOENT does not throw from spawn(): Node returns a child with no
      // pid and emits 'error' on a later tick. With no listener on that child,
      // the emit became an uncaught exception, which the Electron main process
      // surfaced as a "spawn docker ENOENT" dialog. Reproduce with the real
      // spawn against a binary that does not exist, not with a thrown error.
      // The probe now keeps the rung off when the CLI is missing at probe time,
      // so this covers a launch that still fails after the rung was selected.
      dockerPingMock = () => Promise.resolve("OK");
      dockerInspectMock = () => Promise.resolve({ Id: "sha256:abc" });
      process.env.NODE_ENV = "production";
      delete process.env.ROUBO_E2E;

      const realSpawn = childProcessControl.real as (
        ...a: Parameters<SpawnFn>
      ) => ReturnType<SpawnFn>;
      let missingDocker: ReturnType<SpawnFn> | null = null;
      childProcessControl.override = ((...args: Parameters<SpawnFn>) => {
        if (args[0] === "docker" && missingDocker === null) {
          missingDocker = realSpawn("roubo-test-no-such-docker-cli", args[1], args[2]);
          return missingDocker;
        }
        return realSpawn(...args);
      }) as SpawnFn;

      sandbox = await makeSandbox({ bundled: ["echo"] });
      mgr = await loadManager();
      await mgr.initialize();

      expect(missingDocker).not.toBeNull();
      const failed = missingDocker as unknown as ReturnType<SpawnFn>;
      expect(failed.pid).toBeUndefined();
      expect(failed.listenerCount("error")).toBeGreaterThan(0);
      const rec = findRecord(mgr.listInstalled(), "echo");
      expect(rec.status).toBe("enabled");
      expect(typeof rec.pid).toBe("number");
      const fallbackEvents = rec.restartHistory.filter((e) => e.reason === "sandbox-fallback");
      expect(fallbackEvents).toHaveLength(1);
    });

    it("does NOT put a host credential on the docker spawn's argv, only in its env (#1377)", async () => {
      // A live credential the launching shell holds must never appear on the
      // `docker` process argv (readable host-wide via ps/docker inspect
      // Config.Cmd); it may only ever be reachable via the spawn's own env,
      // which only the docker CLI process (and same-user/root) can read.
      dockerPingMock = () => Promise.resolve("OK");
      dockerInspectMock = () => Promise.resolve({ Id: "sha256:abc" });
      process.env.NODE_ENV = "production";
      delete process.env.ROUBO_E2E;
      process.env.FAKE_HOST_TOKEN = "sekrit-1377-value";

      let capturedDockerArgs: string[] | null = null;
      let capturedDockerEnv: NodeJS.ProcessEnv | undefined;
      childProcessControl.override = ((...args: Parameters<SpawnFn>) => {
        if (args[0] === "docker") {
          capturedDockerArgs = args[1] as string[];
          capturedDockerEnv = args[2]?.env;
          throw new Error("spawn docker ENOENT");
        }
        const realSpawn = childProcessControl.real as (
          ...a: Parameters<SpawnFn>
        ) => ReturnType<SpawnFn>;
        return realSpawn(...args);
      }) as SpawnFn;

      try {
        sandbox = await makeSandbox({ bundled: ["echo"] });
        mgr = await loadManager();
        await mgr.initialize();

        expect(capturedDockerArgs).not.toBeNull();
        const args = capturedDockerArgs as unknown as string[];
        // The secret's value never appears anywhere on argv.
        expect(args.some((a) => a.includes("sekrit-1377-value"))).toBe(false);
        expect(args).not.toContain("FAKE_HOST_TOKEN");
        // No argv element following a -e flag carries a value at all (name-only).
        for (let i = 0; i < args.length - 1; i++) {
          if (args[i] === "-e") expect(args[i + 1]).not.toContain("=");
        }
        // The spawn's own env still carries the secret (the docker CLI process
        // needs its host env to reach the daemon) and the plugin's declared env.
        expect(capturedDockerEnv?.FAKE_HOST_TOKEN).toBe("sekrit-1377-value");
        expect(capturedDockerEnv?.ROUBO_PLUGIN_ID).toBe("echo");
        expect(typeof capturedDockerEnv?.ROUBO_HOST_API_VERSION).toBe("string");

        // The floor retry still starts the plugin (same #742 fallback path).
        const rec = findRecord(mgr.listInstalled(), "echo");
        expect(rec.status).toBe("enabled");
      } finally {
        delete process.env.FAKE_HOST_TOKEN;
      }
    });

    // #1501: a stop of a docker-tier plugin must leave no container running.
    // SIGKILL ends the `docker run` CLI, not the container, so the host
    // force-removes the container by the name it gave it. These tests answer
    // the `docker` spawn with the real fixture run on the host, from the entry
    // the docker argv names, so the stop paths run against a live child.
    describe("docker-tier stop removes the named container (#1501)", () => {
      interface DockerChild {
        args: string[];
        name: string;
        child: ReturnType<SpawnFn>;
      }
      let dockerChildren: DockerChild[] = [];
      let removals: Array<{ name: string; opts: unknown; childExited: boolean }> = [];

      const runDockerOnHost = (): void => {
        const realSpawn = childProcessControl.real as (
          ...a: Parameters<SpawnFn>
        ) => ReturnType<SpawnFn>;
        childProcessControl.override = ((...args: Parameters<SpawnFn>) => {
          if (args[0] !== "docker") return realSpawn(...args);
          const argv = args[1] as string[];
          const mount = argv[argv.indexOf("-v") + 1].split(":")[0];
          const containerEntry = argv[argv.indexOf("node") + 1];
          const hostEntry = path.join(mount, path.relative("/roubo-plugin", containerEntry));
          const child = realSpawn(process.execPath, [hostEntry], args[2]);
          dockerChildren.push({ args: argv, name: argv[argv.indexOf("--name") + 1], child });
          return child;
        }) as SpawnFn;
      };

      const exited = (child: ReturnType<SpawnFn>): boolean =>
        child.exitCode !== null || child.signalCode !== null;

      beforeEach(() => {
        dockerChildren = [];
        removals = [];
        dockerPingMock = () => Promise.resolve("OK");
        dockerInspectMock = () => Promise.resolve({ Id: "sha256:abc" });
        dockerRemoveMock = (name, opts) => {
          const owner = dockerChildren.find((c) => c.name === name);
          removals.push({ name, opts, childExited: owner ? exited(owner.child) : false });
          return Promise.resolve();
        };
        process.env.NODE_ENV = "production";
        delete process.env.ROUBO_E2E;
      });

      afterEach(async () => {
        // Stop whatever a test left running here, while the removal mock still
        // records: the enclosing describe resets the manager before the
        // file-level shutdown runs, which would orphan a live child and let
        // its exit land in the next test.
        await mgr?.shutdown();
        mgr = null;
        dockerRemoveMock = () => Promise.resolve();
      });

      it("names each docker spawn and force-removes that container after the CLI exits on a stop", async () => {
        runDockerOnHost();
        sandbox = await makeSandbox({ bundled: ["echo"] });
        mgr = await loadManager();
        await mgr.initialize();

        expect(dockerChildren).toHaveLength(1);
        const [spawned] = dockerChildren;
        expect(spawned.args).toContain("--init");
        expect(spawned.name).toMatch(/^roubo-plugin-echo-[0-9a-f]{8}$/);

        await mgr.disable("echo");

        expect(removals).toEqual([
          { name: spawned.name, opts: { force: true }, childExited: true },
        ]);
      });

      it("does not resolve the stop until the container removal settles", async () => {
        runDockerOnHost();
        let finishRemoval: () => void = () => {};
        dockerRemoveMock = (name, opts) => {
          removals.push({ name, opts, childExited: true });
          return new Promise<void>((resolve) => {
            finishRemoval = resolve;
          });
        };
        sandbox = await makeSandbox({ bundled: ["echo"] });
        mgr = await loadManager();
        await mgr.initialize();

        let stopped = false;
        const stop = mgr.disable("echo").then(() => {
          stopped = true;
        });
        await waitFor(() => removals.length === 1);
        await new Promise((r) => setTimeout(r, 50));
        expect(stopped).toBe(false);
        finishRemoval();
        await stop;
        expect(stopped).toBe(true);
      });

      it("removes the container of a plugin that ignores SIGTERM after the SIGKILL, and names the respawn afresh", async () => {
        runDockerOnHost();
        sandbox = await makeSandbox({ bundled: ["component-sigterm-immune"] });
        mgr = await loadManager();
        await mgr.initialize();
        await waitFor(() => {
          const r = getManager()
            .listInstalled()
            .find((p) => p.id === "component-sigterm-immune");
          return !!r && r.status === "enabled" && r.pid !== null;
        });
        // The fixture traps SIGTERM once it answers, so wait for that first.
        expect(await mgr.invoke("component-sigterm-immune", "ping", {})).toBe("pong");
        expect(dockerChildren).toHaveLength(1);
        const [first] = dockerChildren;

        await mgr.restart("component-sigterm-immune");

        expect(first.child.signalCode).toBe("SIGKILL");
        expect(removals).toEqual([{ name: first.name, opts: { force: true }, childExited: true }]);
        expect(dockerChildren).toHaveLength(2);
        expect(dockerChildren[1].name).toMatch(
          /^roubo-plugin-component-sigterm-immune-[0-9a-f]{8}$/,
        );
        expect(dockerChildren[1].name).not.toBe(first.name);
      }, 30_000);

      it("removes the container of a docker child that exits unexpectedly", async () => {
        runDockerOnHost();
        sandbox = await makeSandbox({ bundled: ["echo"] });
        mgr = await loadManager();
        await mgr.initialize();
        const [first] = dockerChildren;

        process.kill(need(first.child.pid, "pid"), "SIGKILL");

        await waitFor(() => removals.length === 1);
        expect(removals[0]).toEqual({ name: first.name, opts: { force: true }, childExited: true });
      });

      it("removes the container when the host kills the child after an RPC init failure", async () => {
        // This kill is the host's own, outside a stop, so it counts as
        // intentional for the restart budget, yet no stop removes the container.
        runDockerOnHost();
        const failure = Promise.reject(new Error("host handler wiring failed"));
        failure.catch(() => {});
        hostHandlersControl.gate = failure;
        sandbox = await makeSandbox({ bundled: ["echo"] });
        mgr = await loadManager();
        await mgr.initialize();
        expect(dockerChildren).toHaveLength(1);
        const [first] = dockerChildren;

        await waitFor(() => removals.length === 1, 8_000);
        expect(findRecord(mgr.listInstalled(), "echo").lastError?.code).toBe("rpc-init-failed");
        expect(removals[0]).toEqual({ name: first.name, opts: { force: true }, childExited: true });
      }, 15_000);

      it("gives up on a removal the daemon never answers after the grace, logs it, and completes the stop", async () => {
        runDockerOnHost();
        dockerRemoveMock = (name, opts) => {
          removals.push({ name, opts, childExited: true });
          return new Promise<never>(() => {});
        };
        sandbox = await makeSandbox({ bundled: ["echo"] });
        mgr = await loadManager();
        await mgr.initialize();

        const t0 = Date.now();
        await mgr.disable("echo");
        const elapsed = Date.now() - t0;

        expect(removals).toHaveLength(1);
        expect(elapsed).toBeGreaterThanOrEqual(pluginManager.SHUTDOWN_GRACE_MS - 100);
        expect(elapsed).toBeLessThan(pluginManager.SHUTDOWN_GRACE_MS + 3_000);
        await mgr.__test.flushLogs();
        const logs = await mgr.readLogs("echo", "current", 200);
        expect(
          logs.some(
            (line) => line.source === "host" && line.text.includes("container removal timed out"),
          ),
        ).toBe(true);
      }, 20_000);

      it("logs a failed removal and still completes the stop", async () => {
        runDockerOnHost();
        dockerRemoveMock = () =>
          Promise.reject(Object.assign(new Error("daemon unavailable"), { statusCode: 500 }));
        sandbox = await makeSandbox({ bundled: ["echo"] });
        mgr = await loadManager();
        await mgr.initialize();

        await expect(mgr.disable("echo")).resolves.toBeUndefined();

        expect(findRecord(mgr.listInstalled(), "echo").status).toBe("disabled");
        await mgr.__test.flushLogs();
        const logs = await mgr.readLogs("echo", "current", 200);
        expect(
          logs.some(
            (line) =>
              line.source === "host" &&
              line.text.includes("container removal failed") &&
              line.text.includes("daemon unavailable"),
          ),
        ).toBe(true);
      });

      it("removes no container when the docker spawn fell back to the floor", async () => {
        const realSpawn = childProcessControl.real as (
          ...a: Parameters<SpawnFn>
        ) => ReturnType<SpawnFn>;
        childProcessControl.override = ((...args: Parameters<SpawnFn>) => {
          if (args[0] === "docker") throw new Error("spawn docker ENOENT");
          return realSpawn(...args);
        }) as SpawnFn;
        sandbox = await makeSandbox({ bundled: ["echo"] });
        mgr = await loadManager();
        await mgr.initialize();
        expect(findRecord(mgr.listInstalled(), "echo").status).toBe("enabled");

        await mgr.disable("echo");

        expect(removals).toEqual([]);
      });

      it("removes no container on a broker-only floor stop", async () => {
        dockerPingMock = () => Promise.reject(new Error("daemon down"));
        sandbox = await makeSandbox({ bundled: ["echo"] });
        mgr = await loadManager();
        await mgr.initialize();
        expect(await mgr.__test.resolveIsolationTier()).toBe("broker-only");

        await mgr.disable("echo");

        expect(removals).toEqual([]);
      });
    });

    // #746: isolation notices for the docker-mount-unshared condition.
    describe("docker-mount-unshared isolation notices (#746)", () => {
      it("records exactly one isolation notice when the docker spawn fails with a mount-unavailable message", async () => {
        dockerPingMock = () => Promise.resolve("OK");
        dockerInspectMock = () => Promise.resolve({ Id: "sha256:abc" });
        process.env.NODE_ENV = "production";
        delete process.env.ROUBO_E2E;

        const realSpawn = childProcessControl.real as (
          ...a: Parameters<SpawnFn>
        ) => ReturnType<SpawnFn>;
        let dockerSpawnFailed = false;
        childProcessControl.override = ((...args: Parameters<SpawnFn>) => {
          if (args[0] === "docker" && !dockerSpawnFailed) {
            dockerSpawnFailed = true;
            // Use the canonical Docker Desktop mount-denied message so the
            // classifier fires. No live daemon needed.
            throw new Error("/some/plugin is not shared from the host and is not known to Docker");
          }
          return realSpawn(...args);
        }) as SpawnFn;

        sandbox = await makeSandbox({ bundled: ["echo"] });
        mgr = await loadManager();
        await mgr.initialize();

        const rec = findRecord(mgr.listInstalled(), "echo");
        // Plugin still starts on the floor (no #742 regression).
        expect(rec.status).toBe("enabled");
        expect(typeof rec.pid).toBe("number");
        // Exactly one notice was added.
        expect(rec.isolationNotices).toHaveLength(1);
        const notices = rec.isolationNotices ?? [];
        const notice = notices[0];
        expect(notice.kind).toBe("docker-mount-unshared");
        expect(notice.pluginDir).toBeTruthy();
        expect(notice.message).toMatch(/Docker Desktop/);
        expect(notice.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      });

      it("does NOT add a duplicate notice when the same plugin dir fails again on a second spawn", async () => {
        dockerPingMock = () => Promise.resolve("OK");
        dockerInspectMock = () => Promise.resolve({ Id: "sha256:abc" });
        process.env.NODE_ENV = "production";
        delete process.env.ROUBO_E2E;

        const realSpawn = childProcessControl.real as (
          ...a: Parameters<SpawnFn>
        ) => ReturnType<SpawnFn>;
        // Always fail docker spawns with the mount-unshared message.
        childProcessControl.override = ((...args: Parameters<SpawnFn>) => {
          if (args[0] === "docker") {
            throw new Error("Mounts denied: path is not shared from the host");
          }
          return realSpawn(...args);
        }) as SpawnFn;

        sandbox = await makeSandbox({ bundled: ["echo"] });
        mgr = await loadManager();
        await mgr.initialize();

        const recAfterFirst = findRecord(mgr.listInstalled(), "echo");
        expect(recAfterFirst.isolationNotices).toHaveLength(1);

        // Simulate a second spawn (e.g. manual restart) for the same plugin dir.
        await mgr.restart("echo");
        // Allow the spawn attempt to settle.
        await new Promise((r) => setTimeout(r, 100));

        const recAfterSecond = findRecord(mgr.listInstalled(), "echo");
        // Still exactly one notice; dedup prevented a second entry.
        expect(recAfterSecond.isolationNotices).toHaveLength(1);
      });

      it("does NOT record an isolation notice for a generic (non-mount) spawn failure", async () => {
        dockerPingMock = () => Promise.resolve("OK");
        dockerInspectMock = () => Promise.resolve({ Id: "sha256:abc" });
        process.env.NODE_ENV = "production";
        delete process.env.ROUBO_E2E;

        const realSpawn = childProcessControl.real as (
          ...a: Parameters<SpawnFn>
        ) => ReturnType<SpawnFn>;
        let dockerSpawnFailed = false;
        childProcessControl.override = ((...args: Parameters<SpawnFn>) => {
          if (args[0] === "docker" && !dockerSpawnFailed) {
            dockerSpawnFailed = true;
            // Generic docker failure unrelated to file sharing.
            throw new Error("spawn docker ENOENT");
          }
          return realSpawn(...args);
        }) as SpawnFn;

        sandbox = await makeSandbox({ bundled: ["echo"] });
        mgr = await loadManager();
        await mgr.initialize();

        const rec = findRecord(mgr.listInstalled(), "echo");
        // Plugin starts on the floor (no regression).
        expect(rec.status).toBe("enabled");
        // No isolation notice for a generic failure.
        expect(rec.isolationNotices ?? []).toHaveLength(0);
      });

      // #749: the pre-check must ALSO downgrade effectiveTier so the doomed
      // docker spawn is never attempted (no crash-loop path).
      it("spawns on broker-only floor and records isolation notice without attempting docker when dir is a known-unshared path (#749)", async () => {
        dockerPingMock = () => Promise.resolve("OK");
        dockerInspectMock = () => Promise.resolve({ Id: "sha256:abc" });
        process.env.NODE_ENV = "production";
        delete process.env.ROUBO_E2E;

        let dockerSpawnAttempted = false;
        const realSpawn = childProcessControl.real as (
          ...a: Parameters<SpawnFn>
        ) => ReturnType<SpawnFn>;
        childProcessControl.override = ((...args: Parameters<SpawnFn>) => {
          if (args[0] === "docker") {
            dockerSpawnAttempted = true;
          }
          return realSpawn(...args);
        }) as SpawnFn;

        sandbox = await makeSandbox({ bundled: ["echo"] });
        mgr = await loadManager();

        // Override the known-unshared predicate so any plugin dir matches,
        // simulating a plugin installed under /Applications/Roubo.app/... without
        // needing actual files in /Applications on the test runner (#749).
        // Must be set after loadManager() since loadManager calls __test.reset().
        pluginManager.__test.setKnownUnsharedDockerPathFn(() => true);

        await mgr.initialize();

        const rec = findRecord(mgr.listInstalled(), "echo");

        // Plugin starts on the floor despite the docker tier being resolved.
        expect(rec.status).toBe("enabled");
        expect(typeof rec.pid).toBe("number");

        // No docker command was ever spawned (no crash-loop path reached).
        expect(dockerSpawnAttempted).toBe(false);

        // The isolation notice is recorded exactly once.
        expect(rec.isolationNotices).toHaveLength(1);
        const notice = (rec.isolationNotices ?? [])[0];
        expect(notice.kind).toBe("docker-mount-unshared");
        expect(notice.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);

        // No unexpected-exit events accrued (no crash-loop).
        const unexpectedExits = rec.restartHistory.filter((e) => e.reason === "unexpected-exit");
        expect(unexpectedExits).toHaveLength(0);
      });

      // The proactive pre-check is keyed off a pure predicate so it is testable
      // without a real /Applications plugin dir or a live Docker daemon.
      describe("isKnownUnsharedDockerPath (proactive pre-check predicate)", () => {
        it("flags /Applications and its descendants on darwin", () => {
          expect(pluginManager.__test.isKnownUnsharedDockerPath("darwin", "/Applications")).toBe(
            true,
          );
          expect(
            pluginManager.__test.isKnownUnsharedDockerPath(
              "darwin",
              "/Applications/Roubo.app/Contents/Resources/plugins/echo",
            ),
          ).toBe(true);
          // A trailing slash must not defeat the match.
          expect(pluginManager.__test.isKnownUnsharedDockerPath("darwin", "/Applications/")).toBe(
            true,
          );
        });

        it("does not flag shared or unrelated paths on darwin", () => {
          expect(
            pluginManager.__test.isKnownUnsharedDockerPath("darwin", "/Users/me/.roubo/plugins/x"),
          ).toBe(false);
          // A path that merely starts with the substring but is a different dir.
          expect(
            pluginManager.__test.isKnownUnsharedDockerPath("darwin", "/ApplicationsData/x"),
          ).toBe(false);
        });

        it("never flags on non-darwin platforms (no known-unshared prefix)", () => {
          expect(pluginManager.__test.isKnownUnsharedDockerPath("linux", "/Applications/x")).toBe(
            false,
          );
          expect(pluginManager.__test.isKnownUnsharedDockerPath("win32", "/Applications")).toBe(
            false,
          );
        });
      });
    });
  });
});
