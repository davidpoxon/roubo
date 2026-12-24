import type { BenchNotification } from "../types.js";

/** A notification of a bench, raised now. */
export function makeNotification(
  priority: BenchNotification["priority"],
  type: BenchNotification["type"] = "agent-waiting",
  id = "1",
): BenchNotification {
  return { id, type, priority, createdAt: new Date().toISOString() };
}
