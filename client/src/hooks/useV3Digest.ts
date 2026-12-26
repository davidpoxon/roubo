import { useCallback, useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as api from "../lib/api";

// The digest of a v3 delivery (DCB-WU-003): what changed since the operator
// last viewed it, from GET .../delivery/v3/digest.
//
// The digest is read once each time the `digest` screen opens, also on the
// return from another tab of the bench. Its key is not
// under the bench's delivery key, so a delivery frame does not read it again,
// and a change that arrives while the digest is on screen does not join it.
//
// Each mark stores the seq of the digest on screen, the last seq it covered,
// and never the seq of the record. The `digest` screen takes the place of the
// board, so an event that arrives while it is open was not seen: the next
// digest lists it.
//
// When the digest lists nothing (before the first view too) and its log held
// each event above the last view, the screen marks the delivery seen at once.
// A digest that lists changes stays until the operator marks it seen, and so
// does a digest whose log lost some of those events (`complete: false`),
// since it cannot list them all. On that mark the screen marks the delivery
// seen (POST .../v3/digest/seen) and reads the digest again, which then lists
// only what arrived after the digest that was marked.

export function v3DigestQueryKey(projectId: string, benchId: number) {
  return ["delivery-v3-digest", projectId, benchId] as const;
}

export function useV3Digest(projectId: string, benchId: number) {
  const queryClient = useQueryClient();
  const digest = useQuery({
    queryKey: v3DigestQueryKey(projectId, benchId),
    queryFn: () => api.fetchDeliveryV3Digest(projectId, benchId),
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnMount: "always",
    // A digest is read for one visit of the screen. None is kept for the
    // next visit, so the screen never acts on the digest of an earlier one.
    gcTime: 0,
  });

  // The highest seq this screen has marked seen, or the server holds.
  const markedSeq = useRef<number | null>(null);

  const seen = useMutation({
    mutationFn: (seq: number) => api.markDeliveryV3DigestSeen(projectId, benchId, seq),
    onSuccess: (_result, seq) => {
      markedSeq.current = Math.max(markedSeq.current ?? seq, seq);
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: v3DigestQueryKey(projectId, benchId) }),
  });
  const data = digest.data;
  const { mutate } = seen;
  const markDigestSeen = useCallback(() => {
    if (data === undefined) return;
    mutate(data.seq);
  }, [data, mutate]);

  // An empty, complete digest moves the last view up to its seq: a digest
  // read for this visit, never one that is being read again.
  const fetching = digest.isFetching;
  useEffect(() => {
    if (data === undefined || fetching) return;
    if (data.lastViewedSeq !== null) {
      markedSeq.current = Math.max(markedSeq.current ?? data.lastViewedSeq, data.lastViewedSeq);
    }
    if (data.entries.length > 0 || !data.complete) return;
    if (markedSeq.current !== null && data.seq <= markedSeq.current) return;
    markedSeq.current = data.seq;
    api.markDeliveryV3DigestSeen(projectId, benchId, data.seq).catch(() => {
      // The next open marks it again.
    });
  }, [data, fetching, projectId, benchId]);

  return { digest, seen, markDigestSeen };
}
