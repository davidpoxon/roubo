import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import { allowConsole, expectConsole } from "../../shared/test/console.js";

vi.mock("node:os", () => ({ default: { homedir: () => "/mock-home" } }));
vi.mock("node:url", () => ({
  fileURLToPath: () => "/projects/my-checkout/server/services/state.ts",
}));

let mkdirSync: Mock;
let existsSync: Mock;
let readFileSync: Mock;
let writeFileSync: Mock;
let renameSync: Mock;

const fsMocks = {
  mkdirSync: vi.fn(),
  existsSync: vi.fn(),
  readFileSync: vi.fn(),
  writeFileSync: vi.fn(),
  renameSync: vi.fn(),
};

vi.mock("node:fs", () => ({ default: fsMocks }));

let stateModule: typeof import("./state.js");

beforeEach(async () => {
  mkdirSync = vi.fn();
  existsSync = vi.fn();
  readFileSync = vi.fn();
  writeFileSync = vi.fn();
  renameSync = vi.fn();
  fsMocks.mkdirSync = mkdirSync;
  fsMocks.existsSync = existsSync;
  fsMocks.readFileSync = readFileSync;
  fsMocks.writeFileSync = writeFileSync;
  fsMocks.renameSync = renameSync;

  process.env.ROUBO_PRODUCTION = "1";
  vi.resetModules();
  stateModule = await import("./state.js");
});

afterEach(() => {
  delete process.env.ROUBO_PRODUCTION;
});

describe("getRouboDir", () => {
  it("returns ~/.roubo in production mode", () => {
    // ROUBO_PRODUCTION is set in beforeEach
    expect(stateModule.getRouboDir()).toBe("/mock-home/.roubo");
  });

  describe("dev mode", () => {
    let devState: typeof import("./state.js");

    beforeEach(async () => {
      delete process.env.ROUBO_PRODUCTION;
      vi.resetModules();
      devState = await import("./state.js");
    });

    afterEach(() => {
      vi.resetModules();
      process.env.ROUBO_PRODUCTION = "1";
    });

    it("returns ~/.roubo-dev/<checkout-dirname>", () => {
      // node:url is mocked to return '/projects/my-checkout/server/services/state.ts'
      // so project root is '/projects/my-checkout', dirname is 'my-checkout'
      expect(devState.getRouboDir()).toBe("/mock-home/.roubo-dev/my-checkout");
    });
  });
});

describe("sanitizeBranchForPath", () => {
  it("replaces slashes with hyphens", () => {
    expect(stateModule.sanitizeBranchForPath("feature/my-branch")).toBe("feature-my-branch");
  });

  it("handles multiple slashes", () => {
    expect(stateModule.sanitizeBranchForPath("a/b/c")).toBe("a-b-c");
  });

  it("strips leading and trailing dots", () => {
    expect(stateModule.sanitizeBranchForPath(".hidden")).toBe("hidden");
    expect(stateModule.sanitizeBranchForPath("branch.")).toBe("branch");
  });

  it("passes through simple names unchanged", () => {
    expect(stateModule.sanitizeBranchForPath("simple-branch")).toBe("simple-branch");
  });

  it("strips leading and trailing hyphens after slash replacement", () => {
    expect(stateModule.sanitizeBranchForPath("/leading")).toBe("leading");
    expect(stateModule.sanitizeBranchForPath("trailing/")).toBe("trailing");
  });

  it('falls back to "branch" when result would be empty', () => {
    expect(stateModule.sanitizeBranchForPath("..")).toBe("branch");
    expect(stateModule.sanitizeBranchForPath("...")).toBe("branch");
    expect(stateModule.sanitizeBranchForPath("-")).toBe("branch");
    expect(stateModule.sanitizeBranchForPath(".-.")).toBe("branch");
  });
});

describe("getWorkspacePath", () => {
  it("returns correct path without branch", () => {
    expect(stateModule.getWorkspacePath("project", 3)).toBe(
      "/mock-home/.roubo/workspaces/project/bench-3",
    );
  });

  it("includes sanitized branch name when provided", () => {
    expect(stateModule.getWorkspacePath("project", 1, "feature/my-branch")).toBe(
      "/mock-home/.roubo/workspaces/project/bench-1-feature-my-branch",
    );
  });

  it("returns default format when branch is undefined", () => {
    expect(stateModule.getWorkspacePath("project", 2, undefined)).toBe(
      "/mock-home/.roubo/workspaces/project/bench-2",
    );
  });
});

describe("getProjectWorkspacesDir", () => {
  it("returns the parent directory of the project's bench workspaces", () => {
    expect(stateModule.getProjectWorkspacesDir("project")).toBe(
      "/mock-home/.roubo/workspaces/project",
    );
  });

  it("rejects a project name that is not a safe identifier", () => {
    expect(() => stateModule.getProjectWorkspacesDir("../escape")).toThrow(/projectName/);
  });
});

describe("atomicWrite", () => {
  it("writes to .tmp then renames", () => {
    stateModule.atomicWrite("/some/file.json", '{"data":1}');
    expect(writeFileSync).toHaveBeenCalledWith("/some/file.json.tmp", Buffer.from('{"data":1}'), {
      mode: 0o666,
      flush: true,
    });
    expect(renameSync).toHaveBeenCalledWith("/some/file.json.tmp", "/some/file.json");
  });
});

const DEFAULT_JIG_SETTINGS = { autoInject: true, autoExecute: true };
const DEFAULT_BENCH_SETTINGS = {
  enforceIssueDependencies: false,
  autoStartComponents: false,
};
const DEFAULT_TESTBENCH_SETTINGS = { enabled: true };
const DEFAULT_GITHUB_SETTINGS = { issueTypesCacheTtlSeconds: 300 };

describe("closeStateWrites (#2355)", () => {
  it("drops each write of a state file, and no write outside the state directory", () => {
    const dropped = expectConsole("warn", "[state] no write after the shutdown: state.json");
    stateModule.closeStateWrites();

    stateModule.saveState({ benches: [] });
    stateModule.atomicWrite("/repos/demo/.roubo/roubo.yaml", "project: {}");

    expect(dropped).toHaveLength(1);
    expect(renameSync.mock.calls.map(([, to]) => to as string)).toEqual([
      "/repos/demo/.roubo/roubo.yaml",
    ]);
  });
});

describe("loadSettings", () => {
  it("returns default settings with jig defaults when file does not exist", () => {
    existsSync.mockReturnValue(false);
    expect(stateModule.loadSettings()).toEqual({
      theme: "dark",
      jigs: DEFAULT_JIG_SETTINGS,
      benches: DEFAULT_BENCH_SETTINGS,
      testBench: DEFAULT_TESTBENCH_SETTINGS,
      github: DEFAULT_GITHUB_SETTINGS,
    });
  });

  it("returns parsed JSON merged with jig defaults when file exists", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify({ theme: "light" }));
    expect(stateModule.loadSettings()).toEqual({
      theme: "light",
      jigs: DEFAULT_JIG_SETTINGS,
      benches: DEFAULT_BENCH_SETTINGS,
      testBench: DEFAULT_TESTBENCH_SETTINGS,
      github: DEFAULT_GITHUB_SETTINGS,
    });
  });

  it("returns default settings with jig defaults when file contains malformed JSON", () => {
    // Each later read is silent.
    expectConsole("warn", "settings.json is not valid, so it is not used: it does not parse");
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue("not valid json{{{");
    stateModule.loadSettings();
    expect(stateModule.loadSettings()).toEqual({
      theme: "dark",
      jigs: DEFAULT_JIG_SETTINGS,
      benches: DEFAULT_BENCH_SETTINGS,
      testBench: DEFAULT_TESTBENCH_SETTINGS,
      github: DEFAULT_GITHUB_SETTINGS,
    });
  });

  it("HR-TC-034 keeps serving the last settings that parsed when settings.json stops parsing", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify({ theme: "light", benches: { maxGlobal: 4 } }));
    const good = stateModule.loadSettings();

    readFileSync.mockReturnValue("{");
    const served = stateModule.loadSettings();

    expect(served).toEqual(good);
    expect(served.theme).toBe("light");
    expect(served.benches?.maxGlobal).toBe(4);
    // A caller that mutates what it was served does not change the last good copy.
    served.theme = "dark";
    expect(stateModule.loadSettings().theme).toBe("light");
    // The opt-in corruption signal is unchanged.
    expect(() => stateModule.loadSettings({ throwOnCorrupt: true })).toThrow();
  });

  it.each(["[]", '"x"', "1", "true", "null"])(
    "HR-TC-034 keeps serving the last settings that parsed when settings.json holds %s, not an object",
    (text) => {
      existsSync.mockReturnValue(true);
      readFileSync.mockReturnValue(JSON.stringify({ theme: "light", benches: { maxGlobal: 4 } }));
      const good = stateModule.loadSettings();

      readFileSync.mockReturnValue(text);
      expect(stateModule.loadSettings()).toEqual(good);
      expect(() => stateModule.loadSettings({ throwOnCorrupt: true })).toThrow(
        /must hold a JSON object/,
      );

      // The rejected read did not become the last good settings either.
      readFileSync.mockReturnValue("{");
      expect(stateModule.loadSettings()).toEqual(good);
    },
  );

  it("keeps serving the last good settings when a setting has a value that the schema refuses", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify({ theme: "light" }));
    stateModule.loadSettings();

    readFileSync.mockReturnValue(JSON.stringify({ theme: "dark", benches: { maxGlobal: "4" } }));

    expect(stateModule.loadSettings().theme).toBe("light");
    expect(() => stateModule.loadSettings({ throwOnCorrupt: true })).toThrow(/maxGlobal/);
  });

  it("keeps a copy of a settings.json that is not valid when a save replaces it", () => {
    existsSync.mockReturnValue(true);
    const broken = JSON.stringify({ theme: "light", benches: { maxGlobal: "4" } });
    readFileSync.mockReturnValue(broken);

    stateModule.saveSettings({ theme: "dark" });

    expect(writeFileSync.mock.calls.map(([file, data]) => [file, String(data)])).toEqual([
      [expect.stringMatching(/\/settings\.json\.broken-[\dTZ-]+$/), broken],
      ["/mock-home/.roubo/settings.json.tmp", expect.stringContaining('"dark"')],
    ]);
  });

  it("HR-TC-034 serves the built-in defaults for an unparseable settings.json only when no read has parsed yet", () => {
    allowConsole("warn", "settings.json is not valid, so it is not used");
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue("{");
    expect(stateModule.loadSettings().theme).toBe("dark");

    readFileSync.mockReturnValue(JSON.stringify({ theme: "light" }));
    stateModule.loadSettings();
    stateModule.resetLastGoodSettings();
    readFileSync.mockReturnValue("{");
    expect(stateModule.loadSettings().theme).toBe("dark");
  });

  it("HR-TC-034 serves the settings the app last saved, not the last read, when settings.json stops parsing", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify({ theme: "dark", benches: { maxGlobal: 4 } }));
    expect(stateModule.loadSettings().theme).toBe("dark");

    stateModule.saveSettings({
      theme: "light",
      benches: { ...DEFAULT_BENCH_SETTINGS, maxGlobal: 9 },
    });
    readFileSync.mockReturnValue("{");
    const served = stateModule.loadSettings();

    expect(served.theme).toBe("light");
    expect(served.benches?.maxGlobal).toBe(9);
  });

  it("throws on malformed JSON when throwOnCorrupt is set, but stays fail-open by default", () => {
    allowConsole("warn", "settings.json is not valid, so it is not used");
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue("not valid json{{{");
    // Default callers keep the fail-open contract.
    expect(() => stateModule.loadSettings()).not.toThrow();
    // Opt-in callers (the global bench-cap check) can distinguish corruption.
    expect(() => stateModule.loadSettings({ throwOnCorrupt: true })).toThrow();
  });

  it("does not throw on a missing file even when throwOnCorrupt is set (absence is not corruption)", () => {
    existsSync.mockReturnValue(false);
    expect(() => stateModule.loadSettings({ throwOnCorrupt: true })).not.toThrow();
    expect(stateModule.loadSettings({ throwOnCorrupt: true }).benches).toEqual(
      DEFAULT_BENCH_SETTINGS,
    );
  });

  // AP-FR-008 (#1101): app-level agent tool presets are rendered from this read,
  // and the settings PUT falls back to it when a request omits `agentTools`, so
  // dropping the key here both hid every saved preset and erased the file's copy
  // on the next unrelated settings write.
  it("preserves app-level agentTools from file", () => {
    existsSync.mockReturnValue(true);
    const agentTools = [
      { id: "deep-work", name: "Deep work", agent: "default", params: { model: "opus" } },
    ];
    readFileSync.mockReturnValue(JSON.stringify({ theme: "dark", agentTools }));
    expect(stateModule.loadSettings().agentTools).toEqual(agentTools);
  });

  it("omits agentTools entirely when the file declares none", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify({ theme: "dark" }));
    expect(stateModule.loadSettings().agentTools).toBeUndefined();
  });

  it("preserves benches.maxGlobal from file", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(
      JSON.stringify({ theme: "dark", benches: { ...DEFAULT_BENCH_SETTINGS, maxGlobal: 7 } }),
    );
    expect(stateModule.loadSettings().benches?.maxGlobal).toBe(7);
  });

  it("preserves custom jig settings from file", () => {
    existsSync.mockReturnValue(true);
    const customJigs = {
      autoInject: false,
      autoExecute: false,
      defaultJigId: "cleanup",
    };
    readFileSync.mockReturnValue(JSON.stringify({ theme: "light", jigs: customJigs }));
    expect(stateModule.loadSettings()).toEqual({
      theme: "light",
      jigs: customJigs,
      benches: DEFAULT_BENCH_SETTINGS,
      testBench: DEFAULT_TESTBENCH_SETTINGS,
      github: DEFAULT_GITHUB_SETTINGS,
    });
  });

  it("preserves custom bench settings from file", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(
      JSON.stringify({ theme: "dark", benches: { enforceIssueDependencies: true } }),
    );
    expect(stateModule.loadSettings()).toEqual({
      theme: "dark",
      jigs: DEFAULT_JIG_SETTINGS,
      benches: {
        enforceIssueDependencies: true,
        autoStartComponents: false,
      },
      testBench: DEFAULT_TESTBENCH_SETTINGS,
      github: DEFAULT_GITHUB_SETTINGS,
    });
  });

  it("preserves autoStartComponents true from file", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(
      JSON.stringify({
        theme: "dark",
        benches: { autoStartComponents: true },
      }),
    );
    expect(stateModule.loadSettings()).toEqual({
      theme: "dark",
      jigs: DEFAULT_JIG_SETTINGS,
      benches: {
        enforceIssueDependencies: false,
        autoStartComponents: true,
      },
      testBench: DEFAULT_TESTBENCH_SETTINGS,
      github: DEFAULT_GITHUB_SETTINGS,
    });
  });

  it("preserves enforceIssueDependencies true from file", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(
      JSON.stringify({
        theme: "dark",
        benches: { enforceIssueDependencies: true },
      }),
    );
    expect(stateModule.loadSettings()).toEqual({
      theme: "dark",
      jigs: DEFAULT_JIG_SETTINGS,
      benches: {
        enforceIssueDependencies: true,
        autoStartComponents: false,
      },
      testBench: DEFAULT_TESTBENCH_SETTINGS,
      github: DEFAULT_GITHUB_SETTINGS,
    });
  });

  it("defaults testBench when file does not exist", () => {
    existsSync.mockReturnValue(false);
    expect(stateModule.loadSettings().testBench).toEqual(DEFAULT_TESTBENCH_SETTINGS);
  });

  it("defaults testBench when file contains malformed JSON", () => {
    allowConsole("warn", "settings.json is not valid, so it is not used");
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue("not valid json{{{");
    expect(stateModule.loadSettings().testBench).toEqual(DEFAULT_TESTBENCH_SETTINGS);
  });

  it("preserves testBench.enabled true from file", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify({ theme: "dark", testBench: { enabled: true } }));
    expect(stateModule.loadSettings().testBench).toEqual({ enabled: true });
  });

  it("preserves an explicit testBench.enabled false from file (overrides the enabled-by-default)", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify({ theme: "dark", testBench: { enabled: false } }));
    expect(stateModule.loadSettings().testBench).toEqual({ enabled: false });
  });

  it("preserves custom github settings from file", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(
      JSON.stringify({
        theme: "dark",
        github: { issueTypesCacheTtlSeconds: 60 },
      }),
    );
    expect(stateModule.loadSettings()).toEqual({
      theme: "dark",
      jigs: DEFAULT_JIG_SETTINGS,
      benches: DEFAULT_BENCH_SETTINGS,
      testBench: DEFAULT_TESTBENCH_SETTINGS,
      github: { issueTypesCacheTtlSeconds: 60 },
    });
  });

  it("merges partial github settings with defaults", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify({ theme: "dark", github: {} }));
    expect(stateModule.loadSettings()).toEqual({
      theme: "dark",
      jigs: DEFAULT_JIG_SETTINGS,
      benches: DEFAULT_BENCH_SETTINGS,
      testBench: DEFAULT_TESTBENCH_SETTINGS,
      github: DEFAULT_GITHUB_SETTINGS,
    });
  });
});

describe("saveSettings", () => {
  it("calls atomicWrite with JSON", () => {
    const data = { theme: "light" as const };
    stateModule.saveSettings(data);
    expect(writeFileSync).toHaveBeenCalledWith(
      "/mock-home/.roubo/settings.json.tmp",
      Buffer.from(JSON.stringify(data, null, 2)),
      { mode: 0o666, flush: true },
    );
    expect(renameSync).toHaveBeenCalledWith(
      "/mock-home/.roubo/settings.json.tmp",
      "/mock-home/.roubo/settings.json",
    );
  });

  it("carries the legacy agent block across a whole-file rewrite (AP-FR-021, AP-TC-109)", () => {
    // `UserPreferences` no longer models the block, so a naive rewrite would
    // drop it and silently retire the first-run notice on the next unrelated
    // settings save, before the upgrading user ever reached the AI Agents tab.
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(
      JSON.stringify({ theme: "dark", claudeCode: { enableAutoMode: true } }),
    );

    stateModule.saveSettings({ theme: "light" as const });

    const written = JSON.parse(writeFileSync.mock.calls[0][1] as string) as Record<string, unknown>;
    expect(written.theme).toBe("light");
    expect(written.claudeCode).toEqual({ enableAutoMode: true });
    // Close the round trip: point the read stub at what was actually written,
    // so the signal is re-derived from the saved bytes rather than from the
    // pre-save fixture. Without this the assertion below cannot fail.
    readFileSync.mockReturnValue(writeFileSync.mock.calls[0][1] as string);
    expect(stateModule.hasLegacyAgentSettings()).toBe(true);
  });

  it("writes no legacy block when the file never carried one (AP-TC-110)", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify({ theme: "dark" }));

    stateModule.saveSettings({ theme: "light" as const });

    const written = JSON.parse(writeFileSync.mock.calls[0][1] as string) as Record<string, unknown>;
    expect(written).not.toHaveProperty("claudeCode");
  });
});

describe("hasLegacyAgentSettings (AP-FR-021, #1114)", () => {
  it("reports false on a fresh install with no settings file at all (AP-TC-110)", () => {
    existsSync.mockReturnValue(false);
    expect(stateModule.hasLegacyAgentSettings()).toBe(false);
  });

  it("reports false for a settings file that never carried the legacy block (AP-TC-110)", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify({ theme: "dark", jigs: { autoInject: true } }));
    expect(stateModule.hasLegacyAgentSettings()).toBe(false);
  });

  it("reports true when the raw settings file still carries the legacy block", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(
      JSON.stringify({ theme: "dark", claudeCode: { enableAutoMode: true } }),
    );
    expect(stateModule.hasLegacyAgentSettings()).toBe(true);
  });

  it("reports true even for an empty legacy block, since presence is the signal", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify({ theme: "dark", claudeCode: {} }));
    expect(stateModule.hasLegacyAgentSettings()).toBe(true);
  });

  it("reads the RAW file, so loadSettings' defaults merge cannot make it always true", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify({ theme: "dark" }));
    // loadSettings fills defaults in for every block it knows about; the legacy
    // block is not one of them any more, and the raw read must agree.
    expect(stateModule.loadSettings()).not.toHaveProperty("claudeCode");
    expect(stateModule.hasLegacyAgentSettings()).toBe(false);
  });

  it("fails closed on a corrupt settings file rather than guessing 'upgrade'", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue("not valid json{{{");
    expect(stateModule.hasLegacyAgentSettings()).toBe(false);
  });

  it("fails closed when the settings file parses to a non-object", () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue("[]");
    expect(stateModule.hasLegacyAgentSettings()).toBe(false);
  });
});

describe("loadProjects", () => {
  it("returns { projects: [] } when file does not exist", () => {
    existsSync.mockReturnValue(false);
    expect(stateModule.loadProjects()).toEqual({ projects: [] });
  });

  it("gives a record with no settings both worktree toggles on (R4 default)", () => {
    existsSync.mockReturnValue(true);
    const record = { id: "project1", repoPath: "/repos/project1" };
    readFileSync.mockReturnValue(JSON.stringify({ projects: [record] }));
    const settings = { worktreeSource: { branchFromDefault: true, pullLatest: true } };
    expect(stateModule.loadProjects()).toEqual({ projects: [{ ...record, settings }] });
  });

  it("leaves out a record that is not valid, which stays in the file at a write", () => {
    expectConsole("warn", "record 1 of projects.json was left out: repoPath");
    existsSync.mockReturnValue(true);
    const broken = { id: "broken" };
    const project = { id: "project1", repoPath: "/repos/project1" };
    readFileSync.mockReturnValue(JSON.stringify({ projects: [broken, project] }));

    expect(stateModule.loadProjects().projects.map((entry) => entry.id)).toEqual(["project1"]);
    stateModule.removeProject("project1");

    expect(JSON.parse(writeFileSync.mock.calls[0][1] as string)).toEqual({ projects: [broken] });
  });
});

describe("saveProjects", () => {
  it("calls atomicWrite with JSON", () => {
    const data = {
      projects: [{ id: "project1", repoPath: "/repos/project1" }],
    };
    stateModule.saveProjects(data);
    expect(writeFileSync).toHaveBeenCalledWith(
      "/mock-home/.roubo/projects.json.tmp",
      Buffer.from(JSON.stringify(data, null, 2)),
      { mode: 0o666, flush: true },
    );
    expect(renameSync).toHaveBeenCalledWith(
      "/mock-home/.roubo/projects.json.tmp",
      "/mock-home/.roubo/projects.json",
    );
  });
});

describe("loadState", () => {
  it("returns { benches: [] } when file does not exist", () => {
    existsSync.mockReturnValue(false);
    expect(stateModule.loadState()).toEqual({ benches: [] });
  });
});

describe("a state file that a loss of power left empty", () => {
  it.each([
    ["state.json", () => stateModule.loadState()],
    ["projects.json", () => stateModule.loadProjects()],
  ])("stops the read of %s with its name", (file, read) => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue("");
    expect(read).toThrow(`${file} is not valid: invalid JSON: unexpected end of input`);
  });
});

describe("a bench record that is not valid", () => {
  const broken = { id: 2, projectId: "project1", branch: 7 };
  const bench = (id: number) => ({
    id,
    projectId: "project1",
    branch: "main",
    workspacePath: "/w",
    ports: {},
    createdAt: "t1",
  });
  const written = () => JSON.parse(writeFileSync.mock.calls[0][1] as string) as unknown;

  beforeEach(() => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify({ benches: [broken, bench(1)] }));
  });

  it("is left out with one warning, and does not stop the others", () => {
    const warning = "record 1 of state.json was left out: branch";
    // A second warning fails the test.
    expectConsole("warn", warning);
    expect(stateModule.loadState().benches).toEqual([bench(1)]);
    expect(stateModule.loadState().benches).toEqual([bench(1)]);
  });

  it.each([
    ["an update of another bench", () => stateModule.updateBench(bench(1)), [bench(1), broken]],
    ["the removal of another bench", () => stateModule.removeBench("project1", 1), [broken]],
    ["an update of its bench", () => stateModule.updateBench(bench(2)), [bench(1), bench(2)]],
    ["the removal of its bench", () => stateModule.removeBench("project1", 2), [bench(1)]],
  ])("after %s, the file has the right records", (_, write, benches) => {
    allowConsole("warn", "record 1 of state.json was left out");
    write();
    expect(written()).toEqual({ benches });
  });

  describe("at the start", () => {
    const isLeftOut = (id: number) => stateModule.isLeftOutBench({ projectId: "project1", id });
    const put = (...benches: unknown[]) =>
      readFileSync.mockReturnValue(JSON.stringify({ benches }));

    beforeEach(() => {
      allowConsole("warn", "of state.json was left out");
    });

    it("is of a left-out bench, also after its correction, until its record is gone", () => {
      stateModule.loadState();
      expect([isLeftOut(1), isLeftOut(2)]).toEqual([false, true]);

      put(bench(1), bench(2));
      expect(isLeftOut(2)).toBe(true);

      put(bench(1));
      expect(isLeftOut(2)).toBe(false);
    });

    it.each([
      ["a text", "2"],
      ["not there", undefined],
    ])("is of a left-out bench when its number is %s", (_, id) => {
      const record = { ...bench(2), workspacePath: "/w/bench-2-main" };
      put({ ...record, id });
      stateModule.loadState();
      expect([isLeftOut(1), isLeftOut(2)]).toEqual([false, true]);

      put(record);
      expect([isLeftOut(1), isLeftOut(2)]).toEqual([false, true]);
    });

    it("names each left-out bench of a project by its project or by its workspace", () => {
      const workspacePath = `${stateModule.getProjectWorkspacesDir("lantern")}/bench-3-main`;
      const noProject = { ...bench(3), projectId: 7, workspacePath };
      put(broken, noProject);
      stateModule.loadState();
      expect(stateModule.getLeftOutWorkspaces()).toEqual([workspacePath]);
      const names = (id: string) => stateModule.getLeftOutBenchNames(id);
      expect(names("project1")).toEqual(["bench 2"]);
      expect(names("lantern")).toEqual([`bench 3 (${workspacePath})`]);
      expect(names("other")).toEqual([]);
      expect(stateModule.getLeftOutBenchNames("other", "lantern")).toEqual(names("lantern"));

      // A corrected record is one that a removal with force can remove.
      put(bench(2), noProject);
      expect(names("project1")).toEqual([]);
    });

    it("is not of a left-out bench when only a later edit broke it", () => {
      put(bench(1), bench(2));
      stateModule.loadState();

      put(bench(1), broken);
      stateModule.loadState();

      expect(isLeftOut(2)).toBe(false);
    });
  });
});

describe("addProject", () => {
  it("deduplicates by id", () => {
    const existing = { projects: [{ id: "project1", repoPath: "/old" }] };
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify(existing));

    stateModule.addProject({ id: "project1", repoPath: "/new" });

    const written = JSON.parse(writeFileSync.mock.calls[0][1] as string);
    expect(written.projects).toEqual([{ id: "project1", repoPath: "/new" }]);
  });
});

describe("removeProject", () => {
  it("filters out matching project", () => {
    const existing = {
      projects: [
        { id: "project1", repoPath: "/repos/project1" },
        { id: "project2", repoPath: "/repos/project2" },
      ],
    };
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify(existing));

    stateModule.removeProject("project1");

    const written = JSON.parse(writeFileSync.mock.calls[0][1] as string);
    expect(written.projects).toEqual([{ id: "project2", repoPath: "/repos/project2" }]);
  });
});

describe("addBench", () => {
  it("deduplicates by projectId + id", () => {
    const existing = {
      benches: [
        {
          id: 1,
          projectId: "project1",
          branch: "old",
          workspacePath: "/old",
          ports: {},
          createdAt: "old",
        },
      ],
    };
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify(existing));

    stateModule.addBench({
      id: 1,
      projectId: "project1",
      branch: "new",
      workspacePath: "/new",
      ports: {},
      createdAt: "new",
    });

    const written = JSON.parse(writeFileSync.mock.calls[0][1] as string);
    expect(written.benches).toHaveLength(1);
    expect(written.benches[0].branch).toBe("new");
  });
});

describe("known state.json content (HR-FR-013)", () => {
  it("is null until the app reads or writes the file", () => {
    expect(stateModule.getKnownState()).toBeNull();
  });

  it("follows each write of state.json, as a copy the caller cannot change", () => {
    const data = {
      benches: [
        {
          id: 1,
          projectId: "project1",
          branch: "main",
          workspacePath: "/w",
          ports: { backend: 5000 },
          createdAt: "now",
        },
      ],
    };
    stateModule.saveState(data);
    data.benches[0].branch = "changed after the write";

    expect(stateModule.getKnownState()?.benches[0].branch).toBe("main");
    const read = stateModule.getKnownState();
    if (read) read.benches[0].branch = "changed by a reader";
    expect(stateModule.getKnownState()?.benches[0].branch).toBe("main");
  });

  it("takes a remembered read", () => {
    stateModule.rememberState({ benches: [] });
    expect(stateModule.getKnownState()).toEqual({ benches: [] });
  });
});

describe("updateBench", () => {
  it("replaces a present record in place", () => {
    const existing = {
      benches: [
        {
          id: 1,
          projectId: "project1",
          branch: "old",
          workspacePath: "/old",
          ports: {},
          createdAt: "t1",
        },
        {
          id: 2,
          projectId: "project1",
          branch: "sibling",
          workspacePath: "/sibling",
          ports: {},
          createdAt: "t2",
        },
      ],
    };
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify(existing));

    stateModule.updateBench({
      id: 1,
      projectId: "project1",
      branch: "new",
      workspacePath: "/new",
      ports: {},
      createdAt: "t1",
    });

    const written = JSON.parse(writeFileSync.mock.calls[0][1] as string);
    expect(written.benches).toHaveLength(2);
    expect(written.benches[0].branch).toBe("new");
    expect(written.benches[1].branch).toBe("sibling");
  });

  it("writes nothing when no record with that (projectId, id) exists (#1191)", () => {
    // The resurrection bug: a background writer holding a stale Bench reference
    // persists after teardown removed the record. An upserting update re-adds it
    // to state.json, so the unregister guard keeps counting a bench the Benches
    // view no longer renders and the next launch hydrates it back.
    const existing = {
      benches: [
        {
          id: 2,
          projectId: "project1",
          branch: "sibling",
          workspacePath: "/sibling",
          ports: {},
          createdAt: "t2",
        },
      ],
    };
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify(existing));

    stateModule.updateBench({
      id: 1,
      projectId: "project1",
      branch: "cleared",
      workspacePath: "/cleared",
      ports: {},
      createdAt: "t1",
    });

    expect(writeFileSync).not.toHaveBeenCalled();
  });

  it("does not match a same-id bench belonging to another project", () => {
    const existing = {
      benches: [
        {
          id: 1,
          projectId: "project2",
          branch: "other",
          workspacePath: "/other",
          ports: {},
          createdAt: "t1",
        },
      ],
    };
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify(existing));

    stateModule.updateBench({
      id: 1,
      projectId: "project1",
      branch: "cleared",
      workspacePath: "/cleared",
      ports: {},
      createdAt: "t1",
    });

    expect(writeFileSync).not.toHaveBeenCalled();
  });
});

describe("bench lifecycle durability (#1191)", () => {
  // Backs the mocked fs with a single mutable state.json so a whole
  // create -> clear -> late-write -> relaunch sequence runs against the real
  // load/save code rather than one hand-fed snapshot.
  function useInMemoryStateFile() {
    let contents: string | undefined;
    existsSync.mockImplementation((p: string) => String(p).endsWith("state.json"));
    readFileSync.mockImplementation(() => contents ?? JSON.stringify({ benches: [] }));
    writeFileSync.mockImplementation((_p: string, data: string) => {
      contents = data;
    });
    renameSync.mockImplementation(() => {});
  }

  it("keeps a cleared bench gone when a background writer persists after teardown", () => {
    useInMemoryStateFile();

    stateModule.addBench({
      id: 1,
      projectId: "project1",
      branch: "feat/x",
      workspacePath: "/w",
      ports: {},
      createdAt: "t1",
    });
    expect(stateModule.getPersistedBenches("project1")).toHaveLength(1);

    // Teardown drops the record from state.json and the in-memory map.
    stateModule.removeBench("project1", 1);

    // A component-setup tail or a PTY-driven notification still holding the old
    // Bench reference persists afterwards. Before the fix this re-added the
    // record, so the unregister guard kept reporting "1 active bench(es)" while
    // the Benches view showed none, and the next launch hydrated it back.
    stateModule.updateBench({
      id: 1,
      projectId: "project1",
      branch: "feat/x",
      workspacePath: "/w",
      ports: {},
      createdAt: "t1",
      benchSetupComplete: true,
    });

    // What the unregister guard counts, and what initialize() hydrates on the
    // next launch, is this list.
    expect(stateModule.getPersistedBenches("project1")).toEqual([]);
    expect(stateModule.getPersistedBenches()).toEqual([]);
  });
});

describe("removeBench", () => {
  it("filters correctly", () => {
    const existing = {
      benches: [
        {
          id: 1,
          projectId: "project1",
          branch: "a",
          workspacePath: "/a",
          ports: {},
          createdAt: "t1",
        },
        {
          id: 2,
          projectId: "project1",
          branch: "b",
          workspacePath: "/b",
          ports: {},
          createdAt: "t2",
        },
        {
          id: 1,
          projectId: "project2",
          branch: "c",
          workspacePath: "/c",
          ports: {},
          createdAt: "t3",
        },
      ],
    };
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify(existing));

    stateModule.removeBench("project1", 1);

    const written = JSON.parse(writeFileSync.mock.calls[0][1] as string);
    expect(written.benches).toHaveLength(2);
    expect(
      written.benches.map((s: { id: number; projectId: string }) => `${s.projectId}:${s.id}`),
    ).toEqual(["project1:2", "project2:1"]);
  });
});

describe("raw field persistence (TC-045, NFR-004)", () => {
  function containsKey(value: unknown, key: string): boolean {
    if (Array.isArray(value)) {
      return value.some((item) => containsKey(item, key));
    }
    if (value !== null && typeof value === "object") {
      const obj = value as Record<string, unknown>;
      if (Object.prototype.hasOwnProperty.call(obj, key)) return true;
      return Object.values(obj).some((v) => containsKey(v, key));
    }
    return false;
  }

  it("persists assignedIssue.raw while the bench is active", () => {
    existsSync.mockReturnValue(false);

    stateModule.addBench({
      id: 1,
      projectId: "project1",
      branch: "feat/x",
      workspacePath: "/w",
      ports: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      assignedIssue: {
        number: 42,
        integrationId: "github-com",
        externalId: "42",
        title: "demo",
        raw: { etag: "abc", upstreamId: "ext-123" },
      },
    });

    const written = JSON.parse(writeFileSync.mock.calls[0][1] as string);
    expect(written.benches).toHaveLength(1);
    expect(written.benches[0].assignedIssue.raw).toEqual({
      etag: "abc",
      upstreamId: "ext-123",
    });
  });

  it("strips raw from state.json when the bench is cleared", () => {
    const existing = {
      benches: [
        {
          id: 1,
          projectId: "project1",
          branch: "feat/x",
          workspacePath: "/w",
          ports: {},
          createdAt: "2026-01-01T00:00:00.000Z",
          assignedIssue: {
            number: 42,
            integrationId: "github-com",
            externalId: "42",
            title: "demo",
            raw: { etag: "abc", upstreamId: "ext-123" },
          },
        },
      ],
    };
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify(existing));

    stateModule.removeBench("project1", 1);

    const written = JSON.parse(writeFileSync.mock.calls[0][1] as string);
    expect(written.benches).toHaveLength(0);
    expect(containsKey(written, "raw")).toBe(false);
  });

  it("leaves raw on sibling benches untouched when an unrelated bench is cleared", () => {
    const existing = {
      benches: [
        {
          id: 1,
          projectId: "project1",
          branch: "to-clear",
          workspacePath: "/a",
          ports: {},
          createdAt: "t1",
          assignedIssue: {
            number: 1,
            integrationId: "github-com",
            externalId: "1",
            title: "one",
            raw: { etag: "one" },
          },
        },
        {
          id: 2,
          projectId: "project1",
          branch: "stay",
          workspacePath: "/b",
          ports: {},
          createdAt: "t2",
          assignedIssue: {
            number: 2,
            integrationId: "github-com",
            externalId: "2",
            title: "two",
            raw: { etag: "two" },
          },
        },
      ],
    };
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify(existing));

    stateModule.removeBench("project1", 1);

    const written = JSON.parse(writeFileSync.mock.calls[0][1] as string);
    expect(written.benches).toHaveLength(1);
    expect(written.benches[0].id).toBe(2);
    expect(written.benches[0].assignedIssue.raw).toEqual({ etag: "two" });
  });
});

describe("getProjectPermissions", () => {
  const fail = (code: string): never => {
    throw Object.assign(new Error(code), { code });
  };

  it("returns empty allow/deny when file does not exist", () => {
    readFileSync.mockImplementation(() => fail("ENOENT"));
    expect(stateModule.getProjectPermissions("project1")).toEqual({
      allow: [],
      deny: [],
      ask: [],
    });
  });

  it("returns allow and deny arrays when file exists", () => {
    readFileSync.mockReturnValue(
      JSON.stringify({
        allow: ["tool:Bash", "tool:Read"],
        deny: ["Bash(rm:*)"],
      }),
    );
    expect(stateModule.getProjectPermissions("project1")).toEqual({
      allow: ["tool:Bash", "tool:Read"],
      deny: ["Bash(rm:*)"],
      ask: [],
    });
  });

  it("defaults deny to [] when file has no deny key (legacy file)", () => {
    readFileSync.mockReturnValue(JSON.stringify({ allow: ["tool:Bash"] }));
    expect(stateModule.getProjectPermissions("project1")).toEqual({
      allow: ["tool:Bash"],
      deny: [],
      ask: [],
    });
  });

  it("defaults ask to [] when file has no ask key (legacy file)", () => {
    readFileSync.mockReturnValue(JSON.stringify({ allow: ["tool:Bash"], deny: [] }));
    expect(stateModule.getProjectPermissions("project1")).toEqual({
      allow: ["tool:Bash"],
      deny: [],
      ask: [],
    });
  });

  it("reads from the correct per-project file path", () => {
    readFileSync.mockImplementation(() => fail("ENOENT"));
    stateModule.getProjectPermissions("my-project");
    expect(readFileSync).toHaveBeenCalledWith(
      "/mock-home/.roubo/permissions/my-project.json",
      "utf-8",
    );
  });

  it.each([
    ["holds malformed JSON", () => "not valid json{{{", "it is not valid JSON"],
    ["holds a deny that is no list", () => '{ "deny": "Bash(rm:*)" }', "deny: "],
    ["cannot be read", () => fail("EACCES"), "it cannot be read (EACCES)"],
  ])("throws, with the file and the reason, when the file %s", (_, read, reason) => {
    readFileSync.mockImplementation(read);
    expect(() => stateModule.getProjectPermissions("project1")).toThrow(
      `/mock-home/.roubo/permissions/project1.json cannot be used: ${reason}`,
    );
  });

  it("returns empty allow/deny when file exists but has no permission keys", () => {
    readFileSync.mockReturnValue(JSON.stringify({}));
    expect(stateModule.getProjectPermissions("project1")).toEqual({
      allow: [],
      deny: [],
      ask: [],
    });
  });

  it("throws on path traversal attempt", () => {
    expect(() => stateModule.getProjectPermissions("../../etc/passwd")).toThrow(
      "Invalid projectId",
    );
  });
});

describe("setProjectPermissions", () => {
  it("creates permissions directory and writes file atomically", () => {
    stateModule.setProjectPermissions("project1", {
      allow: ["tool:Bash"],
      deny: [],
    });
    expect(mkdirSync).toHaveBeenCalledWith("/mock-home/.roubo/permissions", {
      recursive: true,
    });
    expect(writeFileSync).toHaveBeenCalledWith(
      "/mock-home/.roubo/permissions/project1.json.tmp",
      Buffer.from(JSON.stringify({ allow: ["tool:Bash"], deny: [] }, null, 2)),
      { mode: 0o666, flush: true },
    );
    expect(renameSync).toHaveBeenCalledWith(
      "/mock-home/.roubo/permissions/project1.json.tmp",
      "/mock-home/.roubo/permissions/project1.json",
    );
  });

  it("persists deny rules", () => {
    stateModule.setProjectPermissions("project1", {
      allow: [],
      deny: ["Bash(rm:*)"],
    });
    const written = JSON.parse(writeFileSync.mock.calls[0][1] as string);
    expect(written).toEqual({ allow: [], deny: ["Bash(rm:*)"] });
  });

  it("throws on path traversal attempt", () => {
    expect(() =>
      stateModule.setProjectPermissions("../../etc/passwd", {
        allow: [],
        deny: [],
      }),
    ).toThrow("Invalid projectId");
  });

  it("is idempotent: second write succeeds with same content", () => {
    stateModule.setProjectPermissions("project1", {
      allow: ["tool:Bash"],
      deny: [],
    });
    stateModule.setProjectPermissions("project1", {
      allow: ["tool:Bash"],
      deny: [],
    });
    expect(writeFileSync).toHaveBeenCalledTimes(2);
    const [firstWrite, secondWrite] = writeFileSync.mock.calls.map(([, data]) => String(data));
    expect(firstWrite).toBe(secondWrite);
  });

  it("writes empty arrays when permissions are empty", () => {
    stateModule.setProjectPermissions("project1", { allow: [], deny: [] });
    const written = JSON.parse(writeFileSync.mock.calls[0][1] as string);
    expect(written).toEqual({ allow: [], deny: [] });
  });
});

describe("getPersistedBenches", () => {
  it("returns all benches when no projectId filter", () => {
    const existing = {
      benches: [
        {
          id: 1,
          projectId: "project1",
          branch: "a",
          workspacePath: "/a",
          ports: {},
          createdAt: "t1",
        },
        {
          id: 1,
          projectId: "project2",
          branch: "b",
          workspacePath: "/b",
          ports: {},
          createdAt: "t2",
        },
      ],
    };
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify(existing));

    expect(stateModule.getPersistedBenches()).toHaveLength(2);
  });

  it("filters by projectId when provided", () => {
    const existing = {
      benches: [
        {
          id: 1,
          projectId: "project1",
          branch: "a",
          workspacePath: "/a",
          ports: {},
          createdAt: "t1",
        },
        {
          id: 1,
          projectId: "project2",
          branch: "b",
          workspacePath: "/b",
          ports: {},
          createdAt: "t2",
        },
      ],
    };
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify(existing));

    const result = stateModule.getPersistedBenches("project1");
    expect(result).toHaveLength(1);
    expect(result[0].projectId).toBe("project1");
  });
});

describe("toPersistedBench", () => {
  it("extracts only the persisted fields from a Bench, dropping runtime-only fields", () => {
    const bench = {
      id: 3,
      projectId: "proj-1",
      branch: "feat/my-branch",
      workspacePath: "/workspace",
      status: "idle" as const,
      ports: { frontend: 3000 },
      components: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      error: undefined,
      provisioningSteps: [],
      teardownSteps: [],
      assignedContainers: undefined,
      assignedIssue: undefined,
      notifications: [],
      baseBranch: "main",
      baseCommit: "abc1234",
    };
    const persisted = stateModule.toPersistedBench(bench);
    expect(persisted).toEqual({
      id: 3,
      projectId: "proj-1",
      branch: "feat/my-branch",
      workspacePath: "/workspace",
      ports: { frontend: 3000 },
      createdAt: "2026-01-01T00:00:00.000Z",
      assignedContainers: undefined,
      assignedIssue: undefined,
      notifications: [],
      baseBranch: "main",
      baseCommit: "abc1234",
      componentSetupState: {},
    });
    // Runtime-only fields must not be present on the returned object
    const keys = Object.keys(persisted);
    expect(keys).not.toContain("status");
    expect(keys).not.toContain("components");
    expect(keys).not.toContain("provisioningSteps");
    expect(keys).not.toContain("teardownSteps");
  });

  it("derives componentSetupState from each component's setupComplete flag", () => {
    const persisted = stateModule.toPersistedBench({
      id: 1,
      projectId: "p",
      branch: "b",
      workspacePath: "/w",
      status: "idle",
      ports: {},
      components: {
        db: { name: "db", status: "stopped", setupComplete: true },
        web: { name: "web", status: "stopped", setupComplete: false },
      },
      createdAt: "2026-01-01T00:00:00.000Z",
      provisioningSteps: [],
      teardownSteps: [],
      notifications: [],
    });
    expect(persisted.componentSetupState).toEqual({ db: true, web: false });
  });

  it("derives componentUrls from the components that reported one (#1206)", () => {
    const persisted = stateModule.toPersistedBench({
      id: 1,
      projectId: "p",
      branch: "b",
      workspacePath: "/w",
      status: "idle",
      ports: {},
      components: {
        db: { name: "db", status: "stopped", setupComplete: true },
        deploy: {
          name: "deploy",
          status: "completed",
          setupComplete: true,
          url: "https://example.test/sheet",
        },
      },
      createdAt: "2026-01-01T00:00:00.000Z",
      provisioningSteps: [],
      teardownSteps: [],
      notifications: [],
    });
    expect(persisted.componentUrls).toEqual({ deploy: "https://example.test/sheet" });
  });

  it("round-trips componentSetupState through addBench → saveState", () => {
    existsSync.mockReturnValue(false);
    stateModule.addBench({
      id: 7,
      projectId: "project1",
      branch: "main",
      workspacePath: "/workspace",
      ports: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      componentSetupState: { backend: false, db: true },
    });
    const written = JSON.parse(writeFileSync.mock.calls[0][1] as string);
    expect(written.benches[0].componentSetupState).toEqual({ backend: false, db: true });
  });

  it("carries benchSetupComplete onto the persisted bench (#997)", () => {
    const makeBench = (benchSetupComplete?: boolean) => ({
      id: 8,
      projectId: "p",
      branch: "b",
      workspacePath: "/w",
      status: "idle" as const,
      ports: {},
      components: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      provisioningSteps: [],
      teardownSteps: [],
      notifications: [],
      benchSetupComplete,
    });
    expect(stateModule.toPersistedBench(makeBench(true)).benchSetupComplete).toBe(true);
    // false must survive as false, not collapse to undefined: a legacy record
    // (absent flag) migrates to complete, so a bench still awaiting setup has
    // to persist the difference.
    expect(stateModule.toPersistedBench(makeBench(false)).benchSetupComplete).toBe(false);
    expect(stateModule.toPersistedBench(makeBench()).benchSetupComplete).toBeUndefined();
  });

  it("carries variant and focusedSpecPath onto the persisted bench", () => {
    const persisted = stateModule.toPersistedBench({
      id: 4,
      projectId: "proj-tb",
      branch: "testbench/spec-x",
      workspacePath: "/workspace/tb",
      status: "idle",
      ports: {},
      components: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      provisioningSteps: [],
      teardownSteps: [],
      notifications: [],
      variant: "testbench",
      focusedSpecPath: "/abs/path/to/spec.md",
    });
    expect(persisted.variant).toBe("testbench");
    expect(persisted.focusedSpecPath).toBe("/abs/path/to/spec.md");
  });

  it("leaves variant and focusedSpecPath undefined for a normal bench", () => {
    const persisted = stateModule.toPersistedBench({
      id: 5,
      projectId: "proj-normal",
      branch: "main",
      workspacePath: "/workspace/n",
      status: "idle",
      ports: {},
      components: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      provisioningSteps: [],
      teardownSteps: [],
      notifications: [],
    });
    expect(persisted.variant).toBeUndefined();
    expect(persisted.focusedSpecPath).toBeUndefined();
  });

  it("round-trips variant and focusedSpecPath through addBench → saveState", () => {
    existsSync.mockReturnValue(false);
    stateModule.addBench({
      id: 9,
      projectId: "project1",
      branch: "testbench/spec-y",
      workspacePath: "/workspace",
      ports: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      variant: "testbench",
      focusedSpecPath: "/abs/spec-y.md",
    });
    const written = JSON.parse(writeFileSync.mock.calls[0][1] as string);
    expect(written.benches[0].variant).toBe("testbench");
    expect(written.benches[0].focusedSpecPath).toBe("/abs/spec-y.md");
  });

  it("loads a legacy PersistedBench (no componentSetupState) without error", () => {
    const legacy = {
      benches: [
        {
          id: 1,
          projectId: "project1",
          branch: "main",
          workspacePath: "/workspace",
          ports: {},
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify(legacy));

    const state = stateModule.loadState();
    expect(state.benches).toHaveLength(1);
    expect(state.benches[0].componentSetupState).toBeUndefined();
  });
});
