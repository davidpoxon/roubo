import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { FileFixIssueRequest } from "@roubo/shared";
import * as api from "../lib/api";
import type { GateSplitPart } from "../lib/api";
import { testbenchPlanQueryKey } from "./useTestbenchPlan";

// React Query hooks for the verify-gate state (#726, VG-FR-012). Gates are
// PROJECT-level (their plan + results are read from the registered project's
// repoPath under each gate's own spec slug), so the query keys are namespaced by
// projectId. When the caller scopes the list to a bench's focused spec (issue
// #952), the slug is appended as a third key element so two benches on different
// specs never share one cache entry. The conventions mirror useTestbenchPlan.ts:
// stable tuple query keys, `retry: false` (a gate read either resolves or is a
// real error, e.g. a 404 for an unknown gate id, that should surface immediately,
// not be retried), and an `enabled` gate so the caller can defer the fetch.

// Namespaced by projectId, with the focused-spec slug appended when scoping the
// list to one spec (#952). The 2-element `["gates", projectId]` form (no
// slug) is retained as the invalidation prefix: React Query prefix-matches it
// against every spec-scoped `["gates", projectId, slug]` entry, so the mutation
// invalidation sites stay unchanged.
export function gatesQueryKey(projectId: string, slug?: string) {
  return slug === undefined
    ? (["gates", projectId] as const)
    : (["gates", projectId, slug] as const);
}

export function gateQueryKey(projectId: string, gateId: string) {
  return ["gate", projectId, gateId] as const;
}

// List one GateState per verify unit (VG-FR-001: one gate per phase). When `slug` is
// given the list is scoped to that focused spec's gates (#952); omitted, it
// returns every spec's gates project-wide. An empty array is a normal response (no
// gates yet).
export function useGates(projectId: string, slug?: string, options: { enabled?: boolean } = {}) {
  const { enabled = true } = options;
  return useQuery({
    queryKey: gatesQueryKey(projectId, slug),
    queryFn: () => api.fetchGates(projectId, slug),
    retry: false,
    enabled,
  });
}

// Load one gate's evaluated state. The batch view re-fetches this after a mark
// write so the gate-state panel live-updates (AC2): see
// `invalidateGate` below, which the mark mutation's caller triggers.
export function useGate(projectId: string, gateId: string, options: { enabled?: boolean } = {}) {
  const { enabled = true } = options;
  return useQuery({
    queryKey: gateQueryKey(projectId, gateId),
    queryFn: () => api.fetchGate(projectId, gateId),
    retry: false,
    enabled,
  });
}

// Imperatively invalidate the gate + gates queries so the panel re-evaluates
// after a mark write (AC2). The mark mutation lives in useTestbenchMarks and is
// keyed by bench, so rather than couple that hook to gate identity, the batch
// view calls this on each mark's settle to refresh the open gate's state (and
// the overview list). React Query invalidation is the load-bearing live-update
// path; SSE push is explicitly out of scope (#726).
export function useInvalidateGates() {
  const queryClient = useQueryClient();
  return {
    invalidateGate(projectId: string, gateId: string) {
      queryClient.invalidateQueries({ queryKey: gateQueryKey(projectId, gateId) });
      queryClient.invalidateQueries({ queryKey: gatesQueryKey(projectId) });
    },
    invalidateGates(projectId: string) {
      queryClient.invalidateQueries({ queryKey: gatesQueryKey(projectId) });
    },
  };
}

// Operator merge (#728, VG-FR-002, AC1). On success the combined gate replaces its
// sources, so the gates list is invalidated to re-render the overview. The
// server rejects a signed-off (passed) gate with a 409 ApiError (AC3), which the
// caller surfaces.
export function useMergeGates(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (gateIds: string[]) => api.mergeGates(projectId, gateIds),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: gatesQueryKey(projectId) });
    },
  });
}

// Operator split (#728, VG-FR-002, AC2). On success two or more parts replace the
// source gate; the gates list is invalidated. The server rejects a signed-off
// gate (409) and a non-partitioning assignment (400).
export function useSplitGate(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { gateId: string; parts: GateSplitPart[] }) =>
      api.splitGate(projectId, vars.gateId, vars.parts),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: gatesQueryKey(projectId) });
    },
  });
}

// Sign off a passed batch (#833, VG-FR-007/VG-FR-008). On success the gate's tracker
// issue is closed, so both the open gate's state and the overview list are
// invalidated to re-read the server's `signedOff` signal. The server rejects a
// non-passed gate (409, fail-closed) and a gate with no tracker / no active
// integration (409), a gate that an open issue blocks (409, #2076), and a plugin
// lacking the capability (422); the caller surfaces the error. Both queries are
// read again after a refusal too, so that the page names a blocker it did not know.
// After a success the mutation is pending until the gate is read again, so the button
// goes from "Signing off..." to "Reopen" with no enabled "Sign off batch" in between.
// A refusal does not wait for that read, so its reason shows at once.
export function useSignOffGate(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (gateId: string) => api.signOffGate(projectId, gateId),
    onSettled: (_data, error, gateId) => {
      queryClient.invalidateQueries({ queryKey: gatesQueryKey(projectId) });
      const read = queryClient.invalidateQueries({ queryKey: gateQueryKey(projectId, gateId) });
      return error ? undefined : read;
    },
  });
}

// Reopen a signed-off batch (#833, VG-US-005). On success the gate's tracker issue
// is reopened; both the gate and the overview list are invalidated so the button
// re-reads `signedOff: false` from the server. As for a sign-off, the mutation is
// pending until the gate is read again.
export function useReopenGate(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (gateId: string) => api.reopenGate(projectId, gateId),
    onSuccess: (_data, gateId) => {
      queryClient.invalidateQueries({ queryKey: gatesQueryKey(projectId) });
      return queryClient.invalidateQueries({ queryKey: gateQueryKey(projectId, gateId) });
    },
  });
}

// File a fix issue for a failed gating case and block the gate (#735,
// VG-FR-009/VG-FR-010, VG-US-006), mirroring useSignOffGate. The mutation resolves the
// FixIssueRecord for BOTH a 201 complete and a 207 link_pending outcome (the api
// call does not throw on 207), so the panel branches on `record.linkStatus`. On
// success (either outcome) the gate + gates queries are invalidated so the
// gate-state panel re-reads its still-blocked state, and the bench's testbench
// plan is invalidated so the case list and notes refetch (a failed case keeps the
// gate non-passable regardless of the link's outcome). A real failure (422 / 409 /
// 400) rejects and the caller surfaces the message; no invalidation runs.
export function useFileFixIssue(projectId: string, benchId: number, gateId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: FileFixIssueRequest) => api.fileFixIssue(projectId, gateId, body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: gateQueryKey(projectId, gateId) });
      queryClient.invalidateQueries({ queryKey: gatesQueryKey(projectId) });
      queryClient.invalidateQueries({ queryKey: testbenchPlanQueryKey(projectId, benchId) });
    },
  });
}

// Reset all operator regroupings (#728); the effective gates revert to the
// externally-authored work-units.json gates.
export function useResetGateOverrides(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.resetGateOverrides(projectId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: gatesQueryKey(projectId) });
    },
  });
}
