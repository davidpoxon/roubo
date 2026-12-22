import { readFileSync } from "node:fs";
import { assert, describe, expect, it } from "vitest";
import {
  DELIVERY_EVENT_SCHEMA_ID,
  DELIVERY_EVENT_SCHEMA_VERSION,
  validateDeliveryRecord,
  type DeliveryEvent,
  type DeliveryRecord,
} from "./delivery-observation-contract.js";
import {
  DELIVERY_CONTROL_SCHEMA_ID,
  DELIVERY_CONTROL_SCHEMA_VERSION,
  type DeliveryControl,
} from "./delivery-control-contract.js";
import { foldDelivery } from "./delivery-reducer.js";
import { resolvePlan } from "./lifecycle-resolver.js";
import {
  selectApprovalAvailability,
  selectDecisionHolds,
  selectDecisionPile,
  selectDecisionThread,
  selectDependencyEdges,
  selectDependencyOrder,
  selectGateAnchors,
  selectGatesAfterUnit,
  selectGateState,
  selectMetCases,
  selectMode,
  selectModeSwitch,
  selectNextBoundary,
  selectOpenDecisions,
  selectProgress,
  selectProvisionalMarks,
  selectReview,
  selectReviewStack,
  selectReviewedAgentDecisions,
  selectBoundaryPanel,
  selectStalenessAge,
  selectSteeringFor,
  selectSteeringNotes,
  selectUnitDependencies,
  selectUnitStack,
  selectUnitStatus,
  selectUnitsInStackOrder,
} from "./delivery-selectors.js";
import type { CaseResult, TestCasesPlan } from "./testbench-contracts.js";

const fixtureRecord = (): DeliveryRecord => {
  const raw: unknown = JSON.parse(
    readFileSync(new URL("./__fixtures__/delivery-record.json", import.meta.url), "utf8"),
  );
  const parsed = validateDeliveryRecord(raw);
  if (!parsed.ok) throw new Error(parsed.errors.join("\n"));
  return parsed.data;
};

function event(
  seq: number,
  type: string,
  payload: Record<string, unknown>,
  unit_id?: string,
): DeliveryEvent {
  return {
    $schema: DELIVERY_EVENT_SCHEMA_ID,
    schemaVersion: DELIVERY_EVENT_SCHEMA_VERSION,
    delivery_id: "demo-delivery-1",
    type,
    seq,
    ts: "2026-10-16T10:00:00Z",
    payload,
    ...(unit_id !== undefined ? { unit_id } : {}),
  };
}

describe("delivery selectors", () => {
  it("selectDecisionHolds holds the units that build on a decision and lets the rest continue", () => {
    const snapshot = foldDelivery({ record: fixtureRecord(), events: [] });
    // decision-1 of unit A names no affected units: B and C depend on A, and A
    // itself is done, so it is in neither list.
    expect(selectDecisionHolds(snapshot, snapshot.decisionsById["decision-1"])).toEqual({
      held: ["B", "C"],
      continuing: ["D"],
    });
    // decision-2 of unit B names B and C: its own unit B goes on with the default.
    expect(selectDecisionHolds(snapshot, snapshot.decisionsById["decision-2"])).toEqual({
      held: ["C"],
      continuing: ["B", "D"],
    });
    // A finished unit leaves both lists.
    const later = foldDelivery({
      record: fixtureRecord(),
      events: [
        event(8, "unit.changed", { status: "done" }, "C"),
        event(9, "unit.changed", { status: "skipped" }, "D"),
      ],
    });
    expect(selectDecisionHolds(later, later.decisionsById["decision-1"])).toEqual({
      held: ["B"],
      continuing: [],
    });
  });

  it("selectUnitStatus reads the status word and its kind, null for an unknown unit", () => {
    const snapshot = foldDelivery({ record: fixtureRecord(), events: [] });
    expect(selectUnitStatus(snapshot, "A")).toEqual({ status: "done", kind: "done" });
    expect(selectUnitStatus(snapshot, "B")).toEqual({ status: "running", kind: "running" });
    expect(selectUnitStatus(snapshot, "ZZ")).toEqual({ status: null, kind: null });
  });

  it("selectUnitStatus reads an unknown status word as other", () => {
    const snapshot = foldDelivery({
      record: fixtureRecord(),
      events: [event(8, "unit.changed", { status: "reviewing" }, "C")],
    });
    expect(selectUnitStatus(snapshot, "C")).toEqual({ status: "reviewing", kind: "other" });
  });

  it("selectUnitStack gives the stack, layer, members and position", () => {
    const snapshot = foldDelivery({ record: fixtureRecord(), events: [] });
    expect(selectUnitStack(snapshot, "C")).toEqual({
      stack: "A",
      layer: 2,
      members: ["A", "B", "C"],
      index: 2,
    });
    expect(selectUnitStack(snapshot, "D")).toEqual({
      stack: "D",
      layer: 0,
      members: ["D"],
      index: 0,
    });
    expect(selectUnitStack(snapshot, "ZZ")).toBeNull();
  });

  it("selectors read ids and stack names that are Object.prototype member names as absent", () => {
    const snapshot = foldDelivery({ record: fixtureRecord(), events: [] });
    expect(selectUnitStatus(snapshot, "toString")).toEqual({ status: null, kind: null });
    expect(selectUnitStatus(snapshot, "__proto__")).toEqual({ status: null, kind: null });
    expect(selectUnitStack(snapshot, "constructor")).toBeNull();
    expect(selectGateState(snapshot, "hasOwnProperty")).toBeNull();
    expect(selectGateState(snapshot, "valueOf")).toBeNull();
  });

  it("selectUnitStack gives no members for a stack named after an Object.prototype member", () => {
    const snapshot = foldDelivery({
      record: fixtureRecord(),
      events: [
        event(8, "unit.changed", { stack: "toString" }, "D"),
        event(9, "unit.changed", { stack: "constructor" }, "C"),
      ],
    });
    expect(selectUnitStack(snapshot, "D")).toEqual({
      stack: "toString",
      layer: 0,
      members: [],
      index: -1,
    });
    expect(selectUnitStack(snapshot, "C")).toEqual({
      stack: "constructor",
      layer: 2,
      members: [],
      index: -1,
    });
  });

  it("selectUnitsInStackOrder skips a listed id that only Object.prototype knows", () => {
    const record = fixtureRecord();
    record.stack.stacks = { A: ["A", "toString", "B", "constructor", "C"] };
    const snapshot = foldDelivery({ record, events: [] });
    expect(selectUnitsInStackOrder(snapshot).map((unit) => unit.id)).toEqual(["A", "B", "C", "D"]);
  });

  it("selectGateState gives the record's gate and its evaluated state", () => {
    const snapshot = foldDelivery({ record: fixtureRecord(), events: [] });
    const view = selectGateState(snapshot, "gate-after-b");
    expect(view?.gate.status).toBe("pending");
    expect(view?.state.status).toBe("stale");
    expect(selectGateState(snapshot, "nope")).toBeNull();
  });

  it("selectProgress returns the cases met and requirements covered counts", () => {
    const snapshot = foldDelivery({ record: fixtureRecord(), events: [] });
    expect(selectProgress(snapshot)).toEqual({
      cases: { met: 0, total: 0 },
      requirements: { met: 0, total: 0 },
      caseList: [],
    });
  });

  it("SB-TC-022 counts 3 of 10 cases met and covered requirements while A and B are done", () => {
    const record = fixtureRecord();
    const caseId = (n: number) => `DEMO-TC-${String(n).padStart(3, "0")}`;
    const ids = Array.from({ length: 10 }, (_, index) => caseId(index + 1));
    const requirementOf = (index: number) =>
      index < 2 ? "DEMO-FR-001" : index < 3 ? "DEMO-FR-002" : "DEMO-FR-003";
    const plan: TestCasesPlan = {
      $schema: "https://roubo.dev/schema/testbench/test-cases/v1.2.0.json",
      schemaVersion: "1.2.0",
      specSlug: "demo",
      // DEMO-FR-001 links the first two cases, DEMO-FR-002 the third, DEMO-FR-003 the rest.
      cases: ids.map((id, index) => ({
        id,
        title: id,
        area: "demo",
        level: 1,
        type: "functional",
        steps: [],
        tags: [],
        linked_requirement_ids: [requirementOf(index)],
        linked_user_story_ids: [],
      })),
    };
    const passed: CaseResult = { observationMarks: {}, derivedStatus: "passed", notes: [] };
    const snapshot = foldDelivery({
      record: {
        ...record,
        stack: {
          ...record.stack,
          gates: [
            { id: "gate-after-b", after: ["B"], status: "pending", cases: ids.slice(0, 5) },
            { id: "gate-after-c", after: ["C"], status: "pending", cases: ids.slice(5) },
          ],
        },
        units: record.units.map((unit) =>
          unit.id === "B"
            ? { ...unit, status: "done", pr_url: "https://github.com/demo/demo/pull/2" }
            : unit,
        ),
      },
      events: [],
      plan,
      results: {
        planHash: record.plan_hash,
        updatedAt: "2026-10-16T09:30:00Z",
        caseResults: { [ids[0]]: passed, [ids[1]]: passed, [ids[2]]: passed },
      },
    });

    const progress = selectProgress(snapshot);
    expect(progress.cases).toEqual({ met: 3, total: 10 });
    // DEMO-FR-001 and DEMO-FR-002 are covered; DEMO-FR-003 has unmet cases.
    expect(progress.requirements).toEqual({ met: 2, total: 3 });
    // The gate the cases met reads the same way.
    expect(selectGateState(snapshot, "gate-after-b")?.state.status).toBe("pending");
    expect(selectMetCases(snapshot).map((entry) => [entry.id, entry.metBy, entry.prUrl])).toEqual([
      [ids[0], "B", "https://github.com/demo/demo/pull/2"],
      [ids[1], "B", "https://github.com/demo/demo/pull/2"],
      [ids[2], "B", "https://github.com/demo/demo/pull/2"],
    ]);
  });

  it("SB-TC-022 leaves a case no gate names and a retired gating case out of the cases met", () => {
    const record = fixtureRecord();
    const caseId = (n: number) => `DEMO-TC-${String(n).padStart(3, "0")}`;
    const ids = Array.from({ length: 12 }, (_, index) => caseId(index + 1));
    const plan: TestCasesPlan = {
      $schema: "https://roubo.dev/schema/testbench/test-cases/v1.2.0.json",
      schemaVersion: "1.2.0",
      specSlug: "demo",
      cases: ids.map((id, index) => ({
        id,
        title: id,
        area: "demo",
        level: 1,
        type: "functional",
        steps: [],
        tags: [],
        // DEMO-FR-001 links the first three cases, DEMO-FR-009 only the one no
        // gate names, and DEMO-FR-002 the rest.
        linked_requirement_ids: [
          index < 3 ? "DEMO-FR-001" : index === 10 ? "DEMO-FR-009" : "DEMO-FR-002",
        ],
        linked_user_story_ids: [],
        // The twelfth case is retired.
        ...(index === 11 && { lifecycle: { state: "retired" as const, reason: "Obsolete" } }),
      })),
    };
    const passed: CaseResult = { observationMarks: {}, derivedStatus: "passed", notes: [] };
    const snapshot = foldDelivery({
      record: {
        ...record,
        stack: {
          ...record.stack,
          gates: [
            { id: "gate-after-b", after: ["B"], status: "pending", cases: ids.slice(0, 5) },
            // The eleventh case is in no gate; the retired twelfth is.
            {
              id: "gate-after-c",
              after: ["C"],
              status: "pending",
              cases: [...ids.slice(5, 10), ids[11]],
            },
          ],
        },
      },
      events: [],
      plan,
      results: {
        planHash: record.plan_hash,
        updatedAt: "2026-10-16T09:30:00Z",
        caseResults: {
          [ids[0]]: passed,
          [ids[1]]: passed,
          [ids[2]]: passed,
          [ids[10]]: passed,
          [ids[11]]: passed,
        },
      },
      lifecycle: {
        resolutions: resolvePlan(plan, {
          plans: new Map([["demo", plan]]),
          specLifecycles: new Map(),
        }),
      },
    });

    const progress = selectProgress(snapshot);
    expect(progress.cases).toEqual({ met: 3, total: 10 });
    // DEMO-FR-001 is covered; DEMO-FR-002 has unmet cases. DEMO-FR-009 links only
    // the case no gate names, so it is not counted, although that case passed.
    expect(progress.requirements).toEqual({ met: 1, total: 2 });
    expect(progress.caseList.map((entry) => entry.id)).toEqual(ids.slice(0, 10));
    expect(selectMetCases(snapshot).map((entry) => entry.id)).toEqual(ids.slice(0, 3));
    expect(selectGateState(snapshot, "gate-after-c")?.state.lifecycleExcludedCaseIds).toEqual([
      ids[11],
    ]);
  });

  it("selectUnitsInStackOrder walks the stacks base first, then unlisted units", () => {
    const record = fixtureRecord();
    record.stack.stacks = { D: ["D"], A: ["A", "B"] };
    const snapshot = foldDelivery({ record, events: [] });
    expect(selectUnitsInStackOrder(snapshot).map((unit) => unit.id)).toEqual(["D", "A", "B", "C"]);
  });

  it("selectNextBoundary picks the first running unit as a finish boundary with its queue", () => {
    const snapshot = foldDelivery({ record: fixtureRecord(), events: [] });
    const boundary = selectNextBoundary(snapshot);
    expect(boundary?.unitId).toBe("B");
    expect(boundary?.kind).toBe("finish");
    // decision-1 is open but raised by A, so B's queue holds no decision.
    expect(boundary?.decisions).toEqual([]);
    expect(boundary?.steering.map((note) => note.id)).toEqual(["steering-1"]);
  });

  it("selectNextBoundary falls back to the first pending unit as a start boundary", () => {
    const snapshot = foldDelivery({
      record: fixtureRecord(),
      events: [
        event(8, "unit.changed", { status: "done" }, "B"),
        event(
          9,
          "decision.raised",
          { decision_id: "d-c", question: "Q?", options: ["a", "b"], default: "a" },
          "C",
        ),
        event(
          10,
          "decision.raised",
          {
            decision_id: "d-c2",
            question: "Q2?",
            options: ["a", "b"],
            default: "a",
            status: "answered",
          },
          "C",
        ),
        event(11, "steering.added", { steering_id: "s-all", note: "Everyone." }),
      ],
    });
    const boundary = selectNextBoundary(snapshot);
    expect(boundary?.unitId).toBe("C");
    expect(boundary?.kind).toBe("start");
    expect(boundary?.decisions.map((decision) => decision.id)).toEqual(["d-c"]);
    expect(boundary?.steering.map((note) => note.id)).toEqual(["steering-1", "s-all"]);
  });

  it("selectNextBoundary is null when no unit is running or pending", () => {
    const snapshot = foldDelivery({
      record: fixtureRecord(),
      events: [
        event(8, "unit.changed", { status: "done" }, "B"),
        event(9, "unit.changed", { status: "skipped" }, "C"),
        event(10, "unit.changed", { status: "jammed" }, "D"),
      ],
    });
    expect(selectNextBoundary(snapshot)).toBeNull();
    expect(snapshot.jams).toEqual(["D"]);
  });

  it("selectOpenDecisions and selectSteeringFor filter by unit", () => {
    const snapshot = foldDelivery({ record: fixtureRecord(), events: [] });
    expect(selectOpenDecisions(snapshot).map((decision) => decision.id)).toEqual(["decision-1"]);
    expect(selectOpenDecisions(snapshot, "A").map((decision) => decision.id)).toEqual([
      "decision-1",
    ]);
    expect(selectOpenDecisions(snapshot, "B")).toEqual([]);
    expect(selectSteeringFor(snapshot, "A")).toEqual([]);
    expect(selectSteeringFor(snapshot, "C").map((note) => note.id)).toEqual(["steering-1"]);
  });

  describe("steering notes and the boundary panel", () => {
    function control(
      seq: number,
      kind: "steering-note" | "role-change" | "approval",
      status: DeliveryControl["status"],
      body: Record<string, unknown>,
      targetId?: string,
    ): DeliveryControl {
      return {
        $schema: DELIVERY_CONTROL_SCHEMA_ID,
        schemaVersion: DELIVERY_CONTROL_SCHEMA_VERSION,
        delivery_id: "demo-delivery-1",
        control_seq: seq,
        kind,
        ...(targetId !== undefined && { target_id: targetId }),
        body,
        durability: "durable",
        issued_at: "2026-10-16T10:00:00Z",
        status,
      } as DeliveryControl;
    }

    const note = (seq: number, status: DeliveryControl["status"], text = `Note ${seq}.`) =>
      control(seq, "steering-note", status, { note: text, unit_ids: [], applies_at: "B" });

    it("SB-TC-039 selectSteeringNotes reads a note queued until its read-back, then applied with the read-back text", () => {
      const record = fixtureRecord();
      const queued = foldDelivery({
        record,
        events: [event(8, "unit.changed", { status: "done" }, "B")],
        controls: [note(1, "delivered")],
      });
      expect(selectSteeringNotes(queued)).toEqual([
        {
          controlSeq: 1,
          note: "Note 1.",
          appliesAt: "B",
          state: "queued",
          readBack: null,
          issuedAt: "2026-10-16T10:00:00Z",
        },
      ]);

      const applied = foldDelivery({
        record,
        events: [
          event(8, "unit.changed", { status: "done" }, "B"),
          event(9, "steering.added", {
            steering_id: "s-2",
            note: "Will do from C on.",
            control_seq: 1,
          }),
        ],
        controls: [note(1, "applied")],
      });
      expect(applied.steeringById["s-2"]?.control_seq).toBe(1);
      expect(selectSteeringNotes(applied)).toEqual([
        expect.objectContaining({
          controlSeq: 1,
          state: "applied",
          readBack: "Will do from C on.",
        }),
      ]);
    });

    it("SB-TC-039 selectSteeringNotes leaves out a superseded note and reads a refused one as rejected", () => {
      const snapshot = foldDelivery({
        record: fixtureRecord(),
        events: [],
        controls: [note(1, "superseded"), note(2, "rejected"), note(3, "pending")],
      });
      expect(selectSteeringNotes(snapshot).map((view) => [view.controlSeq, view.state])).toEqual([
        [2, "rejected"],
        [3, "queued"],
      ]);
    });

    it("SB-TC-040 selectBoundaryPanel names the next boundary and lists every queued note and role change", () => {
      const record = fixtureRecord();
      const controls = [
        control(1, "role-change", "pending", { tier: "balanced" }, "unit-coder"),
        note(2, "delivered"),
        control(3, "approval", "pending", {}),
        control(4, "role-change", "pending", { tier: "fast", effort: "high" }, "main"),
      ];
      const before = selectBoundaryPanel(foldDelivery({ record, events: [], controls }));
      expect(before.boundary).toMatchObject({ unitId: "B", kind: "finish" });
      expect(before.queued).toEqual([
        { kind: "role-change", controlSeq: 1, role: "unit-coder", tier: "balanced", effort: null },
        { kind: "steering-note", controlSeq: 2, note: "Note 2.", appliesAt: "B" },
        { kind: "role-change", controlSeq: 4, role: "main", tier: "fast", effort: "high" },
      ]);

      // After the boundary event with the read-backs of all three.
      const after = selectBoundaryPanel(
        foldDelivery({
          record,
          events: [
            event(8, "unit.changed", { status: "done" }, "B"),
            event(9, "unit.changed", { status: "running" }, "C"),
          ],
          controls: [
            control(1, "role-change", "applied", { tier: "balanced" }, "unit-coder"),
            note(2, "applied"),
            control(3, "approval", "pending", {}),
            control(4, "role-change", "applied", { tier: "fast", effort: "high" }, "main"),
          ],
        }),
      );
      expect(after.boundary).toMatchObject({ unitId: "C", kind: "finish" });
      expect(after.queued).toEqual([]);
    });
  });

  it("SB-TC-036: selectDecisionPile puts the newest decision on top and keeps defaulted and overturned ones", () => {
    const raised = (seq: number, id: string) =>
      event(seq, "decision.raised", {
        decision_id: id,
        question: `Question ${id}?`,
        options: ["one", "two"],
        default: "one",
      });
    const snapshot = foldDelivery({
      record: fixtureRecord(),
      events: [
        raised(8, "decision-3"),
        raised(9, "decision-4"),
        raised(10, "decision-5"),
        event(11, "decision.defaulted", { decision_id: "decision-3" }),
        event(12, "decision.answered", { decision_id: "decision-5", answer: "two" }),
        raised(13, "decision-6"),
        event(14, "decision.defaulted", { decision_id: "decision-6" }),
        event(15, "decision.overturned", { decision_id: "decision-6", option: "two" }),
      ],
    });
    // decision-3, decision-4 and decision-6 share a raised_at, so the id breaks
    // the tie; decision-2 was decided by the agent and decision-5 was answered.
    expect(selectDecisionPile(snapshot).map((decision) => decision.id)).toEqual([
      "decision-6",
      "decision-4",
      "decision-3",
      "decision-1",
    ]);
  });

  it("selectStalenessAge reads the age the fold computed", () => {
    const record = fixtureRecord();
    expect(selectStalenessAge(foldDelivery({ record, events: [] }))).toBeNull();
    const now = Date.parse("2026-10-16T09:31:00Z");
    expect(selectStalenessAge(foldDelivery({ record, events: [], now }))).toBe(60_000);
  });
});

describe("delivery selectors: decision mode (SB-FR-040)", () => {
  it("selectMode and selectReview read the mode and the review section", () => {
    const snapshot = foldDelivery({
      record: fixtureRecord(),
      events: [event(8, "mode.changed", { value: "auto", pending: "attended" })],
    });
    expect(selectMode(snapshot)).toEqual({ value: "auto", pending: "attended" });
    expect(selectReview(snapshot)).toEqual({ status: "pending", unreviewed: ["decision-2"] });
  });

  it("SB-TC-084 selectModeSwitch shows a switch pending until its mode.changed read-back", () => {
    const modeSwitch = (
      seq: number,
      mode: string,
      status: DeliveryControl["status"],
    ): DeliveryControl =>
      ({
        $schema: DELIVERY_CONTROL_SCHEMA_ID,
        schemaVersion: DELIVERY_CONTROL_SCHEMA_VERSION,
        delivery_id: "demo-delivery-1",
        control_seq: seq,
        kind: "mode_switch",
        body: { mode },
        durability: "durable",
        issued_at: "2026-10-16T10:00:00Z",
        status,
      }) as DeliveryControl;
    const record: DeliveryRecord = {
      ...fixtureRecord(),
      mode: { value: "attended", pending: null },
    };

    expect(selectModeSwitch(foldDelivery({ record, events: [] }))).toEqual({
      value: "attended",
      pending: null,
      pendingControlSeq: null,
    });
    // Pending or delivered, the switch waits; the mode in effect stays.
    for (const status of ["pending", "delivered"] as const) {
      expect(
        selectModeSwitch(
          foldDelivery({ record, events: [], controls: [modeSwitch(3, "auto", status)] }),
        ),
      ).toEqual({ value: "attended", pending: "auto", pendingControlSeq: 3 });
    }
    // The last outstanding switch is the one that waits.
    expect(
      selectModeSwitch(
        foldDelivery({
          record,
          events: [],
          controls: [modeSwitch(3, "auto", "delivered"), modeSwitch(4, "attended", "pending")],
        }),
      ),
    ).toEqual({ value: "attended", pending: "attended", pendingControlSeq: 4 });
    // The read-back applies it: the mode changes and nothing waits.
    expect(
      selectModeSwitch(
        foldDelivery({
          record,
          events: [event(8, "mode.changed", { value: "auto", control_seq: 3 })],
          controls: [modeSwitch(3, "auto", "applied")],
        }),
      ),
    ).toEqual({ value: "auto", pending: null, pendingControlSeq: null });
    // With no switch in the outbox, the record's own pending mode stands.
    expect(
      selectModeSwitch(
        foldDelivery({
          record: { ...record, mode: { value: "attended", pending: "auto" } },
          events: [],
        }),
      ),
    ).toEqual({ value: "attended", pending: "auto", pendingControlSeq: null });
  });

  it("selectReviewStack lists unreviewed agent cards and provisional gate cards, oldest first", () => {
    const snapshot = foldDelivery({
      record: fixtureRecord(),
      events: [
        // Decided at 10:00: younger than the record's provisional gate (09:30)
        // and than decision-2 (decided 09:15).
        event(8, "decision.decided", { decision_id: "decision-1", chosen: "one file per unit" }),
        {
          ...event(9, "gate.provisional", {
            gate_id: "gate-after-b",
            cases: [{ case: "DEMO-TC-001", mark: "met", evidence: "Passed." }],
          }),
          ts: "2026-10-16T09:45:00Z",
        },
      ],
    });
    const stack = selectReviewStack(snapshot);
    expect(stack.map((card) => [card.kind, card.id, card.at])).toEqual([
      ["decision", "decision-2", "2026-10-16T09:15:00Z"],
      ["gate", "gate-after-c", "2026-10-16T09:30:00Z"],
      ["gate", "gate-after-b", "2026-10-16T09:45:00Z"],
      ["decision", "decision-1", "2026-10-16T10:00:00Z"],
    ]);
    const first = stack[0];
    assert(first.kind === "decision");
    expect(first.decision.chosen).toBe("reject it");

    const gate = stack[1];
    assert(gate.kind === "gate");
    expect(gate.gate.provisionalCases?.[0].case).toBe("DEMO-TC-003");
    expect(gate.view.state.status).toBe("stale");
  });

  it("selectReviewStack drops a reviewed decision, a confirmed gate and an operator's answer", () => {
    const snapshot = foldDelivery({
      record: fixtureRecord(),
      events: [
        event(8, "review.outcome", { decision_id: "decision-2", status: "accepted" }),
        event(9, "gate.confirmed", { gate_id: "gate-after-c" }),
        event(10, "decision.decided", {
          decision_id: "decision-1",
          chosen: "one file per unit",
          author: "Ada",
        }),
      ],
    });
    expect(selectReviewStack(snapshot)).toEqual([]);
    expect(selectReview(snapshot).status).toBe("none");
  });

  it("selectReviewStack keeps a partly confirmed gate and orders an unparseable time first", () => {
    const record = fixtureRecord();
    record.decisions[1].decided_at = "sometime";
    const snapshot = foldDelivery({
      record,
      events: [
        event(8, "gate.provisional", {
          gate_id: "gate-after-b",
          cases: [
            { case: "DEMO-TC-001", mark: "met" },
            { case: "DEMO-TC-002", mark: "not_met" },
          ],
        }),
        event(9, "gate.confirmed", { gate_id: "gate-after-b", cases: ["DEMO-TC-001"] }),
      ],
    });
    expect(selectReviewStack(snapshot).map((card) => card.id)).toEqual([
      "decision-2",
      "gate-after-c",
      "gate-after-b",
    ]);
  });

  it("selectDecisionThread gives the thread in stream order, empty when there is none", () => {
    const snapshot = foldDelivery({
      record: fixtureRecord(),
      events: [
        event(8, "review.reply", {
          decision_id: "decision-2",
          text: "Why?",
          author: "Ada",
          control_seq: 2,
        }),
        event(9, "review.reply", { decision_id: "decision-2", text: "Strict.", in_reply_to: "2" }),
      ],
    });
    expect(selectDecisionThread(snapshot, "decision-2").map((m) => [m.author, m.text])).toEqual([
      ["Ada", "Why?"],
      ["agent", "Strict."],
    ]);
    expect(selectDecisionThread(snapshot, "decision-1")).toEqual([]);
    expect(selectDecisionThread(snapshot, "toString")).toEqual([]);
    expect(selectDecisionThread(snapshot, "__proto__")).toEqual([]);
  });

  it("selectProvisionalMarks gives a provisional gate's marks and nothing for any other gate", () => {
    const record = fixtureRecord();
    const snapshot = foldDelivery({ record, events: [] });
    expect(selectProvisionalMarks(snapshot, "gate-after-c")).toEqual(
      record.stack.gates[1].provisionalCases,
    );
    expect(selectProvisionalMarks(snapshot, "gate-after-b")).toEqual([]);
    expect(selectProvisionalMarks(snapshot, "nope")).toEqual([]);
    expect(selectProvisionalMarks(snapshot, "constructor")).toEqual([]);
    const confirmed = foldDelivery({
      record,
      events: [event(8, "gate.confirmed", { gate_id: "gate-after-c" })],
    });
    // Once confirmed the gate is no longer provisional, so it has no marks to review.
    expect(selectProvisionalMarks(confirmed, "gate-after-c")).toEqual([]);
  });
});

describe("delivery selectors: agent decision review (SB-FR-033, SB-FR-034)", () => {
  // The fixture record with no decision, no review and no provisional gate, in
  // auto mode.
  function autoRecord(): DeliveryRecord {
    const record = fixtureRecord();
    return {
      ...record,
      mode: { value: "auto", pending: null },
      review: { status: "none", unreviewed: [] },
      decisions: [],
      stack: {
        ...record.stack,
        gates: record.stack.gates.map((gate) => ({
          id: gate.id,
          after: gate.after,
          status: "pending",
          cases: gate.cases,
        })),
      },
    };
  }

  function decided(seq: number, id: string, minute: number): DeliveryEvent {
    return event(
      seq,
      "decision.decided",
      {
        decision_id: id,
        question: `Which layout for ${id}?`,
        options: ["one file per unit", "one file per stack"],
        default: "one file per unit",
        chosen: "one file per stack",
        rationale: `The rationale of ${id}.`,
        affected_units: ["B", "C"],
        decided_at: `2026-10-16T10:${String(minute).padStart(2, "0")}:00Z`,
      },
      "B",
    );
  }

  it("SB-TC-081: a review call puts the oldest card on top, and after its outcome the next oldest rises", () => {
    const events = [decided(8, "D-2", 2), decided(9, "D-1", 1), decided(10, "D-3", 3)];
    const opened = event(11, "review.opened", {
      trigger: "boundary",
      unreviewed: ["D-1", "D-2", "D-3"],
    });
    const open = foldDelivery({ record: autoRecord(), events: [...events, opened] });
    expect(selectReview(open)).toMatchObject({ status: "open", trigger: "boundary" });
    expect(selectReviewStack(open).map((card) => card.id)).toEqual(["D-1", "D-2", "D-3"]);

    const reviewed = foldDelivery({
      record: autoRecord(),
      events: [
        ...events,
        opened,
        event(12, "review.outcome", { decision_id: "D-1", status: "accepted", summary: "Fine." }),
      ],
    });
    expect(selectReviewStack(reviewed).map((card) => card.id)).toEqual(["D-2", "D-3"]);
    expect(selectReviewedAgentDecisions(reviewed).map((d) => [d.id, d.review?.summary])).toEqual([
      ["D-1", "Fine."],
    ]);
  });

  it("SB-TC-097: approval is unavailable while a review is open and names it, and available once it is done", () => {
    const events = [decided(8, "D-1", 1), decided(9, "D-2", 2)];
    const running = foldDelivery({ record: autoRecord(), events });
    expect(selectApprovalAvailability(running)).toEqual({ available: true, reason: null });

    const opened = event(10, "review.opened", { trigger: "gate", unreviewed: ["D-1", "D-2"] });
    const open = foldDelivery({ record: autoRecord(), events: [...events, opened] });
    const refused = selectApprovalAvailability(open);
    expect(refused.available).toBe(false);
    expect(refused.reason).toMatch(/review is open with 2 cards to review/);

    const done = foldDelivery({
      record: autoRecord(),
      events: [
        ...events,
        opened,
        event(11, "review.outcome", { decision_id: "D-1", status: "accepted" }),
        event(12, "review.outcome", { decision_id: "D-2", status: "accepted" }),
      ],
    });
    expect(selectReview(done).status).toBe("none");
    expect(selectApprovalAvailability(done)).toEqual({ available: true, reason: null });
  });

  it("SB-FR-034: 100 agent decisions stack oldest first and a review call lists all of them", () => {
    const events = Array.from({ length: 100 }, (_, index) =>
      decided(8 + index, `D-${index + 1}`, 0),
    ).map((entry, index) => ({
      ...entry,
      payload: {
        ...entry.payload,
        decided_at: new Date(Date.UTC(2026, 9, 16, 10, 0, index)).toISOString(),
      },
    }));
    const snapshot = foldDelivery({ record: autoRecord(), events });
    const stack = selectReviewStack(snapshot);
    expect(stack).toHaveLength(100);
    expect(stack[0].id).toBe("D-1");
    expect(stack[99].id).toBe("D-100");
    expect(selectReview(snapshot).unreviewed).toHaveLength(100);
  });
});

describe("delivery selectors: dependency order (SB-FR-010)", () => {
  function withUnits(units: DeliveryRecord["units"], stacks: Record<string, string[]>) {
    const record = fixtureRecord();
    return foldDelivery({
      record: { ...record, units, stack: { ...record.stack, stacks } },
      events: [],
    });
  }

  function unit(id: string, stack: string, layer: number, depends_on: string[]) {
    return { id, title: id, status: "pending", stack, layer, depends_on };
  }

  it("selectDependencyEdges gives the depends_on edges between known units", () => {
    const snapshot = foldDelivery({ record: fixtureRecord(), events: [] });
    expect(selectDependencyEdges(snapshot)).toEqual([
      { from: "A", to: "B", kind: "depends_on" },
      { from: "B", to: "C", kind: "depends_on" },
    ]);
    expect(selectUnitDependencies(snapshot, "C")).toEqual(["B"]);
    expect(selectUnitDependencies(snapshot, "A")).toEqual([]);
  });

  it("selectDependencyEdges drops an edge from a unit the snapshot does not carry", () => {
    const snapshot = withUnits([unit("A", "A", 0, ["ghost"]), unit("B", "A", 1, ["A", "A"])], {
      A: ["A", "B"],
    });
    expect(selectDependencyEdges(snapshot).map((edge) => edge.from)).toEqual(["A", "A"]);
    expect(selectUnitDependencies(snapshot, "B")).toEqual(["A"]);
    expect(selectDependencyOrder(snapshot)).toEqual({
      kind: "ordered",
      units: [expect.objectContaining({ id: "A" }), expect.objectContaining({ id: "B" })],
    });
  });

  it("selectDependencyOrder puts each unit after its dependencies, stack order breaking ties", () => {
    const snapshot = foldDelivery({ record: fixtureRecord(), events: [] });
    const order = selectDependencyOrder(snapshot);
    expect(order.kind).toBe("ordered");
    if (order.kind !== "ordered") return;
    expect(order.units.map((entry) => entry.id)).toEqual(["A", "B", "C", "D"]);
  });

  it("selectDependencyOrder moves a unit after a dependency on a later stack", () => {
    const snapshot = withUnits(
      [unit("A", "A", 0, ["D"]), unit("B", "A", 1, ["A"]), unit("D", "D", 0, [])],
      { A: ["A", "B"], D: ["D"] },
    );
    const order = selectDependencyOrder(snapshot);
    expect(order.kind === "ordered" && order.units.map((entry) => entry.id)).toEqual([
      "D",
      "A",
      "B",
    ]);
  });

  it("selectDependencyOrder names the cycle instead of an order", () => {
    const snapshot = withUnits(
      [unit("A", "A", 0, ["C"]), unit("B", "B", 0, ["A"]), unit("C", "C", 0, ["A"])],
      { A: ["A"], B: ["B"], C: ["C"] },
    );
    expect(selectDependencyOrder(snapshot)).toEqual({ kind: "cycle", cycle: ["A", "C"] });
  });

  it("selectDependencyOrder names a unit that depends on itself", () => {
    const snapshot = withUnits([unit("A", "A", 0, ["A"])], { A: ["A"] });
    expect(selectDependencyOrder(snapshot)).toEqual({ kind: "cycle", cycle: ["A"] });
  });

  it("selectDependencyOrder finds the cycle from a unit that only waits on it", () => {
    const snapshot = withUnits(
      [unit("Z", "Z", 0, ["A"]), unit("A", "A", 0, ["C"]), unit("C", "C", 0, ["A"])],
      { Z: ["Z"], A: ["A"], C: ["C"] },
    );
    expect(selectDependencyOrder(snapshot)).toEqual({ kind: "cycle", cycle: ["A", "C"] });
  });

  it("selectGateAnchors places each gate after the last of its after units", () => {
    const record = fixtureRecord();
    const snapshot = foldDelivery({
      record: {
        ...record,
        stack: {
          ...record.stack,
          gates: [
            ...record.stack.gates,
            { id: "gate-both", after: ["C", "A"], status: "pending", cases: [] },
            { id: "gate-ghost", after: ["ghost"], status: "pending", cases: [] },
          ],
        },
      },
      events: [],
    });
    const anchors = selectGateAnchors(snapshot, ["A", "B", "C", "D"]);
    expect(anchors.get("B")?.map((view) => view.gate.id)).toEqual(["gate-after-b"]);
    expect(anchors.get("C")?.map((view) => view.gate.id)).toEqual(["gate-after-c", "gate-both"]);
    expect(anchors.has("A")).toBe(false);
    expect(selectGatesAfterUnit(snapshot, "A").map((view) => view.gate.id)).toEqual(["gate-both"]);
  });
});
