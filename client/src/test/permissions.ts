import { vi } from "vitest";
import type { useProjectPermissions } from "../hooks/useProjectPermissions";

type PermissionsResult = ReturnType<typeof useProjectPermissions>;

/** What the hook `useProjectPermissions` gives for a project with no permission. */
export function permissionsResult(overrides: Partial<PermissionsResult> = {}): PermissionsResult {
  return {
    permissions: { allow: [], deny: [], ask: [] },
    isLoading: false,
    updatePermissions: vi.fn(),
    isError: false,
    loadFailed: false,
    error: null,
    resyncBenches: vi.fn(),
    isResyncing: false,
    capabilities: undefined,
    ...overrides,
  };
}
