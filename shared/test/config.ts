import type { RouboConfig } from "../types.js";

/** The config of the project `test-project`: one process component on port 5000. */
export function makeConfig(overrides?: Partial<RouboConfig>): RouboConfig {
  return {
    project: {
      name: "test-project",
      displayName: "Test Project",
      repo: "org/test-project",
    },
    layout: { type: "single-repo" },
    components: {
      // A plugin binding only, so the config is valid for the strict schema (#652).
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
