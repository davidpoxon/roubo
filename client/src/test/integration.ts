// The integration of a project, as `GET /projects/:projectId/integration` answers.
import type { ProjectIntegrationState } from "@roubo/shared";

/** The plugin github-com, installed and enabled, unless `overrides` says other. */
export function makeIntegration(
  overrides: Partial<ProjectIntegrationState> = {},
): ProjectIntegrationState {
  return {
    effective: { plugin: "github-com" },
    committed: null,
    override: null,
    plugin: {
      id: "github-com",
      installed: true,
      status: "enabled",
      manifest: { name: "GitHub.com" },
    },
    captionKey: "override-only",
    ...overrides,
  };
}
