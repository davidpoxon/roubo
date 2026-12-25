import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { renderHookWithProviders } from "../test/renderWithProviders";
import {
  useTestbenchSpecs,
  useManualPathValidation,
  partitionSpecs,
  deriveSpecSummary,
  deriveArchivedLabel,
} from "./useTestbenchSpecs";
import type { DiscoveredSpec, InvalidSpec, ManualPathValidation } from "../lib/api";
import { server } from "../test/fake-server";

function spec(over: Partial<DiscoveredSpec> = {}): DiscoveredSpec {
  return {
    slug: "s",
    path: `/repo/.specifications/${over.slug ?? "s"}/test-cases.json`,
    caseCount: 0,
    verification: specVerification(),
    lifecycle: specLifecycle(),
    ...over,
  };
}
import { specLifecycle, specVerification } from "../test/testbench-specs";

const VALIDATE_SPEC_PATH = "POST /projects/:projectId/testbench/specs/validate";

describe("useTestbenchSpecs", () => {
  it("returns the discovered specs when enabled", async () => {
    const specs: DiscoveredSpec[] = [
      {
        slug: "testbench",
        path: "/repo/.specifications/testbench/test-cases.json",
        caseCount: 3,
        verification: specVerification({ statusCounts: { passed: 3 } }),
        lifecycle: specLifecycle(),
      },
    ];
    server.answer("GET /projects/:projectId/testbench/specs", { specs, invalid: [] });

    const { result } = renderHookWithProviders(() => useTestbenchSpecs("p1", true));

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("GET /projects/:projectId/testbench/specs")).toEqual([
      { path: "/projects/p1/testbench/specs" },
    ]);
    expect(result.current.data).toEqual({ specs, invalid: [] });
  });

  it("surfaces present-but-invalid specs alongside the valid ones", async () => {
    const invalid: InvalidSpec[] = [
      {
        slug: "broken",
        path: "/repo/.specifications/broken/test-cases.json",
        errors: ["cases.0.level: Invalid input"],
      },
    ];
    server.answer("GET /projects/:projectId/testbench/specs", { specs: [], invalid });

    const { result } = renderHookWithProviders(() => useTestbenchSpecs("p1", true));

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual({ specs: [], invalid });
  });

  it("does not fetch while disabled", () => {
    renderHookWithProviders(() => useTestbenchSpecs("p1", false));
    expect(server.requests("GET /projects/:projectId/testbench/specs")).toEqual([]);
  });

  it("does not fetch when projectId is empty", () => {
    renderHookWithProviders(() => useTestbenchSpecs("", true));
    expect(server.requests("GET /projects/:projectId/testbench/specs")).toEqual([]);
  });
});

describe("useManualPathValidation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts idle for an empty path", () => {
    const { result } = renderHookWithProviders(() => useManualPathValidation("p1", "", true));
    expect(result.current).toEqual({ status: "idle" });
    expect(server.requests(VALIDATE_SPEC_PATH)).toEqual([]);
  });

  it("stays idle while disabled even with a path", () => {
    const { result } = renderHookWithProviders(() =>
      useManualPathValidation("p1", ".specifications/x/test-cases.json", false),
    );
    expect(result.current).toEqual({ status: "idle" });
    expect(server.requests(VALIDATE_SPEC_PATH)).toEqual([]);
  });

  it("transitions idle -> validating -> valid for a contract-valid path", async () => {
    const ok: ManualPathValidation = { ok: true, slug: "testbench", caseCount: 5 };
    server.answer(VALIDATE_SPEC_PATH, ok);

    const { result } = renderHookWithProviders(() =>
      useManualPathValidation("p1", ".specifications/testbench/test-cases.json", true),
    );

    // Synchronously validating before the debounce fires.
    expect(result.current.status).toBe("validating");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(result.current).toEqual({
      status: "valid",
      slug: "testbench",
      caseCount: 5,
      path: ".specifications/testbench/test-cases.json",
    });
    expect(server.requests(VALIDATE_SPEC_PATH)).toEqual([
      {
        path: "/projects/p1/testbench/specs/validate",
        body: { path: ".specifications/testbench/test-cases.json" },
      },
    ]);
  });

  it("transitions to invalid with the server-supplied error messages", async () => {
    const bad: ManualPathValidation = {
      ok: false,
      errors: ["path escapes the project repository"],
    };
    server.answer(VALIDATE_SPEC_PATH, bad);

    const { result } = renderHookWithProviders(() =>
      useManualPathValidation("p1", "../outside/test-cases.json", true),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(result.current).toEqual({
      status: "invalid",
      errors: ["path escapes the project repository"],
    });
  });

  it("debounces: a single in-flight request for the final value", async () => {
    server.answer(VALIDATE_SPEC_PATH, {
      ok: true,
      slug: "s",
      caseCount: 1,
    });

    const { rerender } = renderHookWithProviders(
      ({ path }: { path: string }) => useManualPathValidation("p1", path, true),
      { initialProps: { path: ".specifications/a/test-cases.json" } },
    );
    rerender({ path: ".specifications/ab/test-cases.json" });
    rerender({ path: ".specifications/abc/test-cases.json" });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(server.requests(VALIDATE_SPEC_PATH)).toHaveLength(1);
    expect(server.requests(VALIDATE_SPEC_PATH)).toEqual([
      {
        path: "/projects/p1/testbench/specs/validate",
        body: { path: ".specifications/abc/test-cases.json" },
      },
    ]);
  });
});

describe("partitionSpecs", () => {
  it("splits live specs by verification.classification only", () => {
    const specs = [
      spec({ slug: "a", verification: specVerification({ classification: "needs-attention" }) }),
      spec({ slug: "b", verification: specVerification({ classification: "all-passed" }) }),
      spec({ slug: "c", verification: specVerification({ classification: "needs-attention" }) }),
      spec({ slug: "d", verification: specVerification({ classification: "all-passed" }) }),
    ];
    const { needsAttention, allPassed, archived } = partitionSpecs(specs);
    expect(needsAttention.map((s) => s.slug)).toEqual(["a", "c"]);
    expect(allPassed.map((s) => s.slug)).toEqual(["b", "d"]);
    expect(archived).toEqual([]);
  });

  it("preserves input order within each group", () => {
    const specs = [
      spec({ slug: "z", verification: specVerification({ classification: "all-passed" }) }),
      spec({ slug: "y", verification: specVerification({ classification: "all-passed" }) }),
      spec({ slug: "x", verification: specVerification({ classification: "needs-attention" }) }),
      spec({ slug: "w", lifecycle: specLifecycle({ archived: true }) }),
      spec({ slug: "v", lifecycle: specLifecycle({ archived: true }) }),
    ];
    const { needsAttention, allPassed, archived } = partitionSpecs(specs);
    expect(allPassed.map((s) => s.slug)).toEqual(["z", "y"]);
    expect(needsAttention.map((s) => s.slug)).toEqual(["x"]);
    expect(archived.map((s) => s.slug)).toEqual(["w", "v"]);
  });

  it("returns empty groups for an empty list", () => {
    expect(partitionSpecs([])).toEqual({ needsAttention: [], allPassed: [], archived: [] });
  });

  // #1162 (SATCA-FR-015): archived is decided BEFORE the live classification
  // split, so an archived spec never also lands in a live group however its
  // cases happen to be verified.
  it("splits archived specs out ahead of the classification, whatever their classification", () => {
    const specs = [
      spec({
        slug: "archived-all-passed",
        verification: specVerification({ classification: "all-passed" }),
        lifecycle: specLifecycle({ archived: true }),
      }),
      spec({
        slug: "archived-needs-attention",
        verification: specVerification({ classification: "needs-attention" }),
        lifecycle: specLifecycle({ archived: true, supersededBy: "replacement" }),
      }),
      spec({ slug: "live", verification: specVerification({ classification: "needs-attention" }) }),
    ];
    const { needsAttention, allPassed, archived } = partitionSpecs(specs);
    expect(archived.map((s) => s.slug)).toEqual([
      "archived-all-passed",
      "archived-needs-attention",
    ]);
    expect(needsAttention.map((s) => s.slug)).toEqual(["live"]);
    expect(allPassed).toEqual([]);
  });

  // A malformed lifecycle record reads live-with-a-recordError server-side
  // (SATCA-FR-017), so it must not be hidden from the default list.
  it("keeps a spec carrying only a recordError in the live groups", () => {
    const specs = [
      spec({
        slug: "unreadable",
        lifecycle: specLifecycle({ recordError: "archived: Invalid input" }),
      }),
    ];
    const { needsAttention, archived } = partitionSpecs(specs);
    expect(needsAttention.map((s) => s.slug)).toEqual(["unreadable"]);
    expect(archived).toEqual([]);
  });
});

describe("deriveArchivedLabel", () => {
  it("labels a spec with no supersession pointer as merely Archived", () => {
    const s = spec({ lifecycle: specLifecycle({ archived: true, reason: "Shipped in #212" }) });
    expect(deriveArchivedLabel(s)).toEqual({
      label: "Archived",
      supersededBy: null,
      reason: "Shipped in #212",
    });
  });

  // "Superseded" is derived, not persisted: archived + a supersededBy slug.
  it("labels a spec that names a replacement as Superseded and carries the slug", () => {
    const s = spec({ lifecycle: specLifecycle({ archived: true, supersededBy: "billing-v2" }) });
    expect(deriveArchivedLabel(s)).toEqual({
      label: "Superseded",
      supersededBy: "billing-v2",
      reason: null,
    });
  });
});

describe("deriveSpecSummary", () => {
  it("reports 'no results yet' with a hollow marker when no sidecar is present", () => {
    const s = spec({ caseCount: 4, verification: specVerification({ resultsPresent: false }) });
    expect(deriveSpecSummary(s)).toEqual({ marker: "none", text: "no results yet", failed: 0 });
  });

  it("reports 'results stale' with a stale marker when a valid sidecar mismatches the plan hash", () => {
    const s = spec({
      caseCount: 29,
      verification: specVerification({
        resultsPresent: true,
        resultsValid: true,
        planHashMatch: false,
        statusCounts: { passed: 29 },
      }),
    });
    expect(deriveSpecSummary(s)).toEqual({ marker: "stale", text: "results stale", failed: 0 });
  });

  it("reports 'All M passed' with a passed marker for an all-passed spec", () => {
    const s = spec({
      caseCount: 81,
      verification: specVerification({
        classification: "all-passed",
        statusCounts: { passed: 81 },
      }),
    });
    expect(deriveSpecSummary(s)).toEqual({ marker: "passed", text: "All 81 passed", failed: 0 });
  });

  it("reports 'P of M passed' with a progress marker when nothing has failed", () => {
    const s = spec({
      caseCount: 63,
      verification: specVerification({
        statusCounts: { passed: 58, in_progress: 2, not_started: 3 },
      }),
    });
    expect(deriveSpecSummary(s)).toEqual({
      marker: "progress",
      text: "58 of 63 passed",
      failed: 0,
    });
  });

  it("uses the failed marker and carries the failure count when cases have failed", () => {
    const s = spec({
      caseCount: 52,
      verification: specVerification({ statusCounts: { passed: 41, failed: 3, not_started: 8 } }),
    });
    expect(deriveSpecSummary(s)).toEqual({ marker: "failed", text: "41 of 52 passed", failed: 3 });
  });

  it("prefers the no-results state over a stale hash when the sidecar is absent", () => {
    const s = spec({
      caseCount: 5,
      verification: specVerification({
        resultsPresent: false,
        resultsValid: false,
        planHashMatch: false,
      }),
    });
    expect(deriveSpecSummary(s).marker).toBe("none");
  });
});
