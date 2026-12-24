// The project and the bench of a component test. `shared/test/config.ts` has the
// config of a project, for a test that needs its components or its ports.
import {
  DEFAULT_PROJECT_SETTINGS,
  type Bench,
  type RegisteredProject,
  type RouboConfig,
} from "@roubo/shared";

/** The project `proj-1`, "My Project", with no component and room for three benches. */
export function makeProject(overrides: Partial<RegisteredProject> = {}): RegisteredProject {
  const config: RouboConfig = {
    project: { name: "my-project", displayName: "My Project", repo: "" },
    layout: { type: "single-repo" },
    components: {},
    ports: {},
    benches: { max: 3 },
  };
  return {
    id: "proj-1",
    repoPath: "/repos/proj-1",
    configValid: true,
    config,
    settings: DEFAULT_PROJECT_SETTINGS,
    ...overrides,
  };
}

/** The first bench of `proj-1`, on the branch `feat/my-feature`, idle and with no component. */
export function makeBench(overrides: Partial<Bench> = {}): Bench {
  return {
    id: 1,
    projectId: "proj-1",
    branch: "feat/my-feature",
    workspacePath: "/workspaces/proj-1/bench-1",
    status: "idle",
    ports: {},
    components: {},
    createdAt: "2024-01-01T00:00:00.000Z",
    provisioningSteps: [],
    teardownSteps: [],
    notifications: [],
    ...overrides,
  };
}
