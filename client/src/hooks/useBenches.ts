import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type { DeliveryAgentParams, SpecBenchBindMode, SpecBenchDecisionMode } from "@roubo/shared";
import * as api from "../lib/api";
import { useHeldAnswer } from "./useHeldAnswer";
import { useToast } from "./useToast";

function hasActiveOperation(benches: { status: string }[] | undefined): boolean {
  return !!benches?.some((b) => b.status === "clearing" || b.status === "preparing");
}

/** The key of the read of all benches. */
export const ALL_BENCHES_KEY = ["benches"];

// Each read below holds its last answer while it reads again, so a page that
// shows "not there" or an error does not go back to loading every 5 seconds
// (useHeldAnswer).

export function useAllBenches() {
  return useHeldAnswer(
    useQuery({
      queryKey: ALL_BENCHES_KEY,
      queryFn: api.fetchAllBenches,
      refetchInterval: (query) => (hasActiveOperation(query.state.data) ? 1000 : 5000),
    }),
  );
}

// When projectId is undefined, intentionally fetches all benches so the dashboard
// can display a cross-project overview. This is not dormant when projectId is missing.
export function useProjectBenches(projectId: string | undefined) {
  return useHeldAnswer(
    useQuery({
      queryKey: projectId ? ["benches", projectId] : ALL_BENCHES_KEY,
      queryFn: () => (projectId ? api.fetchBenches(projectId) : api.fetchAllBenches()),
      refetchInterval: (query) => (hasActiveOperation(query.state.data) ? 1000 : 5000),
    }),
  );
}

export function useBenchDetail(projectId: string, benchId: number) {
  return useHeldAnswer(
    useQuery({
      queryKey: ["bench", projectId, benchId],
      queryFn: () => api.fetchBench(projectId, benchId),
      refetchInterval: (query) => {
        const status = query.state.data?.status;
        return status === "clearing" || status === "preparing" ? 1000 : 5000;
      },
    }),
  );
}

export function useCreateBench() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      projectId,
      branch,
      externalId,
      branchConflictResolution,
      variant,
      focusedSpecPath,
      deliveryMode,
      decisionMode,
      agentPluginId,
      agentParams,
    }: {
      projectId: string;
      branch?: string;
      externalId?: string;
      branchConflictResolution?: "resume" | "new";
      variant?: "testbench" | "specbench";
      focusedSpecPath?: string;
      deliveryMode?: SpecBenchBindMode;
      decisionMode?: SpecBenchDecisionMode;
      agentPluginId?: string;
      agentParams?: DeliveryAgentParams;
    }) =>
      api.createBench(projectId, {
        branch,
        externalId,
        branchConflictResolution,
        variant,
        focusedSpecPath,
        deliveryMode,
        decisionMode,
        agentPluginId,
        agentParams,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["benches"] });
      queryClient.invalidateQueries({ queryKey: ["project-items"] });
    },
  });
}

export function useCleanupAndRetryBench() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ projectId, benchId }: { projectId: string; benchId: number }) =>
      api.cleanupAndRetryBench(projectId, benchId),
    onSuccess: (_, vars) => {
      queryClient.invalidateQueries({ queryKey: ["benches"] });
      queryClient.invalidateQueries({ queryKey: ["bench", vars.projectId, vars.benchId] });
    },
  });
}

export function useRestartBenchWithConfig() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ projectId, benchId }: { projectId: string; benchId: number }) =>
      api.restartBenchWithConfig(projectId, benchId),
    onSuccess: (_, vars) => {
      queryClient.invalidateQueries({ queryKey: ["benches"] });
      queryClient.invalidateQueries({ queryKey: ["bench", vars.projectId, vars.benchId] });
    },
  });
}

export function useTeardownBench() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      projectId,
      benchId,
      removeWorkspace,
      force,
    }: {
      projectId: string;
      benchId: number;
      removeWorkspace?: boolean;
      force?: boolean;
    }) => api.teardownBench(projectId, benchId, removeWorkspace, force),
    onSuccess: (bench) => {
      queryClient.invalidateQueries({ queryKey: ["benches"] });
      queryClient.invalidateQueries({ queryKey: ["bench", bench.projectId, bench.id] });
    },
  });
}

export function useStartBench() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ projectId, benchId }: { projectId: string; benchId: number }) =>
      api.startBench(projectId, benchId),
    onSuccess: (_, vars) => {
      queryClient.invalidateQueries({ queryKey: ["benches"] });
      queryClient.invalidateQueries({ queryKey: ["bench", vars.projectId, vars.benchId] });
    },
  });
}

/** Shows why a Stop failed, for example the text of Docker when it does not run (#2052). */
function useStopFailedToast() {
  const { addToast } = useToast();
  return (err: Error) => addToast(`Stop failed: ${err.message}`, { duration: 8000 });
}

export function useStopBench() {
  const queryClient = useQueryClient();
  const onError = useStopFailedToast();
  return useMutation({
    onError,
    mutationFn: ({ projectId, benchId }: { projectId: string; benchId: number }) =>
      api.stopBench(projectId, benchId),
    onSuccess: (_, vars) => {
      queryClient.invalidateQueries({ queryKey: ["benches"] });
      queryClient.invalidateQueries({ queryKey: ["bench", vars.projectId, vars.benchId] });
    },
  });
}

export function useStartComponent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      projectId,
      benchId,
      component,
    }: {
      projectId: string;
      benchId: number;
      component: string;
    }) => api.startComponent(projectId, benchId, component),
    onSuccess: (_, vars) => {
      queryClient.invalidateQueries({ queryKey: ["benches"] });
      queryClient.invalidateQueries({ queryKey: ["bench", vars.projectId, vars.benchId] });
    },
  });
}

export function useStopComponent() {
  const queryClient = useQueryClient();
  const onError = useStopFailedToast();
  return useMutation({
    onError,
    mutationFn: ({
      projectId,
      benchId,
      component,
    }: {
      projectId: string;
      benchId: number;
      component: string;
    }) => api.stopComponent(projectId, benchId, component),
    onSuccess: (_, vars) => {
      queryClient.invalidateQueries({ queryKey: ["benches"] });
      queryClient.invalidateQueries({ queryKey: ["bench", vars.projectId, vars.benchId] });
    },
  });
}

export function useDismissBenchNotifications() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ projectId, benchId }: { projectId: string; benchId: number }) =>
      api.dismissBenchNotifications(projectId, benchId),
    onSuccess: (_, vars) => {
      queryClient.invalidateQueries({ queryKey: ["benches"] });
      queryClient.invalidateQueries({ queryKey: ["bench", vars.projectId, vars.benchId] });
    },
  });
}

export function useDismissNotification() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      projectId,
      benchId,
      notificationId,
    }: {
      projectId: string;
      benchId: number;
      notificationId: string;
    }) => api.dismissNotification(projectId, benchId, notificationId),
    onSuccess: (_, vars) => {
      queryClient.invalidateQueries({ queryKey: ["benches"] });
      queryClient.invalidateQueries({ queryKey: ["bench", vars.projectId, vars.benchId] });
    },
  });
}

/** Note that the user saw a wait in its terminal. The wait itself goes on. */
export function useMarkWaitSeen() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      projectId,
      benchId,
      notificationId,
    }: {
      projectId: string;
      benchId: number;
      notificationId: string;
    }) => api.markWaitSeen(projectId, benchId, notificationId),
    onSuccess: (_, vars) => {
      queryClient.invalidateQueries({ queryKey: ["benches"] });
      queryClient.invalidateQueries({ queryKey: ["bench", vars.projectId, vars.benchId] });
    },
  });
}
