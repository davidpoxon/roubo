/// <reference types="node" />
//
// Integration-level E2E test for the journey "Tooling author opens a Spec Bench
// from the published contract alone" (SB-TC-018, SB-FR-005, SB-FR-006,
// SB-FR-007, SB-NFR-007, SB-US-011). It asserts the authoritative e2e_flow case
// SB-TC-018 step for step, so a divergence is integration drift and not a
// re-specification.
//
// The tooling author's side knows nothing of Roubo's code. A generic script
// below reads the two published JSON schemas under `schema/` with node:fs and
// writes the delivery record and the event batch from them alone: it fills
// every field a schema requires, keeps what the author wrote, and checks the
// result against the schema's own keywords. It imports no Roubo type and no
// Roubo validator, so a record that Roubo then reads proves the published
// contract is enough. (The client tsconfig pins `types: ["vite/client"]`, so
// the file references the node types explicitly.)
//
// What runs for real on the Roubo side: the Benches page (BenchDashboard and
// BenchesTab with the real BenchCard), the bench page (BenchDetail with the
// real Delivery tab, its health rail, progress, map and its view of cost,
// health and controls), the real React Query hooks, the real `lib/api` request
// layer and the real notification stream hook.
//
// On the server side the real routers answer every request the journey's
// observations rest on: server/routes/benches.ts creates the bench (the 201 of
// step 2), server/routes/delivery.ts serves the snapshot and the attach handout
// (the attach 201), and server/routes/delivery-hooks.ts takes the batch (the
// 202 of step 3). They run in-process on one express app, mounted as
// server/index.ts mounts them, and `fetch` reaches them through supertest, as
// the route suites do. Behind them run the real delivery session launcher, the
// real token registry, the real record loader over a record on disk in a
// temporary bench workspace, the real event log, the real snapshot fold and
// the real notification stream broadcast, which reaches the page's
// `EventSource`. The stand-ins below those routes are in
// `client/src/test/spec-bench-server.ts`.
//
// Attach mode launches nothing: the author's tooling already runs. It writes
// its record into the spec folder of the bench workspace, and takes its token
// from the attach handout (POST <delivery>/attach) before it posts the batch.
//
// Failure-output contract: each SB-TC-018 step runs inside step(), which on a
// divergence reports the step that diverged, the expected versus the actual at
// that step, and the owning slice(s) from this journey's blocked-by set.

import { declareServerJourney } from "../../test/spec-bench-server";
import "../../test/server-terminal-stub";
import {
  BASE,
  SPEC_FOLDER,
  SPEC_SLUG,
  journeySteps,
  openBenchFromCard,
  ownersOf,
  renderBenchesPage,
  requestJson,
} from "../../test/spec-bench-journey";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, it, expect } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Bench } from "@roubo/shared";
import type { DeliverySnapshot } from "@roubo/shared/delivery-reducer";
import {
  DELIVERY_EVENT_HOOK_PATH,
  DELIVERY_RECORD_FILE,
  DELIVERY_RECORD_SECTIONS,
  checkDeliveryRecord,
  type DeliveryLaunchDescriptor,
  type DeliveryRecordSection,
} from "@roubo/shared/delivery-bench";
import { JOURNEY_TIMEOUT_MS } from "../../test/journey-timeout";
import { declareIntegrationTest } from "../../test/integration-test";

// ── Owning slices (this journey's blocked-by set) ──
//
// Reported on a divergence, so a red run names the slice that owns the step.
// The blocked-by slices come first, by their exact title and FR ids. A slice
// that a step also crosses but that sits outside the blocked-by set is
// labelled apart.
const OWNERS = {
  contract:
    "'Delivery observation contract in shared with generated schema and drift coverage' (SB-FR-005, SB-FR-006, SB-NFR-007)",
  ingest: "'Token-gated event ingest, sequence checks and the delivery stream frame' (SB-FR-007)",
} as const;

const OUTSIDE_BLOCKED_BY = {
  attach:
    "launch, attach and resume a Spec Bench's delivery session, with the attach token handout (SB-FR-002, SB-FR-003)",
  setup: "Spec Bench variant and its set up from a spec folder (SB-FR-001)",
  deliveryTab: "Delivery tab with its map and health rail (SB-FR-009)",
  map: "delivery map graph and list views (SB-FR-010)",
} as const;

const UNIT_ID = "A";
const MAP_UPDATE_BUDGET_MS = 2000;

// ── The tooling author's generic script ──
//
// Everything in this section works from a JSON schema document and plain JSON
// values only. It is what a tooling author with no Roubo code writes.

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

interface JsonSchema {
  type?: string;
  const?: Json;
  enum?: Json[];
  format?: string;
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: JsonSchema | boolean;
  propertyNames?: JsonSchema;
  anyOf?: JsonSchema[];
}

function readPublishedSchema(file: string): JsonSchema {
  return JSON.parse(readFileSync(resolve(process.cwd(), "schema", file), "utf8")) as JsonSchema;
}

function isObject(value: Json | undefined): value is { [key: string]: Json } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function valueSchema(schema: JsonSchema, key: string): JsonSchema {
  const declared = schema.properties?.[key];
  if (declared) return declared;
  return typeof schema.additionalProperties === "object" ? schema.additionalProperties : {};
}

// A union branch that pins a const on a key the author wrote to another value
// (the event schema's `type`) cannot describe the authored document.
function contradicts(branch: JsonSchema, authored: Json): boolean {
  if (!isObject(authored)) return false;
  return Object.entries(branch.properties ?? {}).some(
    ([key, child]) => child.const !== undefined && key in authored && authored[key] !== child.const,
  );
}

// The smallest value a schema accepts, or the author's value with every
// required field the author left out filled in. Under a union, the author's
// value is filled from the first branch it does not contradict and then meets.
function fromSchema(schema: JsonSchema, authored?: Json): Json {
  if (authored !== undefined) {
    if (schema.anyOf !== undefined) {
      for (const branch of schema.anyOf) {
        if (contradicts(branch, authored)) continue;
        const filled = fromSchema(branch, authored);
        if (violations(branch, filled).length === 0) return filled;
      }
      return authored;
    }
    if (isObject(authored) && (schema.type === "object" || schema.properties)) {
      const filled: { [key: string]: Json } = {};
      for (const key of schema.required ?? []) {
        if (!(key in authored)) filled[key] = fromSchema(valueSchema(schema, key));
      }
      for (const [key, value] of Object.entries(authored)) {
        filled[key] = fromSchema(valueSchema(schema, key), value);
      }
      return filled;
    }
    if (Array.isArray(authored) && schema.items) {
      const items = schema.items;
      return authored.map((item) => fromSchema(items, item));
    }
    return authored;
  }
  if (schema.const !== undefined) return schema.const;
  if (schema.enum !== undefined) return schema.enum[0];
  if (schema.anyOf !== undefined) return fromSchema(schema.anyOf[0]);
  switch (schema.type) {
    case "string":
      if (schema.format === "date-time") return new Date().toISOString();
      return "x".repeat(schema.minLength ?? 0);
    case "integer":
    case "number":
      return schema.minimum ?? 0;
    case "boolean":
      return false;
    case "array": {
      const items = schema.items ?? {};
      return Array.from({ length: schema.minItems ?? 0 }, () => fromSchema(items));
    }
    case "object": {
      const built: { [key: string]: Json } = {};
      for (const key of schema.required ?? []) built[key] = fromSchema(valueSchema(schema, key));
      return built;
    }
    default:
      return null;
  }
}

function typeOf(value: Json): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

// Every place a value breaks its schema, by the schema's own keywords.
function violations(schema: JsonSchema, value: Json, at = "$"): string[] {
  if (schema.anyOf !== undefined) {
    const fits = schema.anyOf.some((branch) => violations(branch, value, at).length === 0);
    return fits ? [] : [`${at}: matches no anyOf branch`];
  }
  const found: string[] = [];
  const actual = typeOf(value);
  if (
    schema.type !== undefined &&
    schema.type !== actual &&
    !(schema.type === "number" && actual === "integer")
  ) {
    return [`${at}: is ${actual}, the schema wants ${schema.type}`];
  }
  if (schema.const !== undefined && value !== schema.const) found.push(`${at}: is not the const`);
  if (schema.enum !== undefined && !schema.enum.includes(value)) {
    found.push(`${at}: is not one of ${schema.enum.join(", ")}`);
  }
  if (typeof value === "string") {
    if (value.length < (schema.minLength ?? 0)) found.push(`${at}: is too short`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      found.push(`${at}: is too long`);
    }
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) {
      found.push(`${at}: does not match the pattern`);
    }
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) found.push(`${at}: is too small`);
    if (schema.maximum !== undefined && value > schema.maximum) found.push(`${at}: is too large`);
  }
  if (Array.isArray(value)) {
    if (value.length < (schema.minItems ?? 0)) found.push(`${at}: has too few items`);
    const items = schema.items;
    if (items) value.forEach((item, i) => found.push(...violations(items, item, `${at}[${i}]`)));
  }
  if (isObject(value)) {
    for (const key of schema.required ?? []) {
      if (!(key in value)) found.push(`${at}.${key}: is required`);
    }
    for (const [key, item] of Object.entries(value)) {
      found.push(...violations(valueSchema(schema, key), item, `${at}.${key}`));
    }
  }
  return found;
}

function writeFromSchema(schema: JsonSchema, authored: Json): Json {
  const written = fromSchema(schema, authored);
  const broken = violations(schema, written);
  if (broken.length > 0) {
    throw new Error(`the written document breaks its schema: ${broken.join("; ")}`);
  }
  return written;
}

// What the author writes by hand: one delivery of one unit, in the field names
// the record schema publishes. The script fills in the rest.
function authoredRecord(): Json {
  return {
    delivery_id: "author-delivery-1",
    spec_slug: SPEC_SLUG,
    plan_hash: "author-plan-1",
    stack: { stacks: { [UNIT_ID]: [UNIT_ID] }, gates: [] },
    units: [
      {
        id: UNIT_ID,
        title: "Only unit",
        status: "pending",
        stack: UNIT_ID,
        layer: 0,
        depends_on: [],
      },
    ],
    budget: { estimate_usd: 1, soft_budget_usd: 2, spent_usd: 0 },
    health: { status: "ok" },
    lifecycle: { state: "running", armed: true },
  };
}

function authoredBatch(deliveryId: Json, lastSeq: Json): Json[] {
  return [
    {
      delivery_id: deliveryId,
      type: "unit.changed",
      seq: Number(lastSeq) + 1,
      unit_id: UNIT_ID,
      payload: { status: "running" },
    },
  ];
}

interface AuthorDocuments {
  record: { [key: string]: Json };
  batch: Json[];
}

function writeRecordAndBatch(): AuthorDocuments {
  const recordSchema = readPublishedSchema("delivery-record.schema.json");
  const eventSchema = readPublishedSchema("delivery-event.schema.json");
  const record = writeFromSchema(recordSchema, authoredRecord());
  if (!isObject(record)) throw new Error("the record schema does not describe an object");
  const batch = authoredBatch(record.delivery_id, record.last_event_seq).map((event) =>
    writeFromSchema(eventSchema, event),
  );
  return { record, batch };
}

// The parts of the Delivery tab that the snapshot renders: the health rail,
// the header's progress, the map, and the view of cost, health and controls with each
// of its parts.
const RENDERED_SECTIONS = [
  "delivery-rail",
  "delivery-header-progress",
  "delivery-map",
  "delivery-cost-health-controls",
  "delivery-burn",
  "delivery-jams",
  "delivery-lifecycle",
  "delivery-health-panel",
  "delivery-drift-ledger",
  "delivery-decision-controls",
  "delivery-steering-controls",
  "delivery-role-controls",
  "delivery-lifecycle-controls",
] as const;

// Where the folded snapshot carries each required section of the record.
const SNAPSHOT_KEYS_OF_SECTION: Record<DeliveryRecordSection, (keyof DeliverySnapshot)[]> = {
  mode: ["mode"],
  review: ["review"],
  stack: ["stacks", "gatesById"],
  units: ["unitsById"],
  decisions: ["decisionsById"],
  steering: ["steeringById"],
  budget: ["budget"],
  roles: ["roles"],
  health: ["health"],
  drift: ["drift"],
  seams: ["seams"],
  lifecycle: ["lifecycle"],
};

// Step 2: the attach-mode create on the real bench route, the record in the
// workspace, the attach handout on the real delivery route, then the bench
// opened on the record.
async function setUpAttachedSpecBench(
  user: ReturnType<typeof userEvent.setup>,
  record: unknown,
): Promise<{ descriptor: DeliveryLaunchDescriptor }> {
  const created = await requestJson<Bench>("the create route", 201, `${BASE}/benches`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      variant: "specbench",
      focusedSpecPath: SPEC_FOLDER,
      delivery: { mode: "attach" },
    }),
  });
  expect(created.deliveryBindMode).toBe("attach");

  // The author's tooling already runs. It writes its record into the workspace.
  const folder = join(created.workspacePath, SPEC_FOLDER);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, DELIVERY_RECORD_FILE), `${JSON.stringify(record, null, 2)}\n`);

  const delivery = `${BASE}/benches/${created.id}/delivery`;
  const descriptor = await requestJson<DeliveryLaunchDescriptor>(
    "the attach route",
    201,
    `${delivery}/attach`,
    { method: "POST" },
  );
  expect(typeof descriptor.token, "the attach handout carries no token").toBe("string");
  expect(new URL(descriptor.eventUrl).pathname).toBe(DELIVERY_EVENT_HOOK_PATH);

  const snapshot = await requestJson<object>("GET /delivery", 200, delivery);
  const missing = DELIVERY_RECORD_SECTIONS.filter((section) =>
    SNAPSHOT_KEYS_OF_SECTION[section].some((key) => !Object.hasOwn(snapshot, key)),
  );
  expect(missing, `the snapshot has no ${missing.join(", ")}`).toEqual([]);

  // The operator opens Roubo on the Benches page, where the new bench is.
  renderBenchesPage();
  await openBenchFromCard(user, created.id);
  await waitFor(
    () => {
      const errorShown = screen.queryByTestId("delivery-read-error");
      if (errorShown) throw new Error(`the tab shows a read error: ${errorShown.textContent}`);
      expect(screen.getByTestId("delivery-snapshot")).toBeInTheDocument();
    },
    { timeout: 3000 },
  );
  const absent = RENDERED_SECTIONS.filter((id) => screen.queryByTestId(id) === null);
  expect(absent, `the Delivery tab renders no ${absent.join(", ")}`).toEqual([]);
  expect(screen.getByTestId("delivery-tab-panel")).toHaveTextContent(
    "attached to a running delivery",
  );
  expect(screen.getByTestId(`unit-node-${UNIT_ID}`)).toHaveAttribute("data-status", "pending");
  return { descriptor };
}

const owners = ownersOf(OWNERS, OUTSIDE_BLOCKED_BY);
const journey = declareServerJourney();
const step = journeySteps("SB-TC-018", () => journey.server.unrouted);

declareIntegrationTest();

describe("Spec Bench published contract journey", { timeout: JOURNEY_TIMEOUT_MS }, () => {
  it("SB-TC-018: Tooling author opens a Spec Bench from the published contract alone", async () => {
    const user = userEvent.setup();

    // Step 1 is a setup step: the generic script writes from the schemas alone.
    const { record, batch } = await step(
      "1. Using only the generated JSON schemas under schema/, write a record and an event batch with a generic script",
      "a record and a batch of one event that each meet their published schema",
      owners(["contract"]),
      () => writeRecordAndBatch(),
    );
    const { descriptor } = await step(
      "2. Set up a Spec Bench in attach mode against that record",
      "the create route and the attach handout each answer 201, and the snapshot renders every section",
      owners(["contract"], ["attach", "setup", "deliveryTab"]),
      () => setUpAttachedSpecBench(user, record),
    );

    await step(
      "3. Post the batch with the bench token",
      `the event endpoint answers 202, and the map shows ${UNIT_ID} running within ${MAP_UPDATE_BUDGET_MS} ms`,
      owners(["ingest"], ["attach", "map"]),
      async () => {
        const posted = Date.now();
        await requestJson("the event endpoint", 202, descriptor.eventUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${descriptor.token}`,
          },
          body: JSON.stringify({ events: batch }),
        });
        await waitFor(
          () =>
            expect(screen.getByTestId(`unit-node-${UNIT_ID}`)).toHaveAttribute(
              "data-status",
              "running",
            ),
          { timeout: MAP_UPDATE_BUDGET_MS },
        );
        expect(Date.now() - posted).toBeLessThanOrEqual(MAP_UPDATE_BUDGET_MS);
        expect(
          within(screen.getByTestId("delivery-map")).getByTestId(`unit-node-${UNIT_ID}`),
        ).toBeInTheDocument();
      },
    );

    await step(
      "4. Read a record that holds only the fields that the schema requires",
      "Roubo reads a record of the required fields alone, with nothing that an agent adds",
      owners(["contract"]),
      () => {
        // That no required field of the two published schemas names an agent
        // is a check of `npm run lint:schema-agreement`: its subject is the
        // schema files. A record of the required fields alone, with nothing
        // an agent adds, is one that Roubo reads.
        const recordSchema = readPublishedSchema("delivery-record.schema.json");
        const bare = fromSchema(recordSchema);
        expect(violations(recordSchema, bare)).toEqual([]);
        const checked = checkDeliveryRecord(bare);
        expect(checked.ok, JSON.stringify(checked.ok ? null : checked.error)).toBe(true);
      },
    );
  });
});
