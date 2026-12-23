import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MigrationStatusResponse } from "@roubo/shared";
import * as api from "../lib/api";

const MIGRATION_STATUS_KEY = ["migration-status"] as const;

// The migration runs before the server listens, so its banner is settled when
// the window opens: one fetch per window is enough.
export function useMigrationStatus() {
  return useQuery({
    queryKey: MIGRATION_STATUS_KEY,
    queryFn: api.fetchMigrationStatus,
    staleTime: Infinity,
  });
}

export function useDismissMigrationBanner() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (at: string) => api.dismissMigrationBanner(at),
    onSuccess: () => {
      queryClient.setQueryData<MigrationStatusResponse>(MIGRATION_STATUS_KEY, { banner: null });
    },
    // The server refuses the key of a banner that a later migration replaced.
    // Read the status again, so the window shows the banner that is current.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: MIGRATION_STATUS_KEY });
    },
  });
}
