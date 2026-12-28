// The delivery session's endpoints, mounted under /api/hooks beside the other
// hook endpoints (SB-FR-007, SB-FR-008, SB-NFR-001).
//
//   POST /delivery-event?projectId=<id>&benchId=<n>
//     body: one delivery event envelope, or a batch { events: [envelope, ...] }
//     -> 202 { acceptedSeq }: the batch is appended to the bench's event log
//            (services/delivery-v3/event-log.ts), and a delivery frame goes out
//            on GET /api/notifications/stream. `acceptedSeq` is the highest seq
//            the log accepted. The log refuses no event because of a gap, and
//            drops a repeat. The record holds each fact of the view, so an event
//            changes no view: the timeline and the digest read the log
//        401 UNAUTHORIZED: no bearer token, or not the current token of the
//            bench the query names (another bench's token included). Also when
//            the query names no Spec Bench, so a caller without a token learns
//            nothing about which benches exist
//        400 INVALID_EVENT: an event fails the event type of contract 3 (`field`
//            names the field, `index` the event), names another delivery than the
//            first event, or the batch is not a wrapper with an `events` array (a
//            bare array included), or is empty or over DELIVERY_EVENT_LOG_MAX
//            events
//        413 PAYLOAD_TOO_LARGE: the body is over DELIVERY_EVENT_BODY_LIMIT
//     Every refusal applies nothing.
//
// The route reads its body with its own JSON parser, deliveryEventBodyParser,
// which the server mounts ahead of the global 210 KB parser: a full batch of
// DELIVERY_EVENT_LOG_MAX events is larger than 210 KB, so under the global
// limit it would never reach the route.
//
//   GET /delivery-controls?projectId=<id>&benchId=<n>&after=<control_seq>&wait=<ms>
//     -> 200 DeliveryV3ControlReadResponse {controls, latestSeq}: each control
//            of the delivery of the bench's record above `after` (absent: 0), in
//            control_seq order, and the last control_seq of that delivery (0
//            before any), from the control store
//            (services/delivery-v3/control-store.ts). A read removes no control:
//            one leaves only once the `controls.handled_seq` of the record has
//            reached it. With no control above `after` and a `wait` above 0
//            (absent: 0), the read is held until a control is written, then
//            answers with it, or until the wait ends, then answers with an empty
//            list (SB-FR-041). A server shutdown, and a second held read for the
//            same bench, answer a held read with an empty list too: a bench holds
//            one read at a time. A reader that goes away drops its hold. A bench
//            with no record of contract 3 has no control, and its read is held
//            the same way
//        401 UNAUTHORIZED: as POST /delivery-event, checked before the query,
//            and again when a held read ends: a revoked or replaced token
//            ends it with 401
//        400 INVALID_QUERY + field: `after` is not a non-negative integer
//        400 INVALID_WAIT + field: `wait` is not an integer from 0 to
//            DELIVERY_CONTROL_WAIT_MAX_MS (25,000)
//     The query is open to more keys: a key this route does not know is
//     ignored.
//
// Nothing here is agent-specific: the session is whatever the launch executor
// started, and it presents the token its launch descriptor carried.
import express, { Router, type Request, type RequestHandler, type Response } from "express";
import rateLimit from "express-rate-limit";
import type { Bench } from "@roubo/shared";
import { DELIVERY_CONTROL_WAIT_MAX_MS, DELIVERY_EVENT_LOG_MAX } from "@roubo/shared/delivery-bench";
import {
  parseDeliveryV3Event,
  type DeliveryV3ControlReadResponse,
  type DeliveryV3Event,
} from "@roubo/shared/delivery-v3/contract";
import * as benchManager from "../services/bench-manager.js";
import { waitForDeliveryControl } from "../services/delivery-control-wait.js";
import { verifyDeliveryToken } from "../services/delivery-token-registry.js";
import {
  hasServableV3Control,
  readV3Controls,
  v3ControlLatestSeq,
} from "../services/delivery-v3/control-store.js";
import { ingestV3Events } from "../services/delivery-v3/event-log.js";
import {
  peekBenchV3DeliveryId,
  peekBenchV3Record,
} from "../services/delivery-v3/record-service.js";
import { broadcastDeliveryFrame } from "../services/sse.js";

const router = Router();

// The body limit of POST /delivery-event. An envelope's text fields are each
// bounded, and a realistic envelope is a few hundred bytes, so 2 MB carries a
// full batch of DELIVERY_EVENT_LOG_MAX events with room to spare.
export const DELIVERY_EVENT_BODY_LIMIT = "2mb";

const deliveryEventJson = express.json({ limit: DELIVERY_EVENT_BODY_LIMIT });

function isEntityTooLarge(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { type?: unknown }).type === "entity.too.large"
  );
}

// The JSON parser of POST /delivery-event. The server mounts it on that path
// before its global parser, which then finds the body read and skips it. A
// body over the limit gets a JSON 413 rather than the default error page.
export const deliveryEventBodyParser: RequestHandler = (req, res, next) => {
  void deliveryEventJson(req, res, (error?: unknown) => {
    if (isEntityTooLarge(error)) {
      res.status(413).json({
        error: `A delivery event body holds at most ${DELIVERY_EVENT_BODY_LIMIT}`,
        code: "PAYLOAD_TOO_LARGE",
      });
      return;
    }
    next(error);
  });
};

// A session posts an event per step, so the limit is wide.
const deliveryEventRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 1200,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

function queryString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

// The Spec Bench the query names, or undefined.
function queriedSpecBench(req: Request): Bench | undefined {
  const projectId = queryString(req.query.projectId);
  const benchText = queryString(req.query.benchId);
  if (projectId === undefined || benchText === undefined || !/^\d+$/.test(benchText)) {
    return undefined;
  }
  const bench = benchManager.getBench(projectId, Number(benchText));
  if (!bench || bench.variant !== "specbench" || !bench.focusedSpecPath) return undefined;
  return bench;
}

function bearerToken(req: Request): string | undefined {
  const header = req.get("authorization");
  const match = header === undefined ? null : /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1];
}

// The path of the field a validator error names: the part before its first
// colon, when there is one.
function fieldOf(error: string | undefined): string | undefined {
  if (error === undefined) return undefined;
  const colon = error.indexOf(":");
  return colon > 0 ? error.slice(0, colon) : undefined;
}

// The events a body carries: the `events` array of a batch wrapper, or the one
// envelope a body that is not a wrapper holds. Undefined for a bare array, or a
// wrapper whose `events` is not an array.
function batchOf(body: unknown): unknown[] | undefined {
  if (Array.isArray(body)) return undefined;
  if (typeof body === "object" && body !== null && "events" in body) {
    const events = (body as { events: unknown }).events;
    return Array.isArray(events) ? events : undefined;
  }
  return [body];
}

// Checks each event against the event type and adds the batch to the bench's
// log. No view state comes from it (DCB-FR-005).
function acceptBatch(bench: Bench, raw: unknown[], res: Response): void {
  const batch: DeliveryV3Event[] = [];
  for (const [index, item] of raw.entries()) {
    const event = parseDeliveryV3Event(item);
    if (!event.ok) {
      const field = fieldOf(event.errors[0]);
      res.status(400).json({
        error: `Invalid delivery event at index ${index}: ${event.errors.join("; ")}`,
        code: "INVALID_EVENT",
        ...(field !== undefined && { field }),
        index,
        errors: event.errors,
      });
      return;
    }
    batch.push(event.data);
  }
  // The log of the delivery of the bench's record never leaves for a late
  // batch of an earlier delivery. A record that cannot be read keeps no log
  // back: the batch is still taken. The peek watches nothing, so a batch
  // never keeps a bench watched that no client views.
  const keep = peekBenchV3DeliveryId(bench);
  const result = ingestV3Events(bench.projectId, bench.id, batch, keep);
  if (!result.ok) {
    res.status(result.status).json(result.error);
    return;
  }
  broadcastDeliveryFrame(bench.projectId, bench.id, result.acceptedSeq);
  res.status(202).json({ acceptedSeq: result.acceptedSeq });
}

router.post("/delivery-event", deliveryEventRateLimiter, (req, res) => {
  const bench = queriedSpecBench(req);
  // The token is checked before the body is read, so a caller without it
  // learns nothing about the event shape.
  if (bench === undefined || !verifyDeliveryToken(bench, bearerToken(req))) {
    res.status(401).json({ error: "A valid delivery token is required", code: "UNAUTHORIZED" });
    return;
  }

  const raw = batchOf(req.body);
  if (raw === undefined) {
    res.status(400).json({
      error: "A batch is an object whose events field is an array of event envelopes",
      code: "INVALID_EVENT",
      field: "events",
    });
    return;
  }
  if (raw.length === 0 || raw.length > DELIVERY_EVENT_LOG_MAX) {
    res.status(400).json({
      error: `A batch holds from 1 to ${DELIVERY_EVENT_LOG_MAX} events, and this one holds ${raw.length}`,
      code: "INVALID_EVENT",
      field: "events",
    });
    return;
  }
  acceptBatch(bench, raw, res);
});

// The kernel reads the controls after each step, so the limit is as wide as the
// event route's.
const deliveryControlsRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 1200,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

// The controls of the delivery of the bench's record above `after`. The peek
// watches nothing, so the kernel's reads never keep a bench watched that no
// client views. A record that cannot be read gives the last record that a peek
// read, for the grace of a read error, so a delivery keeps its controls while
// the kernel writes the file. With no record of contract 3 there is none.
function controlsAbove(bench: Bench, after: number): DeliveryV3ControlReadResponse {
  const record = peekBenchV3Record(bench);
  return record === undefined
    ? { controls: [], latestSeq: 0 }
    : readV3Controls(bench, record, after);
}

function hasControlAbove(bench: Bench, after: number): boolean {
  const record = peekBenchV3Record(bench);
  return record !== undefined && hasServableV3Control(bench, record, after);
}

router.get("/delivery-controls", deliveryControlsRateLimiter, (req, res) => {
  const bench = queriedSpecBench(req);
  // The token is checked before the query, so a caller without it learns
  // nothing about the controls.
  if (bench === undefined || !verifyDeliveryToken(bench, bearerToken(req))) {
    res.status(401).json({ error: "A valid delivery token is required", code: "UNAUTHORIZED" });
    return;
  }
  const rawAfter = req.query.after;
  let after = 0;
  if (rawAfter !== undefined) {
    after = typeof rawAfter === "string" && /^\d+$/.test(rawAfter) ? Number(rawAfter) : Number.NaN;
    if (!Number.isSafeInteger(after)) {
      res.status(400).json({
        error: "after must be a non-negative integer control_seq",
        code: "INVALID_QUERY",
        field: "after",
      });
      return;
    }
  }
  const rawWait = req.query.wait;
  let wait = 0;
  if (rawWait !== undefined) {
    wait = typeof rawWait === "string" && /^\d+$/.test(rawWait) ? Number(rawWait) : Number.NaN;
    if (!Number.isSafeInteger(wait) || wait > DELIVERY_CONTROL_WAIT_MAX_MS) {
      res.status(400).json({
        error: `wait must be an integer from 0 to ${DELIVERY_CONTROL_WAIT_MAX_MS} ms`,
        code: "INVALID_WAIT",
        field: "wait",
      });
      return;
    }
  }

  if (wait === 0 || hasControlAbove(bench, after)) {
    res.json(controlsAbove(bench, after));
    return;
  }

  // Hold the read until a control is written or the wait ends (SB-FR-041).
  const held = waitForDeliveryControl(bench, wait);
  res.on("close", () => {
    if (!res.writableEnded) held.cancel();
  });
  void held.done.then((reason) => {
    if (reason === "closed" || res.writableEnded) return;
    if (reason === "revoked" || !verifyDeliveryToken(bench, bearerToken(req))) {
      res.status(401).json({ error: "A valid delivery token is required", code: "UNAUTHORIZED" });
      return;
    }
    // The record is read again: the kernel may have written it meanwhile.
    if (reason === "superseded" || reason === "shutdown") {
      const record = peekBenchV3Record(bench);
      res.json({
        controls: [],
        latestSeq: record === undefined ? 0 : v3ControlLatestSeq(bench, record),
      } satisfies DeliveryV3ControlReadResponse);
      return;
    }
    res.json(controlsAbove(bench, after));
  });
});

export default router;
