import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import * as api from "../lib/api";
import { ApiError } from "../lib/api";
import { invalidateIssueSourceQueries } from "../lib/issue-source-queries";
import { useHeldAnswer } from "./useHeldAnswer";
import { useToast } from "./useToast";

const PLUGINS_KEY = ["plugins"] as const;
const PLUGIN_REFETCH_MS = 5000;
const CONNECTION_STATUS_KEY_PREFIX = "plugin-connection-status";

export function connectionStatusQueryKey(pluginId: string): readonly [string, string] {
  return [CONNECTION_STATUS_KEY_PREFIX, pluginId];
}

export function usePlugins() {
  return useHeldAnswer(
    useQuery({
      queryKey: PLUGINS_KEY,
      queryFn: api.fetchPlugins,
      refetchInterval: PLUGIN_REFETCH_MS,
      refetchOnWindowFocus: true,
    }),
  );
}

// A plugin action changes the plugin list, and what each project shows from
// the plugin: the integration of a project carries the status of its plugin,
// and stays fresh for 30 seconds (#1873).
function refreshAfterPluginAction(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: PLUGINS_KEY });
  invalidateIssueSourceQueries(queryClient);
}

/** `refreshAfterPluginAction` for a component that refreshes at a time of its own. */
export function useRefreshAfterPluginAction(): () => void {
  const queryClient = useQueryClient();
  return () => refreshAfterPluginAction(queryClient);
}

function asErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return fallback;
}

// HR-FR-010: a removal refused while a bench uses the plugin carries a notice
// that names each bench and says what to do; show it rather than the error.
function pluginInUseNotice(err: unknown): string | null {
  if (!(err instanceof ApiError) || err.code !== "plugin-in-use") return null;
  const notice = (err.details as { notice?: unknown } | undefined)?.notice;
  return typeof notice === "string" && notice.length > 0 ? notice : null;
}

/**
 * An enable that fails changes the status of the plugin too: the server leaves
 * the plugin errored. A caller that shows the failure in a place that the new
 * status takes away sets `refreshOnFailure` to false, and refreshes when the
 * user has read it (#1889).
 */
export function useEnablePlugin({ refreshOnFailure = true } = {}) {
  const queryClient = useQueryClient();
  const { addToast } = useToast();
  return useMutation({
    mutationFn: (pluginId: string) => api.enablePlugin(pluginId),
    onSuccess: () => {
      refreshAfterPluginAction(queryClient);
    },
    onError: (err) => {
      if (refreshOnFailure) refreshAfterPluginAction(queryClient);
      addToast(asErrorMessage(err, "Failed to enable plugin."));
    },
  });
}

export function useDisablePlugin() {
  const queryClient = useQueryClient();
  const { addToast } = useToast();
  return useMutation({
    mutationFn: (pluginId: string) => api.disablePlugin(pluginId),
    onSuccess: () => {
      refreshAfterPluginAction(queryClient);
    },
    onError: (err) => {
      addToast(asErrorMessage(err, "Failed to disable plugin."));
    },
  });
}

export function useRestartPlugin() {
  const queryClient = useQueryClient();
  const { addToast } = useToast();
  return useMutation({
    mutationFn: (pluginId: string) => api.restartPlugin(pluginId),
    onSuccess: () => {
      refreshAfterPluginAction(queryClient);
    },
    onError: (err) => {
      addToast(asErrorMessage(err, "Failed to restart plugin."));
    },
  });
}

// #758: reinstall a bundled plugin into the shared ~/.roubo/plugins/
// location so OS-level docker isolation can engage. Invalidates the plugins
// query so the card re-renders as the now-user copy (and the isolation notice
// clears once the docker tier engages).
export function useReinstallShared() {
  const queryClient = useQueryClient();
  const { addToast } = useToast();
  return useMutation({
    mutationFn: (pluginId: string) => api.reinstallPluginShared(pluginId),
    onSuccess: () => {
      refreshAfterPluginAction(queryClient);
    },
    onError: (err) => {
      addToast(asErrorMessage(err, "Failed to reinstall plugin in the shared location."));
    },
  });
}

export function useUninstallPlugin() {
  const queryClient = useQueryClient();
  const { addToast } = useToast();
  return useMutation({
    mutationFn: (pluginId: string) => api.uninstallPlugin(pluginId),
    onSuccess: () => {
      refreshAfterPluginAction(queryClient);
    },
    onError: (err) => {
      addToast(pluginInUseNotice(err) ?? asErrorMessage(err, "Failed to uninstall plugin."));
    },
  });
}

export function usePluginLogs(pluginId: string, file: "current" | "previous", enabled: boolean) {
  return useQuery({
    queryKey: ["plugin-logs", pluginId, file],
    queryFn: () => api.fetchPluginLogs(pluginId, file),
    enabled,
    refetchOnWindowFocus: false,
    staleTime: 0,
  });
}

// IP-WU-011: two-stage install. Errors are surfaced inline by the dialog (no
// global toast), so we deliberately omit onError handlers on preview/cancel.
export function useInstallPluginPreview() {
  return useMutation({
    mutationFn: (body: { source: "git" | "local"; value: string }) =>
      api.previewInstallPlugin(body),
  });
}

export function useInstallPluginConfirm() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (stagingToken: string) => api.confirmInstallPlugin(stagingToken),
    onSuccess: () => {
      refreshAfterPluginAction(queryClient);
    },
  });
}

export function useInstallPluginCancel() {
  return useMutation({
    mutationFn: (stagingToken: string) => api.cancelInstallPlugin(stagingToken),
  });
}

// #656 (CP-FR-011 / CP-FR-012): read the consent status for a plugin
// (declared permissions, first-party flag, and whether consent has been
// granted). Consumed before a component plugin is allowed to run.
const CONSENT_KEY_PREFIX = "plugin-consent";

export function consentQueryKey(pluginId: string): readonly [string, string] {
  return [CONSENT_KEY_PREFIX, pluginId];
}

export function useConsentStatus(pluginId: string, enabled = true) {
  return useQuery({
    queryKey: consentQueryKey(pluginId),
    queryFn: () => api.fetchPluginConsent(pluginId),
    enabled,
    refetchOnWindowFocus: false,
  });
}

export function useGrantConsent() {
  const queryClient = useQueryClient();
  const { addToast } = useToast();
  return useMutation({
    mutationFn: ({
      pluginId,
      acknowledgedCategories,
    }: {
      pluginId: string;
      acknowledgedCategories: string[];
    }) => api.grantPluginConsent(pluginId, acknowledgedCategories),
    onSuccess: (_data, { pluginId }) => {
      void queryClient.invalidateQueries({ queryKey: consentQueryKey(pluginId) });
    },
    onError: (err) => {
      addToast(asErrorMessage(err, "Failed to record consent."));
    },
  });
}

// IP-WU-050: read the cached connection-status for a plugin. Renders the cached
// value synchronously and never fires its own background poll: re-fetches
// only when an opportunistic trigger (PluginsTab / Configure modal / cut list
// mount) invalidates or prefetches the query.
export function useConnectionStatus(pluginId: string, enabled: boolean) {
  return useQuery({
    queryKey: connectionStatusQueryKey(pluginId),
    queryFn: () => api.fetchConnectionStatus(pluginId),
    enabled,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
}

// IP-WU-050: opportunistic re-check. On mount (and whenever the set of enabled
// plugin ids changes) fire a single `getConnectionStatus` RPC per enabled
// plugin. Disabled plugins are skipped. No setInterval/setTimeout. Per-plugin
// in-flight dedup is enforced by the plugin-manager singleton (IP-WU-044), so
// near-simultaneous triggers (e.g. tab + cut list) coalesce server-side.
export function useOpportunisticRecheckOnMount(enabledIds: readonly string[]): void {
  const queryClient = useQueryClient();
  // Depend on the joined id list so re-renders that hand us a fresh array
  // reference with the same contents don't re-fire the RPC. Callers should
  // pass a memoized array, but this guard keeps us safe either way.
  const idsKey = enabledIds.join(",");
  useEffect(() => {
    if (!idsKey) return;
    for (const id of idsKey.split(",")) {
      void queryClient.fetchQuery({
        queryKey: connectionStatusQueryKey(id),
        queryFn: () => api.fetchConnectionStatus(id),
        staleTime: 0,
      });
    }
  }, [idsKey, queryClient]);
}
