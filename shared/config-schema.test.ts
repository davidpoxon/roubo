import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import * as YAML from "yaml";
import { z } from "zod";
import { PROJECT_REPO_FORMS } from "./project-repo";
import {
  RouboConfigSchema,
  BenchesConfigSchema,
  ProjectConfigSchema,
  IntegrationOverrideSchema,
  SourceEntrySchema,
  MarketplaceDeclarationSchema,
  zodIssuesToValidationErrors,
  zodIssuesToFieldMap,
  type RouboConfig,
} from "./config-schema.js";
import { jsonSchemaKeyDiff } from "./test/json-schema-agreement.js";

function makeConfig(overrides?: Partial<RouboConfig>): RouboConfig {
  return {
    project: {
      name: "test-project",
      displayName: "Test Project",
      repo: "org/test-project",
    },
    layout: { type: "single-repo" },
    components: {
      backend: { plugin: { id: "process" }, config: { command: "dotnet run" } },
    },
    ports: { backend: { base: 5000 } },
    benches: { max: 5 },
    ...overrides,
  };
}

describe("RouboConfigSchema: valid configs", () => {
  it("accepts a minimal valid config", () => {
    expect(RouboConfigSchema.safeParse(makeConfig()).success).toBe(true);
  });

  it("accepts a config with all optional fields", () => {
    const config = makeConfig({
      tools: [
        {
          type: "browser",
          name: "App",
          icon: "globe",
          url: "http://localhost:3000",
        },
      ],
      jigs: { defaultJig: "my-jig" },
      users: [{ name: "Admin", properties: { email: "admin@example.com" } }],
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(true);
  });

  it("accepts a component binding with an empty config block (config defaults to {})", () => {
    const config = makeConfig({ components: { db: { plugin: { id: "database" } } } });
    const result = RouboConfigSchema.safeParse(config);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.components.db.config).toEqual({});
  });

  it("accepts a binding that carries a plugin source", () => {
    const config = makeConfig({
      components: {
        db: {
          plugin: { id: "database", source: "git@github.com:acme/roubo-db-plugin.git" },
          config: { image: "postgres:16" },
        },
      },
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(true);
  });

  it("accepts multiple component bindings and ports", () => {
    const config = makeConfig({
      components: {
        frontend: { plugin: { id: "process" }, config: { command: "npm start" } },
        backend: { plugin: { id: "process" }, config: { command: "dotnet run" } },
        db: {
          plugin: { id: "database" },
          config: { composeFile: "docker-compose.yml", service: "db" },
        },
      },
      ports: { frontend: { base: 3000 }, backend: { base: 5000, https: true } },
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(true);
  });
});

describe("RouboConfigSchema: required fields", () => {
  it("rejects missing project", () => {
    const result = RouboConfigSchema.safeParse({
      ...makeConfig(),
      project: undefined,
    });
    expect(result.success).toBe(false);
  });

  it("rejects missing layout", () => {
    const result = RouboConfigSchema.safeParse({
      ...makeConfig(),
      layout: undefined,
    });
    expect(result.success).toBe(false);
  });

  it("accepts missing components and defaults to {}", () => {
    const result = RouboConfigSchema.safeParse({
      ...makeConfig(),
      components: undefined,
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.components).toEqual({});
  });

  it("accepts missing ports and defaults to {}", () => {
    const result = RouboConfigSchema.safeParse({
      ...makeConfig(),
      ports: undefined,
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.ports).toEqual({});
  });

  it("rejects missing benches", () => {
    const result = RouboConfigSchema.safeParse({
      ...makeConfig(),
      benches: undefined,
    });
    expect(result.success).toBe(false);
  });

  it("rejects unknown top-level keys", () => {
    const result = RouboConfigSchema.safeParse({
      ...makeConfig(),
      unknownField: "value",
    });
    expect(result.success).toBe(false);
  });
});

describe("project.name", () => {
  it("accepts lowercase letters and numbers", () => {
    expect(
      ProjectConfigSchema.safeParse({
        ...makeConfig().project,
        name: "my-app-123",
      }).success,
    ).toBe(true);
  });

  it("rejects uppercase letters", () => {
    expect(ProjectConfigSchema.safeParse({ ...makeConfig().project, name: "MyApp" }).success).toBe(
      false,
    );
  });

  it("rejects spaces", () => {
    expect(ProjectConfigSchema.safeParse({ ...makeConfig().project, name: "my app" }).success).toBe(
      false,
    );
  });

  it("rejects underscores", () => {
    expect(ProjectConfigSchema.safeParse({ ...makeConfig().project, name: "my_app" }).success).toBe(
      false,
    );
  });

  it("error path is project.name", () => {
    const result = RouboConfigSchema.safeParse({
      ...makeConfig(),
      project: { ...makeConfig().project, name: "BAD" },
    });
    expect(result.success).toBe(false);
    if (result.success) return;
    const paths = result.error.issues.map((i) => i.path.join("."));
    expect(paths).toContain("project.name");
  });
});

describe("benches.max", () => {
  it("accepts 1", () => {
    expect(RouboConfigSchema.safeParse(makeConfig({ benches: { max: 1 } })).success).toBe(true);
  });

  it("accepts 99", () => {
    expect(RouboConfigSchema.safeParse(makeConfig({ benches: { max: 99 } })).success).toBe(true);
  });

  it("rejects 0", () => {
    expect(RouboConfigSchema.safeParse(makeConfig({ benches: { max: 0 } })).success).toBe(false);
  });

  it("rejects 100", () => {
    expect(RouboConfigSchema.safeParse(makeConfig({ benches: { max: 100 } })).success).toBe(false);
  });

  it("rejects non-integer", () => {
    expect(RouboConfigSchema.safeParse(makeConfig({ benches: { max: 1.5 } })).success).toBe(false);
  });
});

describe("benches.shell (#1218)", () => {
  it("accepts an omitted shell", () => {
    expect(
      RouboConfigSchema.safeParse(makeConfig({ benches: { max: 5, setup: "npm ci" } })).success,
    ).toBe(true);
  });

  it("accepts a boolean shell", () => {
    expect(
      RouboConfigSchema.safeParse(makeConfig({ benches: { max: 5, setup: "npm ci", shell: true } }))
        .success,
    ).toBe(true);
  });

  it("accepts a string shell invocation", () => {
    expect(
      RouboConfigSchema.safeParse(
        makeConfig({ benches: { max: 5, setup: "nvm use && npm ci", shell: "zsh -i" } }),
      ).success,
    ).toBe(true);
  });

  it("rejects an empty string shell", () => {
    expect(
      RouboConfigSchema.safeParse(makeConfig({ benches: { max: 5, setup: "npm ci", shell: "" } }))
        .success,
    ).toBe(false);
  });

  it("rejects a numeric shell", () => {
    expect(
      RouboConfigSchema.safeParse(makeConfig({ benches: { max: 5, setup: "npm ci", shell: 1 } }))
        .success,
    ).toBe(false);
  });
});

describe("ports.base", () => {
  it("accepts 1", () => {
    expect(RouboConfigSchema.safeParse(makeConfig({ ports: { web: { base: 1 } } })).success).toBe(
      true,
    );
  });

  it("accepts 65535", () => {
    expect(
      RouboConfigSchema.safeParse(makeConfig({ ports: { web: { base: 65535 } } })).success,
    ).toBe(true);
  });

  it("rejects 0", () => {
    expect(RouboConfigSchema.safeParse(makeConfig({ ports: { web: { base: 0 } } })).success).toBe(
      false,
    );
  });

  it("rejects 65536", () => {
    expect(
      RouboConfigSchema.safeParse(makeConfig({ ports: { web: { base: 65536 } } })).success,
    ).toBe(false);
  });
});

describe("components map", () => {
  it("accepts empty components", () => {
    expect(RouboConfigSchema.safeParse(makeConfig({ components: {} })).success).toBe(true);
  });

  it("accepts empty ports", () => {
    expect(RouboConfigSchema.safeParse(makeConfig({ ports: {} })).success).toBe(true);
  });

  it("rejects a component binding without a plugin reference", () => {
    const result = RouboConfigSchema.safeParse(
      makeConfig({
        components: {
          api: { config: { command: "npm start" } } as unknown as {
            plugin: { id: string };
            config: Record<string, unknown>;
          },
        },
      }),
    );
    expect(result.success).toBe(false);
    if (result.success) return;
    const paths = result.error.issues.map((i) => i.path.join("."));
    expect(paths.some((p) => p.includes("plugin"))).toBe(true);
  });

  it("rejects a plugin reference without an id", () => {
    const result = RouboConfigSchema.safeParse(
      makeConfig({
        components: {
          api: { plugin: {} as unknown as { id: string }, config: {} },
        },
      }),
    );
    expect(result.success).toBe(false);
    if (result.success) return;
    const paths = result.error.issues.map((i) => i.path.join("."));
    expect(paths.some((p) => p.includes("plugin.id"))).toBe(true);
  });

  it("rejects the removed two-value type enum on a component (no longer in the schema)", () => {
    const result = RouboConfigSchema.safeParse(
      makeConfig({
        components: {
          api: {
            plugin: { id: "process" },
            config: { command: "npm start" },
            type: "process",
          } as unknown as { plugin: { id: string }; config: Record<string, unknown> },
        },
      }),
    );
    expect(result.success).toBe(false);
  });

  it("rejects unknown keys at the binding level (strict)", () => {
    const result = RouboConfigSchema.safeParse(
      makeConfig({
        components: {
          api: {
            plugin: { id: "process" },
            config: { command: "npm start" },
            bogus: true,
          } as unknown as { plugin: { id: string }; config: Record<string, unknown> },
        },
      }),
    );
    expect(result.success).toBe(false);
  });

  it("preserves dependsOn at the binding level", () => {
    const config = makeConfig({
      components: {
        db: { plugin: { id: "database" }, config: {} },
        api: {
          plugin: { id: "process" },
          config: { command: "npm start" },
          dependsOn: ["db"],
        },
      },
    });
    const result = RouboConfigSchema.safeParse(config);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.components.api.dependsOn).toEqual(["db"]);
  });
});

// #651 (CP-FR-010): the component-to-plugin binding shape the
// ComponentPluginRegistry reads. With #652 the binding is the ONLY component
// shape: a component binds to a plugin (`plugin: { id, source? }`); the legacy
// `type` enum is gone, so a component with no plugin reference is rejected.
describe("component plugin binding (#651)", () => {
  it("accepts a component bound to a plugin", () => {
    const config = makeConfig({
      components: { db: { plugin: { id: "postgres-component" } } },
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(true);
  });

  it("accepts a plugin binding with an optional source", () => {
    const config = makeConfig({
      components: {
        db: { plugin: { id: "postgres-component", source: "github.com/acme/db" } },
      },
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(true);
  });

  it("rejects a component with no plugin reference", () => {
    const result = RouboConfigSchema.safeParse(makeConfig({ components: { db: {} as never } }));
    expect(result.success).toBe(false);
  });

  it("rejects a plugin binding missing the id", () => {
    const result = RouboConfigSchema.safeParse(
      makeConfig({ components: { db: { plugin: {} as never } } }),
    );
    expect(result.success).toBe(false);
  });
});

describe("layout submodule reserved key", () => {
  it('rejects "." as a submodule key', () => {
    const config = makeConfig({
      layout: {
        type: "meta-repo",
        submodules: {
          ".": "git@github.com:org/root.git",
          "sub-a": "git@github.com:org/sub.git",
        },
      },
    });
    const result = RouboConfigSchema.safeParse(config);
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(
      result.error.issues.some((i) => i.message.includes('"."') && i.message.includes("reserved")),
    ).toBe(true);
  });

  it('accepts submodule keys starting with "." but not exactly "."', () => {
    const config = makeConfig({
      layout: {
        type: "meta-repo",
        submodules: {
          ".hidden": "git@github.com:org/h.git",
          "..": "git@github.com:org/dd.git",
        },
      },
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(true);
  });
});

describe("agent tools", () => {
  type ToolEntry = ReturnType<typeof makeConfig>["tools"][0];

  it("accepts an agent tool bound to the default agent", () => {
    const config = makeConfig({
      tools: [
        {
          type: "agent",
          name: "Repo triage",
          agent: "default",
          params: { mode: "plan" },
          jig: "__inherit__",
        } as unknown as ToolEntry,
      ],
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(true);
  });

  it("accepts an agent tool bound to a named plugin, with no icon", () => {
    const config = makeConfig({
      tools: [{ type: "agent", name: "Deep work", agent: "claude-code" } as unknown as ToolEntry],
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(true);
  });

  it("rejects an agent tool with no agent binding", () => {
    const config = makeConfig({
      tools: [{ type: "agent", name: "Repo triage" } as unknown as ToolEntry],
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(false);
  });

  it("rejects an agent tool carrying browser or shell fields", () => {
    const config = makeConfig({
      tools: [
        {
          type: "agent",
          name: "Repo triage",
          agent: "default",
          command: "bash",
        } as unknown as ToolEntry,
      ],
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(false);
  });

  it("rejects a browser tool carrying agent fields", () => {
    const config = makeConfig({
      tools: [
        {
          type: "browser",
          name: "App",
          icon: "globe",
          url: "http://localhost",
          agent: "claude-code",
        } as unknown as ToolEntry,
      ],
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(false);
  });

  it("still requires an icon on browser and shell tools", () => {
    const config = makeConfig({
      tools: [{ type: "shell", name: "Shell", command: "bash" } as unknown as ToolEntry],
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(false);
  });
});

describe("tools", () => {
  it("rejects a shell tool with login", () => {
    const config = makeConfig({
      tools: [
        {
          type: "shell",
          name: "Shell",
          icon: "terminal",
          command: "bash",
          login: { steps: [{ selector: "input", action: "click" }] },
        } as unknown as ReturnType<typeof makeConfig>["tools"][0],
      ],
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(false);
  });

  it("accepts a browser tool with login", () => {
    const config = makeConfig({
      tools: [
        {
          type: "browser",
          name: "App",
          icon: "globe",
          url: "http://localhost",
          login: {
            steps: [{ selector: "input", action: "fill", value: "{{user.email}}" }],
          },
        },
      ],
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(true);
  });

  it("rejects a fill step without a value", () => {
    const config = makeConfig({
      tools: [
        {
          type: "browser",
          name: "App",
          icon: "globe",
          login: {
            steps: [{ selector: "input[name=email]", action: "fill" as const }],
          },
        },
      ],
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(false);
  });

  it("rejects a fill step with an empty value", () => {
    const config = makeConfig({
      tools: [
        {
          type: "browser",
          name: "App",
          icon: "globe",
          login: {
            steps: [{ selector: "input", action: "fill" as const, value: "" }],
          },
        },
      ],
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(false);
  });

  it("accepts a click step without value", () => {
    const config = makeConfig({
      tools: [
        {
          type: "browser",
          name: "App",
          icon: "globe",
          login: { steps: [{ selector: "button", action: "click" as const }] },
        },
      ],
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(true);
  });

  it("rejects login with empty steps array", () => {
    const config = makeConfig({
      tools: [
        {
          type: "browser",
          name: "App",
          icon: "globe",
          login: { steps: [] } as unknown as {
            steps: [{ selector: string; action: "click" }];
          },
        },
      ],
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(false);
  });

  it("rejects a step with extra fields", () => {
    const config = makeConfig({
      tools: [
        {
          type: "browser",
          name: "App",
          icon: "globe",
          login: {
            steps: [
              {
                selector: "input",
                action: "click" as const,
                extra: "field",
              } as unknown as { selector: string; action: "click" },
            ],
          },
        },
      ],
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(false);
  });
});

describe("users", () => {
  it("accepts a config with users", () => {
    const config = makeConfig({
      users: [{ name: "Admin", properties: { email: "admin@example.com" } }],
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(true);
  });

  it("accepts empty users array", () => {
    expect(RouboConfigSchema.safeParse(makeConfig({ users: [] })).success).toBe(true);
  });

  it("rejects duplicate users", () => {
    const user = { name: "Alice", properties: { email: "alice@example.com" } };
    expect(RouboConfigSchema.safeParse(makeConfig({ users: [user, user] })).success).toBe(false);
  });

  it("rejects duplicate users even when property key order differs", () => {
    const u1 = { name: "Alice", properties: { a: "1", b: "2" } };
    const u2 = { name: "Alice", properties: { b: "2", a: "1" } };
    expect(RouboConfigSchema.safeParse(makeConfig({ users: [u1, u2] })).success).toBe(false);
  });

  it("allows users with same name but different properties", () => {
    const u1 = { name: "Alice", properties: { role: "admin" } };
    const u2 = { name: "Alice", properties: { role: "viewer" } };
    expect(RouboConfigSchema.safeParse(makeConfig({ users: [u1, u2] })).success).toBe(true);
  });

  it("rejects a user with empty name", () => {
    const config = makeConfig({
      users: [{ name: "", properties: { email: "a@b.com" } }],
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(false);
  });

  it("rejects a user with extra fields", () => {
    const config = makeConfig({
      users: [
        { name: "Test", properties: {}, extra: "field" } as unknown as {
          name: string;
          properties: Record<string, string>;
        },
      ],
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(false);
  });
});

describe("integration block", () => {
  it("accepts a config without an integration block (backward compatibility)", () => {
    expect(RouboConfigSchema.safeParse(makeConfig()).success).toBe(true);
  });

  it("accepts an empty integration block (all fields optional)", () => {
    expect(RouboConfigSchema.safeParse(makeConfig({ integration: {} })).success).toBe(true);
  });

  it("accepts an integration block with only plugin", () => {
    const config = makeConfig({ integration: { plugin: "github-com" } });
    expect(RouboConfigSchema.safeParse(config).success).toBe(true);
  });

  it("accepts an integration block with plugin, instance, sources, and pluginSource", () => {
    const config = makeConfig({
      integration: {
        plugin: "jira-self-hosted",
        instance: "https://jira.acme.com",
        sources: { boards: [12], repos: ["owner/repo"] },
        pluginSource: "git@github.com:acme/roubo-jira-plugin.git",
      },
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(true);
  });

  it("accepts numeric-only and string-only source arrays", () => {
    const config = makeConfig({
      integration: { sources: { boards: [12, 34], repos: ["a/b", "c/d"] } },
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(true);
  });

  it("rejects unknown fields inside the integration block", () => {
    const result = RouboConfigSchema.safeParse({
      ...makeConfig(),
      integration: { plugin: "jira-self-hosted", bogus_field: true },
    });
    expect(result.success).toBe(false);
    if (result.success) return;
    const paths = result.error.issues.map((i) => i.path.join("."));
    expect(paths.some((p) => p.includes("bogus_field") || p.startsWith("integration"))).toBe(true);
  });

  it("rejects a non-array value inside sources", () => {
    const result = RouboConfigSchema.safeParse({
      ...makeConfig(),
      integration: { sources: { boards: "not-an-array" } },
    });
    expect(result.success).toBe(false);
  });
});

describe("SourceEntrySchema per-source alert booleans (IP-FR-074, IP-TC-135)", () => {
  it("accepts an object entry with all three booleans set to true", () => {
    const result = SourceEntrySchema.safeParse({
      externalId: "owner/repo",
      includeCodeQLAlerts: true,
      includeSecretScanningAlerts: true,
      includeDependabotAlerts: true,
    });
    expect(result.success).toBe(true);
  });

  it("accepts an object entry with all three booleans set to false", () => {
    const result = SourceEntrySchema.safeParse({
      externalId: "owner/repo",
      includeCodeQLAlerts: false,
      includeSecretScanningAlerts: false,
      includeDependabotAlerts: false,
    });
    expect(result.success).toBe(true);
  });

  it("accepts an object entry omitting all three booleans (all optional)", () => {
    const result = SourceEntrySchema.safeParse({ externalId: "owner/repo" });
    expect(result.success).toBe(true);
  });

  it("accepts an object entry with only one boolean set", () => {
    const result = SourceEntrySchema.safeParse({
      externalId: "owner/repo",
      includeDependabotAlerts: true,
    });
    expect(result.success).toBe(true);
  });

  it("rejects a non-boolean includeCodeQLAlerts", () => {
    const result = SourceEntrySchema.safeParse({
      externalId: "owner/repo",
      includeCodeQLAlerts: "yes",
    });
    expect(result.success).toBe(false);
  });

  it("rejects a non-boolean includeSecretScanningAlerts", () => {
    const result = SourceEntrySchema.safeParse({
      externalId: "owner/repo",
      includeSecretScanningAlerts: 1,
    });
    expect(result.success).toBe(false);
  });

  it("rejects a non-boolean includeDependabotAlerts", () => {
    const result = SourceEntrySchema.safeParse({
      externalId: "owner/repo",
      includeDependabotAlerts: null,
    });
    expect(result.success).toBe(false);
  });

  it("preserves the booleans alongside excludedStatuses on a single entry", () => {
    const entry = {
      externalId: "owner/repo",
      excludedStatuses: ["Closed"],
      includeCodeQLAlerts: true,
      includeSecretScanningAlerts: false,
      includeDependabotAlerts: true,
    };
    const result = SourceEntrySchema.safeParse(entry);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data).toEqual(entry);
  });

  it("round-trips through RouboConfigSchema on integration.sources entries", () => {
    const config = makeConfig({
      integration: {
        sources: {
          repo: [
            {
              externalId: "owner/repo",
              includeCodeQLAlerts: true,
              includeSecretScanningAlerts: false,
              includeDependabotAlerts: true,
            },
          ],
        },
      },
    });
    const parsed = RouboConfigSchema.safeParse(config);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    const reparsed = RouboConfigSchema.safeParse(parsed.data);
    expect(reparsed.success).toBe(true);
    if (!reparsed.success) return;
    expect(reparsed.data.integration?.sources?.repo?.[0]).toEqual({
      externalId: "owner/repo",
      includeCodeQLAlerts: true,
      includeSecretScanningAlerts: false,
      includeDependabotAlerts: true,
    });
  });
});

describe("SourceEntrySchema project-scoped Jira fields (JSS-FR-012, JSS-TC-012)", () => {
  it("accepts an object entry with project, boardMode, and mineScope", () => {
    const result = SourceEntrySchema.safeParse({
      externalId: "board:482",
      project: "PLAT",
      boardMode: "active-sprint",
    });
    expect(result.success).toBe(true);
  });

  it("accepts the synthetic mine sentinel entry", () => {
    const entry = { externalId: "mine", mineScope: "in-project", project: "PLAT" };
    const result = SourceEntrySchema.safeParse(entry);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data).toEqual(entry);
  });

  it("accepts an anywhere-scoped mine entry without a project", () => {
    const result = SourceEntrySchema.safeParse({ externalId: "mine", mineScope: "anywhere" });
    expect(result.success).toBe(true);
  });

  it("still accepts the bare string and number primitive forms", () => {
    expect(SourceEntrySchema.safeParse("PLAT").success).toBe(true);
    expect(SourceEntrySchema.safeParse(482).success).toBe(true);
  });

  it("rejects an invalid boardMode enum value", () => {
    const result = SourceEntrySchema.safeParse({
      externalId: "board:482",
      boardMode: "whole-sprint",
    });
    expect(result.success).toBe(false);
  });

  it("rejects an invalid mineScope enum value", () => {
    const result = SourceEntrySchema.safeParse({ externalId: "mine", mineScope: "everywhere" });
    expect(result.success).toBe(false);
  });

  it("parses a mixed-type sources block with project scope preserved per source", () => {
    const config = makeConfig({
      integration: {
        plugin: "jira-self-hosted",
        instance: "https://jira.acme.com",
        excludedStatusCategories: ["Done"],
        sources: {
          project: [{ externalId: "PLAT", project: "PLAT" }],
          board: [{ externalId: "board:482", project: "PLAT", boardMode: "active-sprint" }],
          filter: [{ externalId: "10231", project: "PLAT" }],
          epic: [{ externalId: "PLAT-1187", project: "PLAT" }],
          mine: [{ externalId: "mine", mineScope: "in-project", project: "PLAT" }],
        },
      },
    });
    const parsed = RouboConfigSchema.safeParse(config);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.integration?.sources?.board?.[0]).toEqual({
      externalId: "board:482",
      project: "PLAT",
      boardMode: "active-sprint",
    });
    expect(parsed.data.integration?.excludedStatusCategories).toEqual(["Done"]);
  });
});

describe("IntegrationConfigSchema excludedStatusCategories (JSS-FR-010)", () => {
  it("accepts a root excludedStatusCategories list", () => {
    const config = makeConfig({ integration: { excludedStatusCategories: ["Done"] } });
    expect(RouboConfigSchema.safeParse(config).success).toBe(true);
  });

  it("rejects an empty-string status category", () => {
    const config = makeConfig({ integration: { excludedStatusCategories: [""] } });
    expect(RouboConfigSchema.safeParse(config).success).toBe(false);
  });
});

describe("IntegrationConfigSchema sortBy/sortDir (CLI-FR-017, CLI-TC-044/CLI-TC-061)", () => {
  it("CLI-TC-044: persists a sort field and direction in the roubo.yaml integration block", () => {
    const config = makeConfig({ integration: { sortBy: "priority", sortDir: "desc" } });
    const result = RouboConfigSchema.safeParse(config);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.integration?.sortBy).toBe("priority");
    expect(result.data.integration?.sortDir).toBe("desc");
  });

  it("CLI-TC-061: persists sort and status exclusion together in one integration block", () => {
    const config = makeConfig({
      integration: {
        sortBy: "priority",
        sortDir: "desc",
        excludedStatusCategories: ["Done"],
      },
    });
    const result = RouboConfigSchema.safeParse(config);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.integration).toMatchObject({
      sortBy: "priority",
      sortDir: "desc",
      excludedStatusCategories: ["Done"],
    });
  });

  it("rejects an empty-string sortBy", () => {
    const config = makeConfig({ integration: { sortBy: "" } });
    expect(RouboConfigSchema.safeParse(config).success).toBe(false);
  });

  it("rejects a sortDir outside asc/desc", () => {
    const config = makeConfig({ integration: { sortDir: "sideways" } });
    expect(RouboConfigSchema.safeParse(config).success).toBe(false);
  });
});

describe("IntegrationOverrideSchema", () => {
  it("accepts a minimal envelope with an empty integration block", () => {
    expect(IntegrationOverrideSchema.safeParse({ schemaVersion: 1, integration: {} }).success).toBe(
      true,
    );
  });

  it("accepts a full integration override", () => {
    const result = IntegrationOverrideSchema.safeParse({
      schemaVersion: 1,
      integration: {
        plugin: "jira-self-hosted",
        instance: "https://jira.acme.com",
        sources: { boards: [12], repos: ["owner/repo"] },
      },
    });
    expect(result.success).toBe(true);
  });

  it("round-trips a per-user override carrying project-scoped mixed-type sources (JSS-TC-012)", () => {
    const result = IntegrationOverrideSchema.safeParse({
      schemaVersion: 1,
      integration: {
        excludedStatusCategories: ["Done"],
        sources: {
          board: [{ externalId: "board:482", project: "PLAT", boardMode: "active-sprint" }],
          mine: [{ externalId: "mine", mineScope: "in-project", project: "PLAT" }],
        },
      },
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.integration.sources?.board?.[0]).toEqual({
      externalId: "board:482",
      project: "PLAT",
      boardMode: "active-sprint",
    });
  });

  it("CLI-TC-044: accepts a per-user override carrying sortBy/sortDir", () => {
    const result = IntegrationOverrideSchema.safeParse({
      schemaVersion: 1,
      integration: { sortBy: "priority", sortDir: "desc" },
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.integration.sortBy).toBe("priority");
    expect(result.data.integration.sortDir).toBe("desc");
  });

  it("rejects a missing schemaVersion", () => {
    expect(IntegrationOverrideSchema.safeParse({ integration: {} }).success).toBe(false);
  });

  it("rejects a non-1 schemaVersion", () => {
    expect(IntegrationOverrideSchema.safeParse({ schemaVersion: 2, integration: {} }).success).toBe(
      false,
    );
  });

  it("rejects unknown top-level keys (strict envelope)", () => {
    expect(
      IntegrationOverrideSchema.safeParse({
        schemaVersion: 1,
        integration: {},
        extra: true,
      }).success,
    ).toBe(false);
  });

  it("rejects unknown keys inside integration (strict)", () => {
    expect(
      IntegrationOverrideSchema.safeParse({
        schemaVersion: 1,
        integration: { bogus: 1 },
      }).success,
    ).toBe(false);
  });
});

describe("marketplaces (CPHMTP-FR-007, CPHMTP-TC-084)", () => {
  it("accepts an optional marketplaces block with http(s) urls", () => {
    const config = makeConfig({
      marketplaces: [
        { url: "https://market.example.com" },
        { url: "http://localhost:4000/catalog" },
      ],
    });
    const result = RouboConfigSchema.safeParse(config);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.marketplaces).toEqual([
      { url: "https://market.example.com" },
      { url: "http://localhost:4000/catalog" },
    ]);
  });

  it("accepts a config with no marketplaces block (optional)", () => {
    const result = RouboConfigSchema.safeParse(makeConfig());
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.marketplaces).toBeUndefined();
  });

  it("accepts an empty marketplaces array", () => {
    expect(RouboConfigSchema.safeParse(makeConfig({ marketplaces: [] })).success).toBe(true);
  });

  it("rejects a marketplaces entry missing url", () => {
    const config = makeConfig({
      marketplaces: [{} as unknown as { url: string }],
    });
    const result = RouboConfigSchema.safeParse(config);
    expect(result.success).toBe(false);
    if (result.success) return;
    const paths = result.error.issues.map((i) => i.path.join("."));
    expect(paths.some((p) => p.includes("marketplaces"))).toBe(true);
  });

  it("rejects a non-http(s) url scheme (ftp)", () => {
    const config = makeConfig({ marketplaces: [{ url: "ftp://market.example.com" }] });
    expect(RouboConfigSchema.safeParse(config).success).toBe(false);
  });

  it("rejects a value that is not a url", () => {
    const config = makeConfig({ marketplaces: [{ url: "not-a-url" }] });
    expect(RouboConfigSchema.safeParse(config).success).toBe(false);
  });

  it("rejects a marketplaces entry with an unknown extra key (strict: never a credential)", () => {
    const config = makeConfig({
      marketplaces: [
        { url: "https://market.example.com", token: "secret" } as unknown as { url: string },
      ],
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(false);
  });

  describe("MarketplaceDeclarationSchema (direct)", () => {
    it("accepts an https url", () => {
      expect(
        MarketplaceDeclarationSchema.safeParse({ url: "https://market.example.com" }).success,
      ).toBe(true);
    });

    it("accepts an http url", () => {
      expect(
        MarketplaceDeclarationSchema.safeParse({ url: "http://market.example.com" }).success,
      ).toBe(true);
    });

    it("rejects a hostless http:// url", () => {
      expect(MarketplaceDeclarationSchema.safeParse({ url: "http://" }).success).toBe(false);
    });

    it("rejects a non-http(s) scheme", () => {
      expect(
        MarketplaceDeclarationSchema.safeParse({ url: "ftp://market.example.com" }).success,
      ).toBe(false);
    });

    it("rejects a missing url", () => {
      expect(MarketplaceDeclarationSchema.safeParse({}).success).toBe(false);
    });

    it("rejects an unknown extra key (strict)", () => {
      expect(
        MarketplaceDeclarationSchema.safeParse({
          url: "https://market.example.com",
          apiKey: "nope",
        }).success,
      ).toBe(false);
    });
  });
});

describe("zodIssuesToValidationErrors", () => {
  it("converts issues to path/message pairs", () => {
    const result = RouboConfigSchema.safeParse({
      ...makeConfig(),
      project: { ...makeConfig().project, name: "BAD NAME" },
    });
    if (result.success) throw new Error("expected failure");
    const errors = zodIssuesToValidationErrors(result.error.issues);
    expect(errors.some((e) => e.path === "project.name")).toBe(true);
    expect(errors.every((e) => typeof e.path === "string" && typeof e.message === "string")).toBe(
      true,
    );
  });
});

describe("zodIssuesToFieldMap", () => {
  it("produces dotted keys from issue paths", () => {
    const result = RouboConfigSchema.safeParse({
      ...makeConfig(),
      project: { ...makeConfig().project, name: "BAD" },
      benches: { max: 200 },
    });
    if (result.success) throw new Error("expected failure");
    const map = zodIssuesToFieldMap(result.error.issues);
    expect(map["project.name"]).toBeDefined();
    expect(map["benches.max"]).toBeDefined();
  });

  it("first issue wins for duplicate paths", () => {
    const result = RouboConfigSchema.safeParse({
      ...makeConfig(),
      project: { ...makeConfig().project, name: "BAD" },
    });
    if (result.success) throw new Error("expected failure");
    const map = zodIssuesToFieldMap(result.error.issues);
    expect(typeof map["project.name"]).toBe("string");
  });

  it("skips issues with empty path", () => {
    // An unrecognized top-level key trips `.strict()`, which reports at the
    // object root (empty path); zodIssuesToFieldMap should drop it.
    const result = RouboConfigSchema.safeParse({ ...makeConfig(), unknownKey: true });
    if (result.success) throw new Error("expected failure");
    const map = zodIssuesToFieldMap(result.error.issues);
    expect("" in map).toBe(false);
  });
});

describe("layout.submoduleInit (#1434)", () => {
  const metaLayout = { type: "meta-repo" as const, submodules: { backend: "services/backend" } };

  it("accepts reuseMainCheckout and jobs on a meta-repo layout", () => {
    const config = makeConfig({
      layout: { ...metaLayout, submoduleInit: { reuseMainCheckout: true, jobs: 4 } },
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(true);
  });

  it("rejects submoduleInit on a layout that is not a meta-repo", () => {
    const config = makeConfig({
      layout: { type: "monorepo", submoduleInit: { reuseMainCheckout: true } },
    });
    const result = RouboConfigSchema.safeParse(config);
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues.map((i) => i.path.join("."))).toContain("layout.submoduleInit");
  });

  it.each([0, 17, 1.5])("rejects jobs: %s", (jobs) => {
    const config = makeConfig({ layout: { ...metaLayout, submoduleInit: { jobs } } });
    expect(RouboConfigSchema.safeParse(config).success).toBe(false);
  });

  it("rejects an unknown submoduleInit key", () => {
    const config = makeConfig({
      layout: { ...metaLayout, submoduleInit: { dissociate: true } as never },
    });
    expect(RouboConfigSchema.safeParse(config).success).toBe(false);
  });
});

// #1436: docs/configuration.md and the hand-authored JSON Schema kept
// `benches.autoClear` after #498 removed it from the zod schema, so a
// roubo.yaml copied from the docs failed validation. These pin all three
// sources of the `benches` section to the same key set.
describe("benches section agreement (#1436)", () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
  const zodKeys = Object.keys(BenchesConfigSchema.shape).sort();

  // The docs section runs from its heading to the next horizontal rule.
  const docsSection = (() => {
    const docs = read("../docs/configuration.md");
    const start = docs.indexOf("## `benches` (required)");
    expect(start).toBeGreaterThan(-1);
    const end = docs.indexOf("\n---\n", start);
    return docs.slice(start, end === -1 ? undefined : end);
  })();

  it("the JSON Schema declares exactly the zod keys", () => {
    const schema = JSON.parse(read("../schema/roubo-config.schema.json"));
    expect(Object.keys(schema.properties.benches.properties).sort()).toEqual(zodKeys);
  });

  it("the docs field table lists exactly the zod keys", () => {
    const rows = [...docsSection.matchAll(/^\| `([A-Za-z]+)` +\|/gm)].map((m) => m[1]);
    expect(rows.sort()).toEqual(zodKeys);
  });

  it("the docs example parses", () => {
    const example = /```yaml\n([\s\S]*?)```/.exec(docsSection)?.[1];
    expect(example).toBeDefined();
    const parsed = YAML.parse(example ?? "") as { benches: unknown };
    expect(BenchesConfigSchema.safeParse(parsed.benches).error).toBeUndefined();
  });

  it("rejects the removed autoClear key", () => {
    expect(BenchesConfigSchema.safeParse({ max: 1, autoClear: true }).success).toBe(false);
  });
});

// #1442: the hand-authored JSON Schema is the editor mirror of
// RouboConfigSchema and sets `additionalProperties: false`, so a key it lacks
// is flagged as an error in a valid roubo.yaml. These compare every section,
// nested shapes and tool and login-step variants included.
describe("roubo-config JSON Schema agreement (#1442)", () => {
  // `io: "input"` so that keys with a zod default (components, ports) count as
  // optional, which is what a roubo.yaml author sees.
  const zodJson = () => z.toJSONSchema(RouboConfigSchema, { io: "input" }) as any;
  const handJson = () =>
    JSON.parse(
      readFileSync(new URL("../schema/roubo-config.schema.json", import.meta.url), "utf8"),
    ) as any;

  it("accepts and requires the same keys as RouboConfigSchema in every section", () => {
    expect(jsonSchemaKeyDiff(zodJson(), handJson())).toEqual([]);
  });

  it("fails when a key is added only to the JSON Schema", () => {
    const hand = handJson();
    hand.properties.integration.properties.sources.additionalProperties.items.oneOf[1].properties.extra =
      { type: "string" };
    expect(jsonSchemaKeyDiff(zodJson(), hand)).toEqual([
      "integration.sources.*[]: keys only in JSON Schema: extra",
    ]);
  });

  it("fails when a key is added only to the zod schema", () => {
    const zod = zodJson();
    zod.properties.tools.items.oneOf[2].properties.extra = { type: "string" };
    expect(jsonSchemaKeyDiff(zod, handJson())).toEqual(["tools[]<agent>: keys only in zod: extra"]);
  });

  it("fails when the schemas disagree on a required key or on closedness", () => {
    const hand = handJson();
    hand.properties.benches.required = [];
    delete hand.properties.layout.additionalProperties;
    expect(jsonSchemaKeyDiff(zodJson(), hand)).toEqual([
      "benches: required only in zod: max",
      "layout: unknown keys rejected only in zod",
    ]);
  });
});

describe("project.repo: owner/name or the full URL of a forge (DCB-WU-029)", () => {
  const withRepo = (repo: string) =>
    makeConfig({ project: { name: "test-project", displayName: "Test Project", repo } });

  it.each([
    "acme/app",
    "https://ghe.example.com/acme/app",
    "https://github.com/acme/app.git",
    "https://github.com/acme/app/tree/main",
    "https://gitlab.example.com/group/subgroup/app",
  ])("dcb_wu_029_accepts_%s", (repo) => {
    expect(RouboConfigSchema.safeParse(withRepo(repo)).success).toBe(true);
  });

  it.each(["https://ghe.example.com/acme", "https://user@ghe.example.com/acme/app"])(
    "dcb_wu_029_refuses_the_full_url_%s",
    (repo) => {
      const result = RouboConfigSchema.safeParse(withRepo(repo));
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.path).toEqual(["project", "repo"]);
      expect(result.error?.issues[0]?.message).toBe(PROJECT_REPO_FORMS);
    },
  );
});
