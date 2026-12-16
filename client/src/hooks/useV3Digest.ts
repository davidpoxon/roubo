import { useCallback, useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as api from "../lib/api";

// The digest of a v3 delivery (DCB-WU-003): what changed since the operator
// last viewed it, from GET .../delivery/v3/digest. It keeps the rules of the
// digest of the old contract (see useDeliveryDigest):
//
// The digest is read once each time the `digest` screen opens. Its key is not
// under the bench's delivery key, so a delivery frame does not read it again,
// and a change that the operator watches arrive does not join a digest that is
// on screen already.
//
// When the digest lists nothing (before the first view too) and its log held
// each event above the last view, the screen marks the delivery seen at once,
// and as it closes, or the page is hidden, it marks it seen at the current seq
// of the record. A digest that lists changes stays until the operator marks it
// seen, and so does a digest whose log lost some of those events (`complete:
// false`), since it cannot list them all. On that mark the screen marks the
// delivery seen at the later of the digest's seq and the record's (POST
// .../v3/digest/seen) and reads the digest again, which then lists nothing.

export function v3DigestQueryKey(projectId: string, benchId: number) {
  return ["delivery-v3-digest", projectId, benchId] as const;
}

export function useV3Digest(projectId: string, benchId: number, currentSeq: number) {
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
  // Whether the digest on screen lists changes, which hold the last view back.
  const showing = useRef(true);
  const latestSeq = useRef(currentSeq);
  useEffect(() => {
    latestSeq.current = currentSeq;
  }, [currentSeq]);

  const markSeen = useCallback(
    (seq: number) => {
      if (markedSeq.current !== null && seq <= markedSeq.current) return;
      markedSeq.current = seq;
      api.markDeliveryV3DigestSeen(projectId, benchId, seq).catch(() => {
        // The next open marks it again.
      });
    },
    [projectId, benchId],
  );

  const seen = useMutation({
    mutationFn: (seq: number) => api.markDeliveryV3DigestSeen(projectId, benchId, seq),
    onSuccess: (_result, seq) => {
      showing.current = false;
      markedSeq.current = Math.max(markedSeq.current ?? seq, seq);
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: v3DigestQueryKey(projectId, benchId) }),
  });
  const data = digest.data;
  const { mutate } = seen;
  const markDigestSeen = useCallback(() => {
    if (data === undefined) return;
    mutate(Math.max(data.seq, latestSeq.current));
  }, [data, mutate]);

  // An empty, complete digest moves the last view up to this one: a digest
  // read for this visit, never one that is being read again.
  const fetching = digest.isFetching;
  useEffect(() => {
    if (data === undefined || fetching) return;
    if (data.lastViewedSeq !== null) {
      markedSeq.current = Math.max(markedSeq.current ?? data.lastViewedSeq, data.lastViewedSeq);
    }
    showing.current = data.entries.length > 0 || !data.complete;
    if (!showing.current) markSeen(Math.max(data.seq, latestSeq.current));
  }, [data, fetching, markSeen]);

  // As the screen closes, or the page is hidden, the events that arrived
  // while no digest was on screen were seen.
  const loaded = data !== undefined;
  useEffect(() => {
    if (!loaded) return undefined;
    const leave = () => {
      if (!showing.current) markSeen(latestSeq.current);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") leave();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      leave();
    };
  }, [loaded, markSeen]);

  return { digest, seen, markDigestSeen };
}
