// A raised decision raises the bench's delivery-decision notification, through
// the real ingest path (SB-TC-036, SB-FR-014, SB-US-005).
//
// What runs for real: an HTTP server on a loopback port with the delivery
// event route (routes/delivery-hooks.ts) and its body parser, the notification
// stream (routes/notifications.ts and services/sse.ts), the delivery token
// check, the bench's event log, the record loader over a record in a bench
// workspace on disk, the decision rule (services/delivery-decision.ts) and the
// notification store (services/notification.ts). The tooling posts
// `decision.raised` events, and the test reads the bench's notifications and
// the frames that the stream sends the client.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BenchNotification } from "@roubo/shared";
import { getNotifications } from "../services/notification.js";
import notificationsRouter from "./notifications.js";
import {
  deliveryRecord as fixtureRecord,
  deliveryEventNow,
  decisionRaised,
} from "../../shared/test/delivery.js";
import { openNotificationsStream } from "../test/notifications-stream.js";
import { useLiveDelivery } from "../test/live-delivery.js";

const PROJECT_ID = "demo";
const BENCH_ID = 1;

const live = useLiveDelivery({ "/api/notifications": notificationsRouter });
let stream: AbortController;

const decisionEvent = (seq: number, type: string, payload: Record<string, unknown>) =>
  deliveryEventNow(seq, type, payload, "B");

const raised = (seq: number, decisionId: string) =>
  decisionRaised(seq, decisionId, "B", { ts: new Date().toISOString() });

const decisionsOf = (notifications: readonly BenchNotification[]) =>
  notifications.filter((n) => n.type === "delivery-decision");

beforeEach(() => {
  stream = new AbortController();
});

afterEach(() => {
  stream.abort();
});

describe("Decision notification over the live event path", () => {
  it("SB-TC-036 a posted decision.raised raises one delivery-decision notification per decision, deduplicated by the decision id", async () => {
    const frames = await openNotificationsStream(live.origin, stream.signal);
    expect(decisionsOf(getNotifications(live.bench))).toEqual([]);

    // Step 1: the tooling raises a decision with the token.
    const first = fixtureRecord().last_event_seq + 1;
    const posted = await live.post([raised(first, "decision-3")]);
    expect(posted.status).toBe(202);
    expect(await posted.json()).toEqual({ acceptedSeq: first });

    const decisions = decisionsOf(getNotifications(live.bench));
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({
      type: "delivery-decision",
      priority: "action-needed",
      dedupeKey: "decision-3",
      metadata: {
        decisionId: "decision-3",
        question: "Question of decision-3?",
        unitId: "B",
      },
    });
    await vi.waitFor(
      () => {
        const last = frames.at(-1);
        expect(last).toMatchObject({ projectId: PROJECT_ID, benchId: BENCH_ID });
        expect(decisionsOf(last?.notifications ?? []).map((n) => n.dedupeKey)).toEqual([
          "decision-3",
        ]);
      },
      { timeout: 2000 },
    );

    // Step 2: a repeated event for the same decision adds no notification.
    const repeated = await live.post([raised(first + 1, "decision-3")]);
    expect(repeated.status).toBe(202);
    expect(decisionsOf(getNotifications(live.bench))).toHaveLength(1);

    // Step 3: a second decision adds its own.
    const second = await live.post([raised(first + 2, "decision-4")]);
    expect(second.status).toBe(202);
    expect(decisionsOf(getNotifications(live.bench)).map((n) => n.dedupeKey)).toEqual([
      "decision-3",
      "decision-4",
    ]);
    await vi.waitFor(
      () => {
        expect(decisionsOf(frames.at(-1)?.notifications ?? []).map((n) => n.dedupeKey)).toEqual([
          "decision-3",
          "decision-4",
        ]);
      },
      { timeout: 2000 },
    );

    // An answer settles the decision and dismisses its notification.
    const answered = await live.post([
      decisionEvent(first + 3, "decision.answered", {
        decision_id: "decision-3",
        answer: "one",
      }),
    ]);
    expect(answered.status).toBe(202);
    expect(decisionsOf(getNotifications(live.bench)).map((n) => n.dedupeKey)).toEqual([
      "decision-4",
    ]);
  });
});
