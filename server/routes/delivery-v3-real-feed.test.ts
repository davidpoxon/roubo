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
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bench } from "@roubo/shared";
import { DELIVERY_EVENT_HOOK_PATH } from "@roubo/shared/delivery-bench";
import {
  parseDeliveryV3Event,
  parseDeliveryV3Record,
  type DeliveryV3Event,
} from "@roubo/shared/delivery-v3/contract";
import type { DeliveryView } from "@roubo/shared/delivery-v3/view";

vi.mock("../services/bench-manager.js", () => ({
  getBench: vi.fn(),
  isBenchLive: vi.fn(() => true),
  whenWorkspaceProvisioned: vi.fn(async () => undefined),
}));
vi.mock("../services/state.js", async (importOriginal) => ({
  updateBench: vi.fn(),
  toPersistedBench: (await importOriginal<typeof import("../services/state.js")>())
    .toPersistedBench,
}));
vi.mock("../services/delivery-session-launcher.js", () => ({
  DeliveryLaunchBlockedError: class extends Error {},
  deliveryLaunchBlock: vi.fn(),
  handOutDeliveryToken: vi.fn(),
  launchDeliverySession: vi.fn(),
  whenDeliveryBound: vi.fn(async () => undefined),
}));
vi.mock("../services/terminal.js", () => ({
  getSession: vi.fn(),
}));
vi.mock("../services/git-helpers.js", () => ({
  resolveGitIdentity: vi.fn(),
}));

import * as benchManager from "../services/bench-manager.js";
import { getSession } from "../services/terminal.js";
import { forgetDeliveryControlMemory } from "../services/delivery-control-outbox.js";
import { forgetDeliveryEventLog } from "../services/delivery-event-log.js";
import { hashDeliveryToken } from "../services/delivery-token-registry.js";
import { _resetClientsForTest } from "../services/sse.js";
import { _resetRecordServiceForTest } from "../services/delivery-v3/record-service.js";
import { _resetV3EventLogsForTest } from "../services/delivery-v3/event-log.js";
import { makeBench } from "../test/fixtures.js";
import deliveryHooksRouter, { deliveryEventBodyParser } from "./delivery-hooks.js";
import deliveryV3Router from "./delivery-v3.js";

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

let tmp: string;
let specFolder: string;
let bench: Bench;
let app: express.Express;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "delivery-v3-real-feed-"));
  specFolder = path.join(tmp, ".specifications", "demo-spec");
  fs.mkdirSync(specFolder, { recursive: true });
  bench = makeBench({
    id: 1,
    projectId: "demo",
    workspacePath: tmp,
    variant: "specbench",
    focusedSpecPath: specFolder,
    deliveryBindMode: "launch",
    deliveryTokenHash: hashDeliveryToken(TOKEN),
  });
  vi.mocked(benchManager.getBench).mockImplementation((projectId, id) =>
    projectId === "demo" && id === 1 ? bench : undefined,
  );
  vi.mocked(getSession).mockReturnValue(undefined);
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
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("DCB-TC-002: read the feed of a real delivery of the new core", () => {
  it("test_dcb_tc_002_the_feed_is_recorded", () => {
    expect(feed().source).toBe("recorded");
  });

  it("test_dcb_tc_002_the_recorded_feed_holds_no_private_name", () => {
    const text = [
      fs.readFileSync(path.join(FEED, "record.json"), "utf8"),
      fs.readFileSync(path.join(FEED, "events.json"), "utf8"),
    ].join("\n");
    // No path of a home folder, no e-mail address and no name of a host of
    // the local network.
    expect(text).not.toMatch(/(?:^|[\s"'(])(?:\/Users|\/home|\/root)\//);
    expect(text).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/);
    expect(text).not.toMatch(/\b[A-Za-z0-9-]+\.(?:local|lan|internal)\b/);
    // The name of the user, also as the owner of each pull request, is
    // replaced: each pull request is on the owner `demo`.
    const owners = new Set(
      [...text.matchAll(/https:\/\/github\.com\/([^/\s"]+)\//g)].map((match) => match[1]),
    );
    expect([...owners]).toEqual(["demo"]);
  });

  it("test_dcb_tc_002_the_events_are_the_outbox_of_the_delivery_of_the_record_up_to_its_seq", () => {
    const record = feedRecord() as { delivery_id: string; seq: number };
    const events = feed().events as DeliveryV3Event[];
    expect(events.every((event) => event.delivery_id === record.delivery_id)).toBe(true);
    expect(events.map((event) => event.seq)).toEqual(
      Array.from({ length: record.seq }, (_, index) => index + 1),
    );
  });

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
    expect(view.record).toEqual(feedRecord());
  });
});
