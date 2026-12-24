import { vi } from "vitest";

/** The result of a mutation hook that does not run and did not fail. */
export function idleMutation<T>(overrides: Record<string, unknown> = {}): T {
  return { mutate: vi.fn(), isPending: false, error: null, ...overrides } as T;
}
