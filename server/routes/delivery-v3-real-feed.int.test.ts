// DCB-TC-002: the feed of a real delivery of the new core, given to the bench
// as the kernel gives it (DCB-WU-010). The record file goes to the v3 reader,
// and each event of the feed goes to the event endpoint in order.
//
// The feed is shared/delivery-v3/fixtures/real-feed: the recorded feed of
// the delivery 20261215-8e1f of the spec delivery-core-bench on the new core
// (DCB-WU-020). record.json is its delivery-observation.json, and events.json
// holds the lines of its outbox, with `source` set to `recorded`. Each path of
// a home folder, name of a user, e-mail address and name of a host in it is
// replaced. A fault of the reader that the feed shows gets a fix in the
// reader, and the feed stays as it was recorded.
//
// The kernel posts its outbox in batches, so the test does too: one event at
// a time would pass the rate limit of the event endpoint.
//
// The Delivery tab half of the case (each stack, layer state, wait reason,
// decision and cost equals the record) runs in
// client/src/components/delivery-v3/RealFeed.test.tsx.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DELIVERY_EVENT_HOOK_PATH } from "@roubo/shared/delivery-bench";
import {
  parseDeliveryV3Event,
  parseDeliveryV3Record,
  type DeliveryV3Event,
} from "@roubo/shared/delivery-v3/contract";
import type { DeliveryView } from "@roubo/shared/delivery-v3/view";

import { forgetDeliveryControlMemory } from "../services/delivery-control-outbox.js";
import { forgetDeliveryEventLog } from "../services/delivery-event-log.js";
import { hashDeliveryToken } from "../services/delivery-token-registry.js";
import { _resetClientsForTest } from "../services/sse.js";
import { _resetRecordServiceForTest } from "../services/delivery-v3/record-service.js";
import { _resetV3EventLogsForTest } from "../services/delivery-v3/event-log.js";
import deliveryHooksRouter, { deliveryEventBodyParser } from "./delivery-hooks.js";
import deliveryV3Router from "./delivery-v3.js";
import { useLiveProjects } from "../test/live-projects.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const FEED = path.resolve(here, "../../shared/delivery-v3/fixtures/real-feed");
const TOKEN = "delivery-token-for-the-real-feed";
// The events of one POST to the event endpoint.
const BATCH = 100;

interface Feed {
  source: "stand-in" | "recorded";
  events: unknown[];
}

function feedRecord(): unknown {
  return JSON.parse(fs.readFileSync(path.join(FEED, "record.json"), "utf8")) as unknown;
}

function feed(): Feed {
  return JSON.parse(fs.readFileSync(path.join(FEED, "events.json"), "utf8")) as Feed;
}

const live = useLiveProjects();
let specFolder: string;
let app: express.Express;

beforeEach(() => {
  specFolder = path.join(live.dir, ".specifications", "demo-spec");
  fs.mkdirSync(specFolder, { recursive: true });
  live.addBench({
    projectId: "demo",
    workspacePath: live.dir,
    variant: "specbench",
    focusedSpecPath: specFolder,
    deliveryBindMode: "launch",
    deliveryTokenHash: hashDeliveryToken(TOKEN),
  });
  forgetDeliveryEventLog();
  forgetDeliveryControlMemory();
  _resetClientsForTest();
  _resetRecordServiceForTest();
  _resetV3EventLogsForTest();
  app = express();
  app.use(DELIVERY_EVENT_HOOK_PATH, deliveryEventBodyParser);
  app.use(express.json());
  app.use("/api/projects", deliveryV3Router);
  app.use("/api/hooks", deliveryHooksRouter);
});

afterEach(() => {
  _resetRecordServiceForTest();
});

describe("DCB-TC-002: read the feed of a real delivery of the new core", () => {
  it("test_dcb_tc_002_the_v3_reader_accepts_the_record_with_no_error", () => {
    const read = parseDeliveryV3Record(feedRecord());
    expect(read.ok, read.ok ? "" : read.errors.join("; ")).toBe(true);
  });

  it("test_dcb_tc_002_the_endpoint_accepts_each_event_in_order_and_the_timeline_shows_each_one_once", async () => {
    fs.writeFileSync(
      path.join(specFolder, "delivery-observation.json"),
      `${JSON.stringify(feedRecord(), null, 2)}\n`,
    );
    const events = feed().events;
    expect(events.length).toBeGreaterThan(0);
    for (const raw of events) {
      const parsed = parseDeliveryV3Event(raw);
      expect(parsed.ok, parsed.ok ? "" : parsed.errors.join("; ")).toBe(true);
    }
    for (let start = 0; start < events.length; start += BATCH) {
      const batch = events.slice(start, start + BATCH);
      const res = await request(app)
        .post(`${DELIVERY_EVENT_HOOK_PATH}?projectId=demo&benchId=1`)
        .set("Authorization", `Bearer ${TOKEN}`)
        .send({ events: batch });
      expect(res.status, JSON.stringify(res.body)).toBe(202);
      expect(res.body).toEqual({ acceptedSeq: (batch.at(-1) as DeliveryV3Event).seq });
    }
    const timeline = await request(app).get("/api/projects/demo/benches/1/delivery/v3/timeline");
    expect(timeline.status).toBe(200);
    const seqs = (timeline.body.events as DeliveryV3Event[]).map((event) => event.seq);
    expect(seqs).toEqual(events.map((event) => (event as DeliveryV3Event).seq));
    expect(new Set(seqs).size).toBe(seqs.length);

    // The view of the bench is the record of the feed: each fact comes from it.
    const res = await request(app).get("/api/projects/demo/benches/1/delivery/view");
    const view = res.body as DeliveryView;
    expect(view.contract).toBe("v3");
    if (view.contract !== "v3") return;
    // The feed is of contract 3.0.0, so the reader adds the empty adjustments.
    expect(view.record).toEqual({ ...(feedRecord() as object), adjustments: [] });
  });
});
