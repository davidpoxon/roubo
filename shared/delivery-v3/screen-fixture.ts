// The screen fixtures of the Delivery tab (DCB-WU-028): one file for each
// screen of the tab, under ./fixtures/screens/<screen>.json. With
// ROUBO_E2E=1 the server registers the project `demo` with the bench
// `fixture`, and the path /projects/demo/benches/fixture?delivery-state=<screen>
// opens the Delivery tab with the fixture of that screen, so a browser test or a
// developer opens a screen with no delivery behind it.
//
// A fixture file holds {record, controls, session, open}, and may hold
// `history`, `events`, `seen`, `cases`, `shown`, `spec` and `activity`:
//
//   record    the record file of the screen, or null for a bench with no
//             record. A record of contract 3 passes the record type (and the
//             copied record schema). A record of a major that Roubo does not
//             read stays as it is, so the `version` screen can name it
//   controls  the controls of the view, as GET .../delivery/view answers them
//   history   the history of the controls of the view (DCB-WU-012): the
//             controls that the bench wrote, handled or not. Without it, the
//             history is the `controls`
//   events    the events of the delivery that the fixture bench serves as the
//             timeline of a unit (DCB-WU-029). Without it, the fixture holds
//             no event
//   seen      the seq that the operator last viewed, for the digest that the
//             fixture bench serves from the `digest` file: the digest lists
//             the events of that file above this seq. Without it, or with
//             null, the bench has no prior view and the digest lists nothing
//   cases     the cases of the test plan that the fixture bench serves from
//             the `digest` file, each with its id, its title and its status.
//             Without it, the fixture bench has no test plan
//   shown     the plan that the bench showed before the plan of the record,
//             for the `plan-changed` screen: the plan confirmation marks what
//             the plan of the record changes against it. Without it, the
//             bench showed no other plan, and the screen marks nothing
//   spec      the one specification of the project `demo`, for the `setup`
//             screen: its slug and the counts of its cases, its units and
//             its gates. The Set up Spec Bench dialog of the fixture bench
//             lists it and opens on it. Without it, the project has no
//             specification
//   activity  what the agents of the record do right now, as GET
//             .../delivery/v3/activity answers it. Without it, the agents show
//             the facts of the record alone
//   session   the main delivery session of the view
//   open      the view or the dialog that the tab opens, or null. It names
//             one of SCREEN_FIXTURE_OPENS, the ones the tab can open.
//
// The view of a fixture is the view that GET .../delivery/view answers for
// that record file, with the time of the record as `now`, so an age on the
// screen does not change from one run to the next.

import { DEFAULT_FORGE_ORIGIN } from "../project-repo";
import { z } from "zod";
import { selectDeliveryReader } from "../delivery-bench";
import { CaseStatusSchema } from "../testbench-contracts";
import { DeliveryV3ActivitySchema, type DeliveryV3Activity } from "./activity";
import {
  DeliveryV3ControlSchema,
  DeliveryV3EventSchema,
  DeliveryV3PlanSchema,
  parseDeliveryV3Record,
  type DeliveryV3Control,
  type DeliveryV3Event,
  type DeliveryV3Plan,
  type DeliveryV3Record,
} from "./contract";
import { DELIVERY_READ_MAJORS, type DeliveryV3SessionView, type DeliveryView } from "./view";

/** The project and the bench of the screen fixtures. */
export const SCREEN_FIXTURE_PROJECT_ID = "demo";
export const SCREEN_FIXTURE_BENCH = "fixture";
/**
 * The number that the fixture bench has where a bench number is needed, such
 * as a query key. A real bench starts at 1, so 0 is never a real bench.
 */
export const SCREEN_FIXTURE_BENCH_ID = 0;

/** The query parameter that names the screen. */
export const DELIVERY_STATE_PARAM = "delivery-state";

/** The name of a screen: lowercase words joined by hyphens. */
export const SCREEN_NAME_RE = /^[a-z][a-z0-9-]*$/;

/** The text of the tab when no fixture file has the name of the screen. */
export function noFixtureText(screen: string): string {
  return `No fixture for ${screen}`;
}

const SessionSchema = z.object({
  id: z.string().min(1).nullable(),
  state: z.enum(["live", "ended", "none"]),
  attention: z
    .object({ kind: z.enum(["asks", "idle"]), since: z.iso.datetime({ offset: true }) })
    .nullable(),
});

/**
 * What the tab opens: a view or a dialog by its name, about one subject (a
 * unit, for the `unit` view, or a decision, for the `decisions` view and the
 * `images` dialog) or none.
 */
export const ScreenFixtureOpenSchema = z
  .object({
    kind: z.enum(["view", "dialog"]),
    name: z.string().regex(SCREEN_NAME_RE),
    subject: z.string().min(1).nullable(),
  })
  .strict();

export type ScreenFixtureOpen = z.infer<typeof ScreenFixtureOpenSchema>;

/**
 * The views and the dialogs that the tab can open from a fixture, and whether
 * each needs a subject (the `unit` view needs the unit it shows). A fixture
 * whose `open` names another, or gives no subject where one is needed, fails
 * its check, so a screen never shows without what it asks to open. A unit
 * that builds a view or a dialog adds it here.
 */
export const SCREEN_FIXTURE_OPENS: ReadonlyArray<
  Pick<ScreenFixtureOpen, "kind" | "name"> & { needsSubject: boolean }
> = [
  { kind: "view", name: "unit", needsSubject: true },
  // The `digest` screen: the cases, the time and the digest (DCB-WU-003).
  { kind: "view", name: "digest", needsSubject: false },
  // The `setup` screen: the Set up Spec Bench dialog of a bench with no
  // delivery, with the kernel, the model and the effort (DCB-WU-008).
  { kind: "dialog", name: "setup", needsSubject: false },
  // The `decisions` screen: the card of each decision
  // (DCB-WU-010). The subject is the decision it opens on, or null.
  { kind: "view", name: "decisions", needsSubject: false },
  // The `decision-image-open` screen: the two images of a visual case at full
  // size (DCP-WU-020). The subject is the decision.
  { kind: "dialog", name: "images", needsSubject: true },
  // The `relaunch` screen: the relaunch of a stopped host while the session of
  // the bench is live in Roubo, which offers its terminal (DCB-WU-011).
  { kind: "dialog", name: "relaunch", needsSubject: false },
  // The `relaunch-model` screen: the change of the model and the effort before
  // the host starts again (DCB-WU-011).
  { kind: "dialog", name: "relaunch-model", needsSubject: false },
  // The `ledger-changed` and `ledger-error` screens: the change view of the
  // changed ledger of the record, with or without its error (DCB-WU-030).
  { kind: "dialog", name: "ledger", needsSubject: false },
  // The `steer` screen: the steering notes of the operator and the directives
  // of the kernel (DCB-WU-012).
  { kind: "view", name: "steer", needsSubject: false },
  // The `merge-ready` and `merge-no-url` screens: the merge of one layer on
  // the forge (DCB-WU-029). The subject is the unit of the layer.
  { kind: "view", name: "merge", needsSubject: true },
  // The `map` screen: the dependency map (DCB-WU-020). The subject is the
  // unit that the map opens on, or null.
  { kind: "view", name: "map", needsSubject: false },
];

const ScreenFixtureCaseSchema = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1),
    status: CaseStatusSchema,
    // The steps of the case, each with what it expects. The card of a gate
    // case shows them.
    steps: z
      .array(
        z.object({ instruction: z.string().min(1), expected: z.array(z.string().min(1)) }).strict(),
      )
      .optional(),
  })
  .strict();

/** A case of the test plan of the fixture bench, with its status. */
export type ScreenFixtureCase = z.infer<typeof ScreenFixtureCaseSchema>;

const ScreenFixtureSpecSchema = z
  .object({
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
    cases: z.number().int().min(0),
    units: z.number().int().min(0),
    gates: z.number().int().min(0),
  })
  .strict();

/** The specification of the fixture project, with its counts. */
export type ScreenFixtureSpec = z.infer<typeof ScreenFixtureSpecSchema>;

/** A record of a major that Roubo does not read, as the fixture holds it. */
export type UnreadRecord = Record<string, unknown>;

export interface ScreenFixture {
  record: DeliveryV3Record | UnreadRecord | null;
  controls: DeliveryV3Control[];
  history: DeliveryV3Control[];
  events: DeliveryV3Event[];
  // The seq that the operator last viewed, or null with no prior view.
  seen: number | null;
  cases: ScreenFixtureCase[];
  // The plan that the bench showed before the plan of the record, or null.
  shown: DeliveryV3Plan | null;
  // The one specification of the fixture project, or null.
  spec: ScreenFixtureSpec | null;
  // What the agents do right now, or null.
  activity: DeliveryV3Activity | null;
  session: DeliveryV3SessionView;
  open: ScreenFixtureOpen | null;
}

const ScreenFixtureFileSchema = z
  .object({
    record: z.unknown(),
    controls: z.array(DeliveryV3ControlSchema),
    history: z.array(DeliveryV3ControlSchema).optional(),
    events: z.array(DeliveryV3EventSchema).optional(),
    seen: z.number().int().min(0).nullable().optional(),
    cases: z.array(ScreenFixtureCaseSchema).optional(),
    shown: DeliveryV3PlanSchema.optional(),
    spec: ScreenFixtureSpecSchema.optional(),
    activity: DeliveryV3ActivitySchema.optional(),
    session: SessionSchema,
    open: ScreenFixtureOpenSchema.nullable(),
  })
  .strict();

export type ScreenFixtureParse =
  { ok: true; fixture: ScreenFixture } | { ok: false; error: string };

/**
 * Checks the parsed text of a fixture file. The record is null, a record of
 * contract 3 that passes the record type, or a record of a major that Roubo
 * does not read. One with no readable version, or of the retired major, fails.
 */
export function parseScreenFixture(raw: unknown): ScreenFixtureParse {
  const file = ScreenFixtureFileSchema.safeParse(raw);
  if (!file.success) {
    const issue = file.error.issues[0];
    return {
      ok: false,
      error: `${issue?.path.join(".") || "(root)"}: ${issue?.message ?? "invalid"}`,
    };
  }
  const { record, controls, session, open } = file.data;
  const history = file.data.history ?? controls;
  const events = (file.data.events ?? []) as DeliveryV3Event[];
  const rest = {
    controls,
    history,
    events,
    seen: file.data.seen ?? null,
    cases: file.data.cases ?? [],
    shown: file.data.shown ?? null,
    spec: file.data.spec ?? null,
    activity: file.data.activity ?? null,
    session,
    open,
  };
  if (open !== null) {
    const target = SCREEN_FIXTURE_OPENS.find((o) => o.kind === open.kind && o.name === open.name);
    if (target === undefined) {
      return { ok: false, error: `open: the tab cannot open the ${open.kind} ${open.name}` };
    }
    if (target.needsSubject && open.subject === null) {
      return { ok: false, error: `open: the ${open.kind} ${open.name} needs a subject` };
    }
  }
  if (record === null || record === undefined) {
    if (record === undefined) return { ok: false, error: "record: the key is required" };
    return { ok: true, fixture: { record: null, ...rest } };
  }
  const reader = selectDeliveryReader(record);
  switch (reader.reader) {
    case "v3": {
      const parsed = parseDeliveryV3Record(record);
      if (!parsed.ok) return { ok: false, error: `record: ${parsed.errors[0] ?? "invalid"}` };
      // The fixture keeps the record as the file holds it: the parse drops
      // nothing from a record of 3.0.0.
      return { ok: true, fixture: { record: parsed.data, ...rest } };
    }
    case "unknown":
      return { ok: true, fixture: { record: record as UnreadRecord, ...rest } };
    case "none":
      return { ok: false, error: "record: a bench with no delivery has a null record" };
    case "invalid":
      return { ok: false, error: `record: ${reader.error}` };
  }
}

/** The view of the bench whose record file is the record of the fixture. */
export function screenFixtureView(fixture: ScreenFixture): DeliveryView {
  const { record } = fixture;
  if (record === null) return { contract: "none" };
  const reader = selectDeliveryReader(record);
  if (reader.reader === "v3") {
    const v3 = record as DeliveryV3Record;
    return {
      contract: "v3",
      now: v3.updated_at,
      record: v3,
      controls: fixture.controls,
      history: fixture.history,
      session: fixture.session,
      // The fixture project `demo` names its repo as owner/name.
      forgeOrigin: DEFAULT_FORGE_ORIGIN,
    };
  }
  if (reader.reader === "unknown") {
    return { contract: "unknown", found: reader.found, supported: [...DELIVERY_READ_MAJORS] };
  }
  if (reader.reader === "none") return { contract: "none" };
  return { contract: "invalid", error: { error: reader.error } };
}

/**
 * The answer of GET /api/projects/demo/benches/fixture/delivery/screens/:screen:
 * the fixture of the screen and its view, or `found: false` when no fixture
 * file has the name of the screen.
 */
export type ScreenFixtureResponse =
  | { screen: string; found: true; fixture: ScreenFixture; view: DeliveryView }
  | { screen: string; found: false };
