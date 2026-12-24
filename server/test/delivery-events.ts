import { DELIVERY_EVENT_HOOK_PATH } from "@roubo/shared/delivery-bench";

/** Post `events` to the event route of a running server, as the delivery tooling does. */
export function postDeliveryEvents(
  origin: string,
  token: string,
  events: unknown[],
  bench = { projectId: "demo", id: 1 },
): Promise<Response> {
  return fetch(
    `${origin}${DELIVERY_EVENT_HOOK_PATH}?projectId=${bench.projectId}&benchId=${bench.id}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ events }),
    },
  );
}
