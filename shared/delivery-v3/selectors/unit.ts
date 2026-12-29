// The unit view of the v3 Delivery tab (DCB-WU-002): the facts of one unit,
// the row "Owes", the panel "Rounds" and the lines of its timeline. The facts
// hold the forge facts of the layer and the offer of its merge (DCB-WU-029).
//
// The facts and the row "Owes" come from the record. The timeline is the list
// of events that GET .../delivery/v3/timeline?unit= answers. The rounds take
// their count from the record and their results from the timeline, so a round
// whose events never reached the bench still shows, with no result.

import { DEFAULT_FORGE_ORIGIN } from "../../project-repo";
import type { DeliveryV3Event, DeliveryV3Layer, DeliveryV3Record } from "../contract";
import {
  mergedUnitsOf,
  placesOf,
  selectMergeFirst,
  selectWait,
  type BoardMergeFirst,
  type BoardWait,
} from "./board";
import {
  canMerge,
  selectForgeFacts,
  selectMergeOffer,
  type ForgeFacts,
  type MergeOffer,
} from "./can-merge";
import { judgeHasIt } from "./decisions";
import { keyText, owedText } from "./owed";
import { unitCostEstimate } from "./plan";

export interface UnitFacts {
  unit: string;
  title: string | null;
  kind: string | null;
  repo: string | null;
  stack: string | null;
  role: string | null;
  model: string | null;
  effort: string | null;
  status: string | null;
  attempt: number | null;
  rounds: number;
  checks: string | null;
  costUsd: number | null;
  // The estimate of the cost in the plan in words, a rough range from contract
  // 3.2.0 on, or null when the plan has none or does not know it.
  estCostText: string | null;
  // The units it depends on, and the units that depend on it, in plan order.
  needs: string[];
  neededBy: string[];
  layerState: DeliveryV3Layer["state"] | null;
  base: string | null;
  pr: DeliveryV3Layer["pr"];
  canMerge: boolean;
  // The obligation of the unit in words, or null when it owes nothing.
  owes: string | null;
  wait: BoardWait | null;
  mergeFirst: BoardMergeFirst | null;
  // The forge facts of the layer, or null for a unit with no layer.
  forge: ForgeFacts | null;
  // The offer of the merge of a layer that can merge, else null.
  merge: MergeOffer | null;
}

/** The facts of one unit of the record at `now`. */
export function selectUnitFacts(
  record: DeliveryV3Record,
  unit: string,
  now: string,
  // The forge origin of the project, from `project.repo` (see ./pr-url).
  forgeOrigin: string = DEFAULT_FORGE_ORIGIN,
): UnitFacts {
  const plan = record.plan.units.find((candidate) => candidate.id === unit);
  const entry = record.units.find((candidate) => candidate.id === unit);
  const places = placesOf(record);
  const place = places.get(unit);
  const layer = place?.layer;

  const merged = mergedUnitsOf(record);
  const mergeFirst =
    place === undefined ? null : selectMergeFirst(place.layer, place.stack, places, merged);

  return {
    unit,
    title: plan?.title ?? null,
    kind: plan?.kind ?? null,
    repo: plan?.repo ?? null,
    stack: place?.stack ?? plan?.stack ?? null,
    role: plan?.role ?? null,
    model: plan?.model ?? null,
    effort: plan?.effort ?? null,
    status: entry?.status ?? null,
    attempt: entry?.attempt ?? null,
    rounds: entry?.rounds ?? 0,
    checks: layer?.checks ?? entry?.checks ?? null,
    costUsd: entry?.cost_usd ?? null,
    estCostText: plan === undefined ? null : unitCostEstimate(record.plan, plan),
    needs: [...(plan?.depends_on ?? [])],
    neededBy: record.plan.units
      .filter((candidate) => candidate.depends_on.includes(unit))
      .map((candidate) => candidate.id),
    layerState: layer?.state ?? null,
    base: layer?.base ?? null,
    pr: layer?.pr ?? entry?.pr ?? null,
    canMerge: layer !== undefined && canMerge(layer) && !merged.has(unit),
    owes: owedText(
      layer?.owed ?? null,
      record.settings.round_limit,
      judgeHasIt(record, layer?.wait ?? null),
    ),
    wait: selectWait(record, layer?.wait ?? entry?.wait ?? null, now),
    mergeFirst,
    forge: layer === undefined ? null : selectForgeFacts(layer),
    merge: layer === undefined ? null : selectMergeOffer(layer, now, merged, forgeOrigin),
  };
}

// ── Rounds ──

export interface UnitRound {
  round: number;
  // The result of the round in words, or null when no event names one.
  result: string | null;
  // True for the last round of a unit that is `started`: the round it is in
  // now. A unit with any other status is in no round.
  current: boolean;
}

// The result that an event about the unit gives the round it falls in, or
// null for an event that ends no step of a round.
function resultOf(event: DeliveryV3Event): string | null {
  switch (event.kind) {
    case "agent.returned":
      return `agent ${event.data.state}`;
    case "layer.state":
      return event.data.layer.checks === "passed" || event.data.layer.checks === "failed"
        ? `checks ${event.data.layer.checks}`
        : null;
    case "gate.status":
      return event.data.status === "passed" || event.data.status === "failed"
        ? `gate ${event.data.status}`
        : null;
    case "trunk.merged":
      return "merged";
    default:
      return null;
  }
}

/**
 * Whether an event is about the unit: its subject is the unit, or its data
 * names the unit (`unit`, or the `unit` of the layer of a layer.state). A
 * directive names its units in a list, and an empty list means each unit. Only
 * the list of a directive counts: the one of a `cap.reached` names the units
 * that hold an open pull request. The timeline route uses this rule too
 * (server/services/delivery-v3/event-log.ts).
 */
export function isAboutUnit(event: DeliveryV3Event, unit: string): boolean {
  if (event.subject === unit) return true;
  if (event.kind === "directive.added") {
    return event.data.units.length === 0 || event.data.units.includes(unit);
  }
  const data = event.data as { unit?: unknown; layer?: { unit?: unknown } };
  return data.unit === unit || data.layer?.unit === unit;
}

// The round that an event moves the unit to, or null.
function roundOf(event: DeliveryV3Event): number | null {
  if (event.kind === "owed.changed" && event.data.owed !== null && event.data.owed.round > 0) {
    return event.data.owed.round;
  }
  if (event.kind === "unit.status" && event.data.rounds > 0) return event.data.rounds;
  return null;
}

/**
 * Each round of the unit with its result. The count is the larger of the
 * record's `rounds` and the highest round an event names. A round takes the
 * result of the last event about the unit that ends a step of it: an agent
 * that returned, a result of the checks or of a gate, or the merge.
 */
export function selectUnitRounds(
  record: DeliveryV3Record,
  unit: string,
  events: readonly DeliveryV3Event[],
): UnitRound[] {
  const entry = record.units.find((candidate) => candidate.id === unit);
  const running = entry?.status === "started";
  const results = new Map<number, string>();
  let round = 0;
  let highest = entry?.rounds ?? 0;
  for (const event of events) {
    if (!isAboutUnit(event, unit)) continue;
    const moved = roundOf(event);
    if (moved !== null) {
      round = moved;
      highest = Math.max(highest, moved);
    }
    const result = resultOf(event);
    if (result !== null && round > 0) results.set(round, result);
  }
  return Array.from({ length: highest }, (_, index) => ({
    round: index + 1,
    result: results.get(index + 1) ?? null,
    current: running && index + 1 === highest,
  }));
}

// ── Timeline ──

function sentence(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The short word of the row of an event: what the event is about, such as
 * `start`, `checks` or `decision`. The name of the event in the contract
 * (`agent.started`) stays the `data-kind` and the hint of the row.
 */
export function eventLabel(event: DeliveryV3Event): string {
  switch (event.kind) {
    case "agent.started":
      return "start";
    case "agent.returned":
      return "session";
    case "layer.state":
      return event.data.layer.checks === "passed" || event.data.layer.checks === "failed"
        ? "checks"
        : "layer";
    case "owed.changed":
      return "owes";
    case "trunk.merged":
      return "merge";
    case "directive.added":
      return "steer";
    case "thread.reply":
      return "talk";
    default:
      return keyText(event.kind.split(".")[0] ?? event.kind);
  }
}

/** One event of the timeline as a sentence. */
export function eventText(event: DeliveryV3Event, roundLimit: number): string {
  switch (event.kind) {
    case "unit.status":
      return `Unit ${event.data.status}, attempt ${event.data.attempt}`;
    case "layer.state":
      return `Layer ${event.data.layer.state} in ${event.data.stack}, checks ${event.data.layer.checks}`;
    case "owed.changed":
      // The event does not say who has the decision: the operator, or the judge.
      if (event.data.owed?.kind === "decide") return "Owes decide";
      return sentence(owedText(event.data.owed, roundLimit) ?? "owes nothing");
    case "gate.status":
      return `Gate ${event.data.status}: ${event.data.passed} passed, ${event.data.failed} failed`;
    case "stack.dry_run":
      return `Dry run of the stack: ${event.data.result}`;
    case "stack.moved":
      return `Moved to ${event.data.head}`;
    case "trunk.merged":
      return `Merged into the trunk of ${event.data.repo}`;
    case "decision.raised":
      return `Raised a decision: ${event.data.question}`;
    case "decision.resolved":
      return `Decision ${event.data.status}${event.data.answer === null ? "" : `: ${event.data.answer}`}`;
    case "directive.added":
      return event.data.withdrawn_at === null
        ? `Directive: ${event.data.text}`
        : `Directive withdrawn: ${event.data.text}`;
    case "agent.started":
      return event.data.role === null ? "An agent started" : `The ${event.data.role} started`;
    case "agent.returned":
      return `The ${event.data.role ?? "agent"} ${event.data.state}`;
    case "thread.reply":
      return event.data.text;
    case "drift.added":
      return `Drift: ${event.data.summary}`;
    case "fault":
      return `Fault: ${event.data.reason}`;
    default:
      return sentence(keyText(event.kind.replaceAll(".", " ")));
  }
}
