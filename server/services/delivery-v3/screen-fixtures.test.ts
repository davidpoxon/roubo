// The screen fixtures of the Delivery tab (DCB-WU-028): the fixture files of
// the prototype screens, their check, the registration of the project `demo`
// with the bench `fixture` at start, and the routes that answer for it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { DELIVERY_V3_RECORD_SCHEMA_ID, contractMajorOf } from "@roubo/shared/delivery-v3/contract";
import {
  SCREEN_FIXTURE_BENCH,
  SCREEN_FIXTURE_PROJECT_ID,
  parseScreenFixture,
  type ScreenFixtureResponse,
} from "@roubo/shared/delivery-v3/screen-fixture";
import { mergeUrlOf } from "@roubo/shared/delivery-v3/selectors/pr-url";
import { hostStopped } from "@roubo/shared/delivery-v3/selectors/session-line";
import { BenchResultsSchema, TestCasesPlanSchema } from "@roubo/shared/testbench-contracts";
import screenFixturesRouter from "../../routes/screen-fixtures.js";
import {
  ScreenFixtureError,
  listScreenFixtures,
  readScreenFixture,
  registerScreenFixtures,
  registerScreenFixturesAtStart,
  resolveScreenFixturesDir,
  screenFixturePlan,
  screenFixtureRegistration,
  screenFixtureTimeline,
  unregisterScreenFixtures,
} from "./screen-fixtures.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(here, "../../..");
const SCREENS = path.join(REPO, "shared/delivery-v3/fixtures/screens");
const SCHEMAS = path.join(REPO, "shared/delivery-v3/schemas");

const PROTOTYPE_SCREENS = [
  "approval",
  "complete",
  "decisions",
  "delivery",
  "digest",
  "host-stopped",
  "ledger-changed",
  "ledger-error",
  "ledger-home",
  "map",
  "merge-no-url",
  "merge-ready",
  "no-delivery",
  "nothing",
  "paused",
  "plan",
  "plan-changed",
  "ready-cap",
  "relaunch",
  "relaunch-model",
  "session-asks",
  "session-long",
  "session-outside",
  "setup",
  "steer",
  "unit",
  "version",
  "wound-down",
];

function readJson(file: string): unknown {
  return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
}

// The copied schema of the record, with the formats it names, as the contract
// test checks it (shared/delivery-v3/contract.test.ts).
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i;
function copiedRecordSchema() {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  ajv.addFormat(
    "date-time",
    (value: string) => DATE_TIME.test(value) && !Number.isNaN(Date.parse(value)),
  );
  ajv.addFormat("uri", (value: string) => URL.canParse(value));
  for (const file of fs.readdirSync(SCHEMAS)) {
    ajv.addSchema(readJson(path.join(SCHEMAS, file)) as object, file);
  }
  const validate = ajv.getSchema(DELIVERY_V3_RECORD_SCHEMA_ID);
  if (validate === undefined) throw new Error("no copied record schema");
  return validate;
}

function found(dir: string, screen: string) {
  const read = readScreenFixture(dir, screen);
  if (!read.found) throw new Error(`no fixture for ${screen}`);
  return read;
}

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "roubo-screen-fixtures-"));
}

function appOf() {
  const app = express();
  app.use("/api/projects", screenFixturesRouter);
  // What a server with no fixture bench answers: no route takes the path.
  app.use((_req, res) => res.status(404).json({ error: "Project not found" }));
  return app;
}

afterEach(() => {
  unregisterScreenFixtures();
});

describe("DCB-WU-028 the fixture files of the prototype screens", () => {
  it("dcb_wu_028_holds_a_fixture_file_for_each_prototype_screen", () => {
    expect(listScreenFixtures(SCREENS)).toEqual(PROTOTYPE_SCREENS);
  });

  it.each(PROTOTYPE_SCREENS)(
    "dcb_wu_028_the_%s_file_holds_record_controls_session_and_open",
    (screen) => {
      const raw = readJson(path.join(SCREENS, `${screen}.json`)) as Record<string, unknown>;
      // `history` (DCB-WU-012), `events` (DCB-WU-029), and `seen` and
      // `cases` (the digest screen) are the keys a fixture may leave out.
      expect(
        Object.keys(raw)
          .filter((key) => !["history", "events", "seen", "cases"].includes(key))
          .sort(),
      ).toEqual(["controls", "open", "record", "session"]);
      const parsed = parseScreenFixture(raw);
      expect(parsed.ok, parsed.ok ? "" : parsed.error).toBe(true);
    },
  );

  it("dcb_wu_028_each_record_of_contract_3_passes_the_copied_record_schema", () => {
    const validate = copiedRecordSchema();
    for (const screen of PROTOTYPE_SCREENS) {
      const { record } = readJson(path.join(SCREENS, `${screen}.json`)) as { record: unknown };
      if (record === null) continue;
      const major = contractMajorOf((record as { contract: unknown }).contract);
      if (major !== 3) continue;
      expect(validate(record), `${screen}: ${JSON.stringify(validate.errors)}`).toBe(true);
    }
  });

  it("dcb_wu_028_the_delivery_screen_is_a_v3_view_of_its_record", () => {
    const read = found(SCREENS, "delivery");
    expect(read.view.contract).toBe("v3");
    if (read.view.contract !== "v3") return;
    expect(read.view.record.contract).toBe("3.0.0");
    // The time of the record is the base of each age, so the screen is stable.
    expect(read.view.now).toBe(read.view.record.updated_at);
    expect(read.fixture.open).toBeNull();
  });

  it("dcb_wu_010_the_decisions_screen_opens_the_decisions_view_on_the_fix_rounds_decision", () => {
    const read = found(SCREENS, "decisions");
    expect(read.fixture.open).toEqual({ kind: "view", name: "decisions", subject: "D-2" });
    expect(read.view.contract).toBe("v3");
    if (read.view.contract !== "v3") return;
    const kinds = read.view.record.decisions.map((decision) => decision.kind);
    expect(kinds).toEqual(expect.arrayContaining(["choice", "fix_rounds", "gate_case"]));
  });

  it("dcb_wu_027_the_session_asks_screen_is_the_delivery_screen_with_a_host_that_asks", () => {
    const read = found(SCREENS, "session-asks");
    const delivery = found(SCREENS, "delivery");
    expect(read.view.contract).toBe("v3");
    expect(read.fixture.open).toBeNull();
    expect(read.fixture.record).toEqual(delivery.fixture.record);
    expect(read.fixture.session).toEqual({
      id: "fixture-main-session",
      state: "live",
      attention: { kind: "asks", since: "2026-12-15T09:39:52Z" },
    });
  });

  it("dcb_wu_028_the_no_delivery_screen_has_no_record", () => {
    const read = found(SCREENS, "no-delivery");
    expect(read.fixture.record).toBeNull();
    expect(read.view).toEqual({ contract: "none" });
  });

  it("dcb_wu_028_the_version_record_has_major_4", () => {
    const read = found(SCREENS, "version");
    const record = read.fixture.record as { contract: string };
    expect(contractMajorOf(record.contract)).toBe(4);
    expect(read.view).toEqual({ contract: "unknown", found: "4.0.0", supported: [1, 3] });
  });

  it("dcb_wu_028_the_unit_file_opens_the_unit_view_of_one_layer", () => {
    const read = found(SCREENS, "unit");
    expect(read.fixture.open).toMatchObject({ kind: "view", name: "unit" });
    expect(read.view.contract).toBe("v3");
    if (read.view.contract !== "v3") return;
    const layers = read.view.record.stacks.flatMap((stack) => stack.layers.map((l) => l.unit));
    expect(layers).toContain(read.fixture.open?.subject);
  });

  it("dcb_wu_029_the_unit_file_gives_a_unit_with_timeline_events_and_rounds", () => {
    const read = found(SCREENS, "unit");
    const subject = read.fixture.open?.subject;
    if (read.view.contract !== "v3" || subject === null || subject === undefined) {
      throw new Error("no unit view");
    }
    const unit = read.view.record.units.find((entry) => entry.id === subject);
    expect(unit?.rounds).toBeGreaterThanOrEqual(2);
    expect(read.fixture.events.length).toBeGreaterThanOrEqual(4);
    for (const event of read.fixture.events) {
      expect(event.delivery_id).toBe(read.view.record.delivery_id);
      expect(event.seq).toBeLessThan(read.view.record.seq);
    }
  });

  it.each(["merge-ready", "merge-no-url"])(
    "dcb_wu_029_the_%s_file_opens_the_merge_view_of_a_layer_that_can_merge",
    (screen) => {
      const read = found(SCREENS, screen);
      expect(read.fixture.open).toEqual({ kind: "view", name: "merge", subject: "WU-002" });
      if (read.view.contract !== "v3") throw new Error("not a v3 view");
      const layer = read.view.record.stacks
        .flatMap((stack) => stack.layers)
        .find((entry) => entry.unit === "WU-002");
      expect(layer?.state).toBe("ready");
      expect(layer?.base).toBeNull();
      expect(layer?.forge?.required.map((context) => context.name)).toEqual([
        "test",
        "lint",
        "DCO",
      ]);
      expect(mergeUrlOf(layer?.pr?.url)).toBe(
        screen === "merge-ready" ? "https://github.com/demo/demo/pull/412" : null,
      );
    },
  );

  it("dcb_tc_015_the_ready_cap_file_holds_five_open_layers_at_the_cap_of_five_and_two_ready", () => {
    const read = found(SCREENS, "ready-cap");
    expect(read.fixture.open).toBeNull();
    if (read.view.contract !== "v3") throw new Error("not a v3 view");
    const { record } = read.view;
    expect(record.settings.open_cap).toBe(5);
    expect(record.open).toEqual({
      count: 5,
      cap: 5,
      units: ["WU-002", "WU-003", "WU-004", "WU-005", "WU-006"],
      ready_units: ["WU-002", "WU-004"],
    });
    const layers = new Map(
      record.stacks.flatMap((stack) => stack.layers).map((layer) => [layer.unit, layer]),
    );
    // The two ready layers stand on the trunk; the three others stand on a
    // layer that is not merged.
    for (const unit of ["WU-002", "WU-004"]) {
      expect(layers.get(unit)).toMatchObject({ state: "ready", base: null });
    }
    for (const unit of ["WU-003", "WU-005", "WU-006"]) {
      const base = layers.get(unit)?.base ?? null;
      expect(base).not.toBeNull();
      expect(layers.get(base ?? "")?.state).not.toBe("merged");
    }
  });
});

describe("DCB-WU-009: the fixtures of the plan screens", () => {
  it("test_dcb_tc_046_the_plan_file_holds_43_items_and_a_label_of_77_characters", () => {
    const read = found(SCREENS, "plan");
    expect(read.fixture.open).toBeNull();
    if (read.view.contract !== "v3") throw new Error("not v3");
    expect(read.view.record.phase).toBe("awaiting_confirmation");
    const titles = read.view.record.plan.units.map((unit) => unit.title);
    expect(titles).toHaveLength(43);
    expect(Math.max(...titles.map((title) => title.length))).toBe(77);
  });

  it("test_dcb_tc_132_the_plan_file_holds_the_settings_of_the_case", () => {
    const read = found(SCREENS, "plan");
    if (read.view.contract !== "v3") throw new Error("not v3");
    expect(read.view.record.settings).toMatchObject({
      open_cap: 5,
      round_limit: 3,
      branch_prefix: "delivery/dcb/",
      tracker: "github",
      allow_api_key: false,
    });
  });

  it("dcb_wu_009_the_plan_changed_file_holds_a_refused_confirmation_of_an_old_plan", () => {
    const read = found(SCREENS, "plan-changed");
    if (read.view.contract !== "v3") throw new Error("not v3");
    expect(read.view.record.phase).toBe("awaiting_confirmation");
    expect(read.view.record.controls.refused).toEqual([
      expect.objectContaining({ source: "bench", kind: "plan.confirm" }),
    ]);
    const first = found(SCREENS, "plan").view;
    if (first.contract !== "v3") throw new Error("not v3");
    expect(read.view.record.plan.hash).not.toBe(first.record.plan.hash);
  });
});

describe("DCB-TC-024: the dense fixture of the digest screen", () => {
  it("test_dcb_tc_024_the_digest_file_opens_the_digest_view_with_28_items_and_a_label_of_67_characters", () => {
    const read = found(SCREENS, "digest");
    expect(read.fixture.open).toEqual({ kind: "view", name: "digest", subject: null });
    expect(read.view.contract).toBe("v3");
    if (read.view.contract !== "v3") return;
    // The items of the screen are the cases of the test plan.
    const titles = read.fixture.cases.map((item) => item.title);
    expect(titles).toHaveLength(28);
    expect(Math.max(...titles.map((title) => title.length))).toBe(67);
  });

  it("test_dcb_tc_017_the_digest_file_holds_events_since_the_last_visit_and_cases_with_results", () => {
    const read = found(SCREENS, "digest");
    expect(read.fixture.seen).toBe(38);
    expect(read.fixture.events.map((event) => event.seq)).toEqual([39, 40, 41, 42]);
    expect(read.fixture.events.every((event) => event.seq > 38)).toBe(true);
    const statuses = new Set(read.fixture.cases.map((item) => item.status));
    expect([...statuses].sort()).toEqual(["failed", "in_progress", "not_started", "passed"]);
  });

  it("test_dcb_tc_017_the_digest_record_holds_a_cost_of_usd_21_40_of_a_soft_budget_of_usd_60", () => {
    const read = found(SCREENS, "digest");
    if (read.view.contract !== "v3") throw new Error("not v3");
    expect(read.view.record.cost).toMatchObject({ spent_usd: 21.4, soft_budget_usd: 60 });
    const unitCost = read.view.record.units.reduce((sum, unit) => sum + unit.cost_usd, 0);
    expect(unitCost).toBeCloseTo(21.4);
  });
});

describe("DCB-WU-028 the read of a fixture", () => {
  it("dcb_wu_028_a_screen_with_no_fixture_file_is_not_found", () => {
    expect(readScreenFixture(SCREENS, "no-such-screen")).toEqual({
      screen: "no-such-screen",
      found: false,
    });
  });

  it.each(["../screens/delivery", "Delivery", "a.b", ""])(
    "dcb_wu_028_the_name_%j_reads_no_file",
    (screen) => {
      expect(readScreenFixture(SCREENS, screen)).toEqual({ screen, found: false });
    },
  );

  it("dcb_wu_028_a_fixture_file_that_fails_its_check_throws", () => {
    const dir = tempDir();
    try {
      fs.writeFileSync(path.join(dir, "bad.json"), "{");
      expect(() => readScreenFixture(dir, "bad")).toThrow(ScreenFixtureError);
      fs.writeFileSync(
        path.join(dir, "old.json"),
        JSON.stringify({
          record: { schemaVersion: "1.0.0" },
          controls: [],
          session: { id: null, state: "none", attention: null },
          open: null,
        }),
      );
      expect(() => readScreenFixture(dir, "old")).toThrow(/old contract/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("dcb_wu_028_a_record_of_contract_3_that_fails_the_type_fails_the_check", () => {
    const fixture = readJson(path.join(SCREENS, "delivery.json")) as { record: object };
    const parsed = parseScreenFixture({
      ...fixture,
      record: { ...fixture.record, phase: "dancing" },
    });
    expect(parsed.ok).toBe(false);
  });

  it("dcb_wu_028_a_fixture_that_opens_a_view_or_dialog_the_tab_cannot_open_fails_the_check", () => {
    const fixture = readJson(path.join(SCREENS, "unit.json")) as object;
    const parsed = parseScreenFixture({
      ...fixture,
      open: { kind: "dialog", name: "approve", subject: null },
    });
    expect(parsed).toEqual({ ok: false, error: "open: the tab cannot open the dialog approve" });
    expect(
      parseScreenFixture({ ...fixture, open: { kind: "view", name: "unit", subject: "WU-002" } })
        .ok,
    ).toBe(true);
    expect(
      parseScreenFixture({ ...fixture, open: { kind: "view", name: "unit", subject: null } }),
    ).toEqual({ ok: false, error: "open: the view unit needs a subject" });
  });

  it("dcb_wu_028_a_fixture_file_with_another_key_fails_the_check", () => {
    const fixture = readJson(path.join(SCREENS, "no-delivery.json")) as object;
    expect(parseScreenFixture({ ...fixture, now: "2026-12-15T09:40:00Z" }).ok).toBe(false);
    const noOpen: Record<string, unknown> = { ...fixture };
    delete noOpen.open;
    expect(parseScreenFixture(noOpen).ok).toBe(false);
  });
});

describe("DCB-WU-028 the registration of the fixture project", () => {
  it("dcb_wu_028_with_roubo_e2e_the_server_registers_demo_with_the_bench_fixture", () => {
    const registration = registerScreenFixturesAtStart({ ROUBO_E2E: "1" });
    expect(registration).toMatchObject({
      projectId: SCREEN_FIXTURE_PROJECT_ID,
      bench: SCREEN_FIXTURE_BENCH,
    });
    expect(SCREEN_FIXTURE_PROJECT_ID).toBe("demo");
    expect(SCREEN_FIXTURE_BENCH).toBe("fixture");
    expect(fs.realpathSync(registration?.dir ?? "")).toBe(fs.realpathSync(SCREENS));
    expect(screenFixtureRegistration()).toBe(registration);
  });

  it("dcb_wu_028_without_roubo_e2e_the_server_registers_no_project_demo", () => {
    expect(registerScreenFixturesAtStart({})).toBeUndefined();
    expect(registerScreenFixturesAtStart({ ROUBO_E2E: "0" })).toBeUndefined();
    expect(screenFixtureRegistration()).toBeUndefined();
  });

  it("dcb_wu_028_finds_the_fixture_folder_from_the_bundle_of_the_server", () => {
    expect(resolveScreenFixturesDir(path.join(REPO, "server", "dist"))).toBe(SCREENS);
    expect(resolveScreenFixturesDir(os.tmpdir())).toBeUndefined();
  });
});

describe("DCB-WU-028 the routes of the fixture bench", () => {
  const base = "/api/projects/demo/benches/fixture";

  it("dcb_wu_028_answers_the_fixture_of_a_screen", async () => {
    registerScreenFixtures(SCREENS);
    const res = await request(appOf()).get(`${base}/delivery/screens/delivery`);
    expect(res.status).toBe(200);
    const body = res.body as ScreenFixtureResponse;
    expect(body.found).toBe(true);
    if (body.found) expect(body.view.contract).toBe("v3");
  });

  it("dcb_wu_028_answers_found_false_for_a_screen_with_no_fixture", async () => {
    registerScreenFixtures(SCREENS);
    const res = await request(appOf()).get(`${base}/delivery/screens/nothing-here`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ screen: "nothing-here", found: false });
  });

  it("dcb_wu_028_answers_the_fixture_bench_and_its_screens", async () => {
    registerScreenFixtures(SCREENS);
    const res = await request(appOf()).get(base);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      projectId: "demo",
      bench: "fixture",
      benchId: 0,
      screens: PROTOTYPE_SCREENS,
    });
  });

  it("dcb_wu_028_answers_an_empty_timeline_for_a_unit_that_no_event_names", async () => {
    registerScreenFixtures(SCREENS);
    const res = await request(appOf()).get(
      "/api/projects/demo/benches/0/delivery/v3/timeline?unit=WU-002",
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ events: [] });
  });

  it("dcb_wu_029_serves_the_events_of_the_unit_fixture_as_the_timeline_of_its_unit", async () => {
    registerScreenFixtures(SCREENS);
    const unit = found(SCREENS, "unit");
    const subject = unit.fixture.open?.subject;
    if (subject === null || subject === undefined) throw new Error("no unit");
    const res = await request(appOf()).get(
      `/api/projects/demo/benches/0/delivery/v3/timeline?unit=${subject}`,
    );
    expect(res.status).toBe(200);
    const events = (res.body as { events: Array<{ seq: number }> }).events;
    expect(events.length).toBeGreaterThan(0);
    expect(events).toEqual(unit.fixture.events);
    // Oldest first, as the timeline of a real bench.
    expect(events.map((event) => event.seq)).toEqual(
      [...events.map((event) => event.seq)].sort((a, b) => a - b),
    );
    expect(screenFixtureTimeline(SCREENS, subject)).toEqual(unit.fixture.events);
    const none = await request(appOf()).get("/api/projects/demo/benches/0/delivery/v3/timeline");
    expect(none.body).toEqual({ events: [] });
  });

  it("test_dcb_tc_017_answers_the_digest_of_the_digest_file_and_takes_a_mark", async () => {
    registerScreenFixtures(SCREENS);
    const read = await request(appOf()).get("/api/projects/demo/benches/0/delivery/v3/digest");
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ lastViewedSeq: 38, seq: 42, complete: true });
    const entries = (read.body as { entries: Array<{ kind: string; id: string; status: string }> })
      .entries;
    expect(entries.map((entry) => [entry.kind, entry.id, entry.status])).toEqual([
      ["unit", "WU-010", "merged"],
      ["unit", "WU-014", "done"],
      ["decision", "D-1", "raised"],
      ["drift", "DR-1", "amend"],
    ]);
    const seen = await request(appOf())
      .post("/api/projects/demo/benches/0/delivery/v3/digest/seen")
      .send({});
    expect(seen.status).toBe(204);
  });

  it("answers a digest that lists nothing when the folder has no digest file", async () => {
    registerScreenFixtures(tempDir());
    const read = await request(appOf()).get("/api/projects/demo/benches/0/delivery/v3/digest");
    expect(read.status).toBe(200);
    expect(read.body).toEqual({ lastViewedSeq: null, seq: 0, complete: true, entries: [] });
  });

  it("test_dcb_tc_017_answers_the_cases_of_the_digest_file_as_the_test_plan_with_its_results", async () => {
    registerScreenFixtures(SCREENS);
    const read = await request(appOf()).get("/api/projects/demo/benches/0/testbench/plan");
    expect(read.status).toBe(200);
    const body = read.body as {
      plan: unknown;
      results: { caseResults: Record<string, { derivedStatus: string }> };
      stale: boolean;
      currentCaseIds: string[];
    };
    const plan = TestCasesPlanSchema.parse(body.plan);
    expect(plan.cases).toHaveLength(28);
    expect(body.stale).toBe(false);
    // A case that was not run has no result, and each result is current.
    expect(Object.keys(body.results.caseResults)).toEqual(body.currentCaseIds);
    expect(body.results.caseResults["TC-001"]?.derivedStatus).toBe("passed");
    expect(body.results.caseResults["TC-013"]?.derivedStatus).toBe("failed");
    expect(body.results.caseResults["TC-015"]).toBeUndefined();
    expect(BenchResultsSchema.safeParse(body.results).success).toBe(true);
  });

  it("test_dcb_tc_085_the_gate_case_of_the_decisions_file_is_a_case_of_the_plan_with_a_step", () => {
    const decisions = found(SCREENS, "decisions");
    if (decisions.view.contract !== "v3") throw new Error("not v3");
    const gate = decisions.view.record.decisions.find((item) => item.kind === "gate_case");
    const plan = screenFixturePlan(SCREENS)?.plan;
    const planCase = plan?.cases.find((item) => item.id === gate?.case);
    // The card of the gate case reads its case from the plan of the fixture
    // bench, so the case is in it, with a step and what the step expects.
    expect(planCase?.steps).toEqual([
      {
        id: "TC-013-S1",
        instruction: "Set the model of WU-003 to another model, then confirm the plan.",
        observations: [
          {
            id: "TC-013-S1-O1",
            expected: "The kernel reads one confirmation that changes WU-003 only.",
          },
        ],
      },
    ]);
    // A case with no step in its file has none in the plan.
    expect(plan?.cases.find((item) => item.id === "TC-001")?.steps).toEqual([]);
  });

  it("passes the read of the test plan on when the folder has no case", async () => {
    registerScreenFixtures(tempDir());
    const read = await request(appOf()).get("/api/projects/demo/benches/0/testbench/plan");
    expect(read.status).toBe(404);
  });

  it("dcb_wu_008_answers_no_spec_and_no_project_agent_for_the_setup_screen", async () => {
    registerScreenFixtures(SCREENS);
    const specs = await request(appOf()).get("/api/projects/demo/testbench/specs");
    expect(specs.status).toBe(200);
    expect(specs.body).toEqual({ specs: [], invalid: [] });
    const agents = await request(appOf()).get("/api/projects/demo/agents");
    expect(agents.status).toBe(200);
    expect(agents.body).toEqual({ agents: [], orphanedOverrides: [] });
  });

  it("dcb_wu_008_the_setup_file_opens_the_setup_dialog_of_a_bench_with_no_record", () => {
    const read = found(SCREENS, "setup");
    expect(read.fixture.record).toBeNull();
    expect(read.view).toEqual({ contract: "none" });
    expect(read.fixture.open).toEqual({ kind: "dialog", name: "setup", subject: null });
  });

  it("dcb_wu_011_the_host_files_show_a_stopped_host_and_a_host_outside_roubo", () => {
    for (const screen of ["host-stopped", "relaunch", "relaunch-model"]) {
      const read = found(SCREENS, screen);
      if (read.view.contract !== "v3") throw new Error(`${screen} is not a v3 view`);
      expect(hostStopped(read.view.record, read.view.now), screen).toBe(true);
    }
    const stopped = found(SCREENS, "host-stopped");
    expect(stopped.fixture.session.state).toBe("ended");
    expect(stopped.fixture.open).toBeNull();

    const outside = found(SCREENS, "session-outside");
    if (outside.view.contract !== "v3") throw new Error("session-outside is not a v3 view");
    expect(hostStopped(outside.view.record, outside.view.now)).toBe(false);
    expect(outside.fixture.session.state).toBe("none");
    expect(outside.fixture.open).toBeNull();
  });

  it("dcb_wu_012_the_steer_file_opens_the_steer_view_with_notes_and_their_directives", () => {
    const steer = found(SCREENS, "steer");
    expect(steer.fixture.open).toEqual({ kind: "view", name: "steer", subject: null });
    if (steer.view.contract !== "v3") throw new Error("steer is not a v3 view");
    expect(steer.view.record.phase).toBe("running");
    expect(steer.view.history.map((control) => control.kind)).toEqual([
      "steering.note",
      "steering.note",
      "steering.note",
      "steering.note",
    ]);
    // The first two notes are handled, and each has the directive of its
    // number. The kernel refused the third, and the fourth waits.
    expect(steer.view.record.controls.handled_seq).toBe(3);
    expect(steer.view.record.controls.refused.map((refused) => refused.seq)).toEqual([3]);
    expect(steer.view.controls.map((control) => control.control_seq)).toEqual([4]);
    const fromBench = steer.view.record.directives.filter((d) => d.source === "bench");
    expect(fromBench.map((d) => d.seq)).toEqual([1, 2]);
  });

  it("dcb_wu_012_the_lifecycle_files_hold_the_phase_of_their_screen", () => {
    const phases: Record<string, string> = {
      paused: "paused",
      "wound-down": "wound_down",
      approval: "awaiting_approval",
      complete: "complete",
    };
    for (const [screen, phase] of Object.entries(phases)) {
      const read = found(SCREENS, screen);
      if (read.view.contract !== "v3") throw new Error(`${screen} is not a v3 view`);
      expect(read.view.record.phase, screen).toBe(phase);
      expect(read.fixture.open, screen).toBeNull();
    }
    const approval = found(SCREENS, "approval");
    if (approval.view.contract !== "v3") throw new Error("approval is not a v3 view");
    expect(approval.view.record.gates.every((gate) => gate.status === "passed")).toBe(true);
    // Without a history in the file, the history is the controls.
    expect(approval.view.history).toEqual(approval.view.controls);
  });

  it("dcb_wu_011_the_relaunch_files_open_the_dialogs_of_the_relaunch", () => {
    const live = found(SCREENS, "relaunch");
    expect(live.fixture.session.state).toBe("live");
    expect(live.fixture.open).toEqual({ kind: "dialog", name: "relaunch", subject: null });
    const model = found(SCREENS, "relaunch-model");
    expect(model.fixture.session.state).toBe("ended");
    expect(model.fixture.open).toEqual({ kind: "dialog", name: "relaunch-model", subject: null });
  });

  it("dcb_wu_028_answers_500_for_a_fixture_that_fails_its_check", async () => {
    const dir = tempDir();
    try {
      fs.writeFileSync(path.join(dir, "bad.json"), "[]");
      registerScreenFixtures(dir);
      const res = await request(appOf()).get(`${base}/delivery/screens/bad`);
      expect(res.status).toBe(500);
      expect(res.body).toMatchObject({ code: "INVALID_FIXTURE" });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("dcb_wu_028_without_the_registration_each_route_passes_the_request_on", async () => {
    const app = appOf();
    for (const url of [
      base,
      `${base}/delivery/screens/delivery`,
      "/api/projects/demo/benches/0/delivery/v3/timeline",
      "/api/projects/demo/benches/0/delivery/v3/digest",
      "/api/projects/demo/testbench/specs",
      "/api/projects/demo/agents",
    ]) {
      const res = await request(app).get(url);
      expect(res.status, url).toBe(404);
      expect(res.body, url).toEqual({ error: "Project not found" });
    }
  });
});
