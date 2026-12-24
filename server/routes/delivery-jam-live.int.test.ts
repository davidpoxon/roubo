// A jam event raises the bench's delivery-jam notification, through the real
// ingest path (SB-TC-047, SB-FR-019, SB-US-007).
//
// What runs for real: an HTTP server on a loopback port with the delivery
// event route (routes/delivery-hooks.ts) and its body parser, the notification
// stream (routes/notifications.ts and services/sse.ts), the delivery token
// check, the bench's event log, the record loader over a record in a bench
// workspace on disk, the jam rule (services/delivery-jam.ts) and the
// notification store (services/notification.ts). The tooling posts a
// `unit.changed` with status `held`, the jam word of the delivery observation
// contract, and the test reads the bench's notifications and the frame that the
// stream sends the client.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BenchNotification } from "@roubo/shared";
import { getNotifications } from "../services/notification.js";
import notificationsRouter from "./notifications.js";
import { deliveryRecord as fixtureRecord, deliveryEventNow } from "../../shared/test/delivery.js";
import { openNotificationsStream } from "../test/notifications-stream.js";
import { useLiveDelivery } from "../test/live-delivery.js";

const PROJECT_ID = "demo";
const BENCH_ID = 1;

const live = useLiveDelivery({ "/api/notifications": notificationsRouter });
let stream: AbortController;

const unitChanged = (seq: number, unitId: string, status: string) =>
  deliveryEventNow(seq, "unit.changed", { status }, unitId);

const jamsOf = (notifications: readonly BenchNotification[]) =>
  notifications.filter((n) => n.type === "delivery-jam");

beforeEach(() => {
  stream = new AbortController();
});

afterEach(() => {
  stream.abort();
});

describe("Jam notification over the live event path", () => {
  it("SB-TC-047 a posted unit.changed that holds B raises a delivery-jam notification for B, and one that resumes B clears it", async () => {
    const frames = await openNotificationsStream(live.origin, stream.signal);
    expect(jamsOf(getNotifications(live.bench))).toEqual([]);

    // Step 1: the tooling posts a jam event for B with the token.
    const first = fixtureRecord().last_event_seq + 1;
    const jammed = await live.post([unitChanged(first, "B", "held")]);
    expect(jammed.status).toBe(202);
    expect(await jammed.json()).toEqual({ acceptedSeq: first });

    // The bench's notifications hold one delivery-jam, for B, that needs action.
    const jams = jamsOf(getNotifications(live.bench));
    expect(jams).toHaveLength(1);
    expect(jams[0]).toMatchObject({
      type: "delivery-jam",
      priority: "action-needed",
      dedupeKey: "B",
      metadata: { unitId: "B", status: "held" },
    });

    // The stream sends the client the bench's notifications with it.
    await vi.waitFor(
      () => {
        const last = frames.at(-1);
        expect(last).toMatchObject({ projectId: PROJECT_ID, benchId: BENCH_ID });
        expect(jamsOf(last?.notifications ?? []).map((n) => n.dedupeKey)).toEqual(["B"]);
      },
      { timeout: 2000 },
    );

    // A second jam event for B updates its notification rather than adding one.
    const again = await live.post([unitChanged(first + 1, "B", "jammed")]);
    expect(again.status).toBe(202);
    expect(jamsOf(getNotifications(live.bench))).toHaveLength(1);
    expect(jamsOf(getNotifications(live.bench))[0].metadata).toEqual({
      unitId: "B",
      status: "jammed",
    });

    // Step 2: B resumes, and its notification goes.
    const resumed = await live.post([unitChanged(first + 2, "B", "running")]);
    expect(resumed.status).toBe(202);
    expect(jamsOf(getNotifications(live.bench))).toEqual([]);
    await vi.waitFor(
      () => {
        expect(jamsOf(frames.at(-1)?.notifications ?? [])).toEqual([]);
      },
      { timeout: 2000 },
    );
  });
});
