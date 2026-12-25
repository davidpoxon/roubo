// #726 (VG-FR-012): the gate-state hooks fetch project-level gate state, do not
// retry on failure, gate the fetch on `enabled`, and expose an invalidation
// helper the batch view uses to live-update after a mark (AC2).

import { describe, it, expect, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import {
  makeRetryingQueryClient,
  renderHookWithProviders,
  makeQueryClient,
} from "../test/renderWithProviders";
import { act } from "@testing-library/react";
import {
  useGates,
  useGate,
  useInvalidateGates,
  useMergeGates,
  useSplitGate,
  useResetGateOverrides,
  useSignOffGate,
  useReopenGate,
  useFileFixIssue,
  gatesQueryKey,
  gateQueryKey,
} from "./useGates";
import { refusal, server } from "../test/fake-server";
import type { GateState } from "../lib/api";

const gate: GateState = {
  gateId: "WU-099",
  status: "pending",
  unresolvedCaseIds: ["TC-001"],
  gatingCaseIds: ["TC-001"],
  coveringUnitIds: ["WU-010"],
  blockedBy: [],
  signedOff: false,
  openBlockers: [],
};

// fetchGates now resolves the GatesResponse shape ({ gates, invalidSpecs }) rather
// than a bare array (#874).
const gatesResponse = { gates: [gate], invalidSpecs: [] };

describe("query keys", () => {
  it("namespaces gates by project and a gate by project + id", () => {
    expect(gatesQueryKey("p1")).toEqual(["gates", "p1"]);
    expect(gateQueryKey("p1", "WU-099")).toEqual(["gate", "p1", "WU-099"]);
  });

  // #952: scoping the list to a focused spec appends the slug as a third element,
  // so two benches on different specs never share one cache entry. The slug-less
  // form stays a prefix of the scoped key, so the mutations' prefix invalidation
  // (which keys on `gatesQueryKey(projectId)`) still matches every scoped entry.
  it("appends the focused-spec slug when scoping to a spec (#952)", () => {
    expect(gatesQueryKey("p1", "brigade")).toEqual(["gates", "p1", "brigade"]);
    const prefix = gatesQueryKey("p1");
    const scoped = gatesQueryKey("p1", "brigade");
    expect(scoped.slice(0, prefix.length)).toEqual([...prefix]);
  });
});

describe("useGates", () => {
  it("fetches the project's gates (no slug: every spec, backward compatible)", async () => {
    server.answer("GET /projects/:projectId/gates", gatesResponse);
    const { result } = renderHookWithProviders(() => useGates("p1"));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("GET /projects/:projectId/gates")).toEqual([
      { path: "/projects/p1/gates" },
    ]);
    expect(result.current.data).toEqual(gatesResponse);
  });

  // #952: when a focused-spec slug is passed the fetch is scoped to it and the
  // result caches under the slug-scoped key.
  it("fetches scoped to the focused-spec slug when given (#952)", async () => {
    server.answer("GET /projects/:projectId/gates", gatesResponse);
    const queryClient = makeQueryClient();
    const { result } = renderHookWithProviders(() => useGates("p1", "brigade"), { queryClient });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("GET /projects/:projectId/gates")).toEqual([
      { path: "/projects/p1/gates?slug=brigade" },
    ]);
    expect(queryClient.getQueryData(["gates", "p1", "brigade"])).toEqual(gatesResponse);
  });

  it("does not retry on failure", async () => {
    server.answer("GET /projects/:projectId/gates", refusal(500, { error: "boom" }));
    const { result } = renderHookWithProviders(() => useGates("p1"), {
      queryClient: makeRetryingQueryClient(),
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(server.requests("GET /projects/:projectId/gates")).toHaveLength(1);
  });

  it("does not fire while disabled", () => {
    const { result } = renderHookWithProviders(() => useGates("p1", undefined, { enabled: false }));
    expect(result.current.fetchStatus).toBe("idle");
    expect(server.requests("GET /projects/:projectId/gates")).toEqual([]);
  });
});

describe("useGate", () => {
  it("fetches one gate by id", async () => {
    server.answer("GET /projects/:projectId/gates/:gateId", gate);
    const { result } = renderHookWithProviders(() => useGate("p1", "WU-099"));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("GET /projects/:projectId/gates/:gateId")).toEqual([
      { path: "/projects/p1/gates/WU-099" },
    ]);
    expect(result.current.data?.status).toBe("pending");
  });

  it("does not retry on failure", async () => {
    server.answer(
      "GET /projects/:projectId/gates/:gateId",
      refusal(404, { error: "Gate 'WU-099' not found" }),
    );
    const { result } = renderHookWithProviders(() => useGate("p1", "WU-099"), {
      queryClient: makeRetryingQueryClient(),
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(server.requests("GET /projects/:projectId/gates/:gateId")).toHaveLength(1);
  });
});

describe("useInvalidateGates", () => {
  it("invalidates the gate and gates queries (live-update after a mark)", () => {
    const queryClient = makeQueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHookWithProviders(() => useInvalidateGates(), { queryClient });
    result.current.invalidateGate("p1", "WU-099");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["gate", "p1", "WU-099"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["gates", "p1"] });
  });
});

describe("useMergeGates", () => {
  it("calls the merge endpoint and invalidates the gates query on success", async () => {
    server.answer("POST /projects/:projectId/gates/merge", []);
    const queryClient = makeQueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHookWithProviders(() => useMergeGates("p1"), { queryClient });
    await act(async () => {
      await result.current.mutateAsync(["WU-001", "WU-002"]);
    });
    expect(server.requests("POST /projects/:projectId/gates/merge")).toEqual([
      { path: "/projects/p1/gates/merge", body: { gateIds: ["WU-001", "WU-002"] } },
    ]);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["gates", "p1"] });
  });
});

describe("useSplitGate", () => {
  it("calls the split endpoint and invalidates the gates query on success", async () => {
    server.answer("POST /projects/:projectId/gates/split", []);
    const queryClient = makeQueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHookWithProviders(() => useSplitGate("p1"), { queryClient });
    const parts = [
      { label: "A", coversWorkUnitIds: ["WU-031"] },
      { label: "B", coversWorkUnitIds: ["WU-032"] },
    ];
    await act(async () => {
      await result.current.mutateAsync({ gateId: "WU-100", parts });
    });
    expect(server.requests("POST /projects/:projectId/gates/split")).toEqual([
      { path: "/projects/p1/gates/split", body: { gateId: "WU-100", parts: parts } },
    ]);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["gates", "p1"] });
  });
});

describe("useResetGateOverrides", () => {
  it("calls the reset endpoint and invalidates the gates query on success", async () => {
    server.answer("DELETE /projects/:projectId/gates/overrides", undefined);
    const queryClient = makeQueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHookWithProviders(() => useResetGateOverrides("p1"), { queryClient });
    await act(async () => {
      await result.current.mutateAsync();
    });
    expect(server.requests("DELETE /projects/:projectId/gates/overrides")).toEqual([
      { path: "/projects/p1/gates/overrides" },
    ]);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["gates", "p1"] });
  });
});

// #833 (VG-FR-007/VG-FR-008): sign-off closes the gate's tracker issue; reopen reopens
// it. Both invalidate the open gate AND the overview list so the button re-reads
// the server's `signedOff` signal.
describe("useSignOffGate", () => {
  it("calls the sign-off endpoint and invalidates the gate + gates queries on success", async () => {
    server.answer("POST /projects/:projectId/gates/:gateId/sign-off", {
      ...gate,
      status: "passed",
      signedOff: true,
    });
    const queryClient = makeQueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHookWithProviders(() => useSignOffGate("p1"), { queryClient });
    await act(async () => {
      await result.current.mutateAsync("WU-099");
    });
    expect(server.requests("POST /projects/:projectId/gates/:gateId/sign-off")).toEqual([
      { path: "/projects/p1/gates/WU-099/sign-off" },
    ]);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["gate", "p1", "WU-099"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["gates", "p1"] });
  });
});

describe("useReopenGate", () => {
  it("calls the reopen endpoint and invalidates the gate + gates queries on success", async () => {
    server.answer("DELETE /projects/:projectId/gates/:gateId/sign-off", {
      ...gate,
      signedOff: false,
    });
    const queryClient = makeQueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHookWithProviders(() => useReopenGate("p1"), { queryClient });
    await act(async () => {
      await result.current.mutateAsync("WU-099");
    });
    expect(server.requests("DELETE /projects/:projectId/gates/:gateId/sign-off")).toEqual([
      { path: "/projects/p1/gates/WU-099/sign-off" },
    ]);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["gate", "p1", "WU-099"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["gates", "p1"] });
  });
});

// #735 (VG-FR-009/VG-FR-010): filing a fix issue resolves a FixIssueRecord for BOTH a
// 201 complete and a 207 link_pending outcome (the api call does not throw on
// 207), and on success invalidates the gate + gates + the bench's testbench plan
// so the still-blocked state re-reads.
describe("useFileFixIssue", () => {
  it("files via the endpoint and invalidates the gate, gates, and testbench plan on success", async () => {
    server.answer("POST /projects/:projectId/gates/:gateId/fix-issues", {
      fixIssueRef: "acme/app#452",
      gateRef: "acme/app#451",
      failedCaseId: "TC-024",
      linkStatus: "complete",
      createdAt: "2026-07-08T00:00:00.000Z",
    });
    const queryClient = makeQueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHookWithProviders(() => useFileFixIssue("p1", 3, "WU-040"), {
      queryClient,
    });
    const body = { failedCaseId: "TC-024", notes: "It broke" };
    await act(async () => {
      await result.current.mutateAsync(body);
    });
    expect(server.requests("POST /projects/:projectId/gates/:gateId/fix-issues")).toEqual([
      { path: "/projects/p1/gates/WU-040/fix-issues", body: body },
    ]);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["gate", "p1", "WU-040"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["gates", "p1"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["testbenchPlan", "p1", 3] });
  });
});
