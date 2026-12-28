// The held control read of a Spec Bench (SB-FR-041): GET
// /api/hooks/delivery-controls with a `wait` and nothing to serve waits here.
// The server keeps one waiter per bench in memory. A write to the control store
// (delivery-v3/control-store.ts) wakes it. A second waiter for the same bench
// ends the first as superseded. A token revoke or a new token ends it as
// revoked (see delivery-token-registry.ts), and a server shutdown ends every
// waiter.
import type { Bench } from "@roubo/shared";

interface ControlWaiter {
  end(reason: DeliveryControlWaitEnd): void;
}

// The one held control read per bench.
const waiters = new Map<string, ControlWaiter>();

function benchKey(projectId: string, benchId: number): string {
  return `${projectId}:${benchId}`;
}

/**
 * Why a held control read ended:
 *   control     a control was issued for the bench
 *   timeout     the wait ran out
 *   superseded  a second held read for the same bench took its place
 *   revoked     the bench's token was revoked or replaced
 *   shutdown    the server is shutting down
 *   closed      the reader went away, so nothing answers it
 */
export type DeliveryControlWaitEnd =
  "control" | "timeout" | "superseded" | "revoked" | "shutdown" | "closed";

export interface DeliveryControlWait {
  /** Settles once, with the first reason the wait ended for. */
  done: Promise<DeliveryControlWaitEnd>;
  /** Ends the wait as `closed`: the reader went away. */
  cancel(): void;
}

/**
 * Holds a control read of the bench for up to `waitMs`. A held read of the
 * same bench ends at once as `superseded`. The caller reads the controls
 * first: this waits for the next one only.
 */
export function waitForDeliveryControl(bench: Bench, waitMs: number): DeliveryControlWait {
  const key = benchKey(bench.projectId, bench.id);
  waiters.get(key)?.end("superseded");
  let settle: (reason: DeliveryControlWaitEnd) => void = () => undefined;
  const done = new Promise<DeliveryControlWaitEnd>((resolve) => {
    settle = resolve;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waiter: ControlWaiter = {
    end(reason) {
      if (waiters.get(key) === waiter) waiters.delete(key);
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      settle(reason);
    },
  };
  waiters.set(key, waiter);
  timer = setTimeout(() => waiter.end("timeout"), waitMs);
  return { done, cancel: () => waiter.end("closed") };
}

/** Whether a control read of the bench is held. */
export function hasDeliveryControlWaiter(bench: Bench): boolean {
  return waiters.has(benchKey(bench.projectId, bench.id));
}

/** Ends the bench's held control read, if any, for the reason given. */
export function releaseDeliveryControlWaiter(
  bench: Pick<Bench, "projectId" | "id">,
  reason: DeliveryControlWaitEnd,
): void {
  waiters.get(benchKey(bench.projectId, bench.id))?.end(reason);
}

/** Ends every held control read as `shutdown`. */
export function releaseDeliveryControlWaiters(): void {
  for (const waiter of [...waiters.values()]) waiter.end("shutdown");
}
