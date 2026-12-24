import type { InputChangedEvent } from "@roubo/shared";

/** The `input-changed` events of what a client stream got. */
export function inputEventsOf(streamed: unknown[]): InputChangedEvent[] {
  return streamed.filter(
    (event): event is InputChangedEvent => (event as { type?: string }).type === "input-changed",
  );
}
