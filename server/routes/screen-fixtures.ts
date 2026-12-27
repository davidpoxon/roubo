// The routes of the screen fixtures (DCB-WU-028), mounted under /api/projects
// before the routes of the projects and the benches. They answer only while
// the server has registered the project `demo` with the bench `fixture`, which
// it does at start with ROUBO_E2E=1 (see
// services/delivery-v3/screen-fixtures.ts). Without that registration each
// route passes the request on, so the routes of the projects answer it as
// for any project that is not registered.
//
//   GET /demo/benches/fixture
//     -> 200 {projectId, bench, benchId, screens}: the fixture bench and the
//            names of the screens that have a fixture file
//
//   GET /demo/benches/fixture/delivery/screens/:screen
//     -> 200 ScreenFixtureResponse (see @roubo/shared/delivery-v3/screen-fixture):
//            {screen, found: true, fixture, view}, or {screen, found: false}
//            when no fixture file has the name of the screen
//        500 INVALID_FIXTURE: the fixture file cannot be read as a fixture
//
//   GET /demo/benches/0/delivery
//     -> 200 DeliverySnapshot: the record that the `old-record` screen shows
//            (see screenFixtureSnapshot). With no such record the route passes
//            the request on.
//
//   GET /demo/benches/0/delivery/crosscheck
//   GET /demo/benches/0/delivery/digest
//   POST /demo/benches/0/delivery/digest/seen
//   GET /demo/benches/0/delivery/time
//     -> the reads that the views of the old record make beside its snapshot:
//            a time split with no time in it,
//            a cross-check that has not run, a digest with nothing new, and 204
//            and nothing kept
//
//   GET /demo/benches/0/delivery/v3/timeline?unit=
//     -> 200 {events}: the timeline that the unit view of the fixture bench
//            reads: the events about the unit in the `events` of the fixture
//            files (DCB-WU-029, see screenFixtureTimeline). With no unit, or
//            a unit that no event names, the list is empty.
//
//   GET /demo/benches/0/delivery/v3/digest
//     -> 200 V3Digest: the digest that the `digest` screen of the fixture
//            bench reads: the digest of the record of the `digest` file over
//            the events of that file, from its `seen` seq (see
//            screenFixtureDigest).
//
//   POST /demo/benches/0/delivery/v3/digest/seen
//     -> 204 and nothing kept: the fixture bench has no state to mark.
//
//   GET /demo/benches/0/delivery/v3/decisions/:decisionId/images/:side
//     -> 200 the image of a visual case in a fixture file (see
//            screenFixtureImage), or 404 when no file has it
//
//   GET /demo/benches/0/testbench/plan
//     -> 200 the test plan that the cases view of the fixture bench reads,
//            with its results: the `cases` of the `digest` file (see
//            screenFixturePlan). With no case in that file the route passes
//            the request on, and the bench has no test plan.
//
//   GET /demo/testbench/specs
//     -> 200 {specs, invalid: []}: the specs that the Set up Spec Bench
//            dialog of the `setup` screen lists. The project `demo` has no
//            checkout, so its one spec is the `spec` of the `setup` file (see
//            screenFixtureSpec), with no result and no lifecycle record. With
//            no `spec` in that file, the list is empty.
//
//   GET /demo/specbench/specs/:slug/summary
//     -> 200 {slug, units, gates}: the units and the gates of that spec, which
//            the dialog shows under it. For any other slug the route passes
//            the request on.
//
//   GET /demo/agents
//     -> 200 {agents: [], orphanedOverrides: []}: the project `demo` overrides
//            no agent setting, so the `setup` screen names the settings of
//            Roubo for the model and the effort.
import { Router } from "express";
import type {
  DeliveryCrossCheckResponse,
  DeliveryTimeResponse,
} from "@roubo/shared/delivery-bench";
import type { DeliveryDigest } from "@roubo/shared/delivery-digest";
import rateLimit from "express-rate-limit";
import { caseImageSideOf, sendDecisionImage } from "../lib/delivery-image.js";
import type { DiscoveredSpec } from "../lib/testbench-spec-discovery.js";
import {
  ScreenFixtureError,
  listScreenFixtures,
  readScreenFixture,
  screenFixtureDigest,
  screenFixtureImage,
  screenFixturePlan,
  screenFixtureSnapshot,
  screenFixtureSpec,
  screenFixtureTimeline,
  screenFixtureRegistration,
} from "../services/delivery-v3/screen-fixtures.js";

const router = Router();

// A read of a screen reads a file (CodeQL js/missing-rate-limiting). The
// client reads a screen once for each path it opens, so the limit is wide.
const screenFixtureRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 600,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

router.get("/demo/benches/fixture", screenFixtureRateLimiter, (_req, res, next) => {
  const registration = screenFixtureRegistration();
  if (registration === undefined) return next();
  res.json({
    projectId: registration.projectId,
    bench: registration.bench,
    benchId: registration.benchId,
    screens: listScreenFixtures(registration.dir),
  });
});

router.get(
  "/demo/benches/fixture/delivery/screens/:screen",
  screenFixtureRateLimiter,
  (req, res, next) => {
    const registration = screenFixtureRegistration();
    if (registration === undefined) return next();
    try {
      res.json(readScreenFixture(registration.dir, String(req.params.screen)));
    } catch (err) {
      if (!(err instanceof ScreenFixtureError)) throw err;
      res.status(500).json({ error: err.message, code: "INVALID_FIXTURE" });
    }
  },
);

router.get("/demo/benches/0/delivery", screenFixtureRateLimiter, (_req, res, next) => {
  const registration = screenFixtureRegistration();
  if (registration === undefined) return next();
  const snapshot = screenFixtureSnapshot(registration.dir);
  if (snapshot === null) return next();
  res.json(snapshot);
});

router.get("/demo/benches/0/delivery/crosscheck", screenFixtureRateLimiter, (_req, res, next) => {
  if (screenFixtureRegistration() === undefined) return next();
  const crossCheck: DeliveryCrossCheckResponse = {
    disagreements: [],
    refreshedAt: null,
    sourceError: null,
  };
  res.json(crossCheck);
});

router.get("/demo/benches/0/delivery/digest", screenFixtureRateLimiter, (_req, res, next) => {
  const registration = screenFixtureRegistration();
  if (registration === undefined) return next();
  const seq = screenFixtureSnapshot(registration.dir)?.seq ?? 0;
  const digest: DeliveryDigest = { lastViewedSeq: seq, seq, source: "events", entries: [] };
  res.json(digest);
});

router.post("/demo/benches/0/delivery/digest/seen", screenFixtureRateLimiter, (_req, res, next) => {
  if (screenFixtureRegistration() === undefined) return next();
  res.status(204).end();
});

router.get("/demo/benches/0/delivery/time", screenFixtureRateLimiter, (_req, res, next) => {
  const registration = screenFixtureRegistration();
  if (registration === undefined) return next();
  const at =
    screenFixtureSnapshot(registration.dir)?.staleness.updatedAt ?? new Date(0).toISOString();
  const time: DeliveryTimeResponse = {
    from: at,
    to: at,
    totalMs: 0,
    parts: { agent: 0, operator: 0, gate: 0, no_session: 0 },
    asOf: at,
    open: false,
    units: [],
    notes: { historyTruncated: false, reviewCloseInferred: false, sessionTimesUnknown: false },
  };
  res.json(time);
});

router.get("/demo/benches/0/delivery/v3/timeline", screenFixtureRateLimiter, (req, res, next) => {
  const registration = screenFixtureRegistration();
  if (registration === undefined) return next();
  const unit = typeof req.query.unit === "string" ? req.query.unit : "";
  res.json({ events: unit === "" ? [] : screenFixtureTimeline(registration.dir, unit) });
});

router.get("/demo/benches/0/delivery/v3/digest", screenFixtureRateLimiter, (_req, res, next) => {
  const registration = screenFixtureRegistration();
  if (registration === undefined) return next();
  res.json(screenFixtureDigest(registration.dir));
});

router.get(
  "/demo/benches/0/delivery/v3/decisions/:decisionId/images/:side",
  screenFixtureRateLimiter,
  (req, res, next) => {
    const registration = screenFixtureRegistration();
    if (registration === undefined) return next();
    const side = caseImageSideOf(req.params.side);
    sendDecisionImage(
      res,
      side && screenFixtureImage(registration.dir, String(req.params.decisionId), side),
    );
  },
);

router.get("/demo/benches/0/testbench/plan", screenFixtureRateLimiter, (_req, res, next) => {
  const registration = screenFixtureRegistration();
  if (registration === undefined) return next();
  const plan = screenFixturePlan(registration.dir);
  if (plan === null) return next();
  res.json(plan);
});

router.post(
  "/demo/benches/0/delivery/v3/digest/seen",
  screenFixtureRateLimiter,
  (_req, res, next) => {
    if (screenFixtureRegistration() === undefined) return next();
    res.status(204).end();
  },
);

router.get("/demo/testbench/specs", screenFixtureRateLimiter, (_req, res, next) => {
  const registration = screenFixtureRegistration();
  if (registration === undefined) return next();
  const spec = screenFixtureSpec(registration.dir);
  if (spec === null) {
    res.json({ specs: [], invalid: [] });
    return;
  }
  const discovered: DiscoveredSpec = {
    slug: spec.slug,
    path: `.specifications/${spec.slug}/test-cases.json`,
    caseCount: spec.cases,
    verification: {
      classification: "needs-attention",
      statusCounts: {
        not_started: spec.cases,
        in_progress: 0,
        passed: 0,
        failed: 0,
        blocked: 0,
      },
      resultsPresent: false,
      resultsValid: true,
      planHashMatch: true,
      recoveryReason: null,
      aggregationError: false,
    },
    lifecycle: { archived: false, reason: null, supersededBy: null, recordError: null },
  };
  res.json({ specs: [discovered], invalid: [] });
});

router.get("/demo/specbench/specs/:slug/summary", screenFixtureRateLimiter, (req, res, next) => {
  const registration = screenFixtureRegistration();
  if (registration === undefined) return next();
  const spec = screenFixtureSpec(registration.dir);
  if (spec === null || spec.slug !== req.params.slug) return next();
  res.json({ slug: spec.slug, units: spec.units, gates: spec.gates });
});

router.get("/demo/agents", screenFixtureRateLimiter, (_req, res, next) => {
  if (screenFixtureRegistration() === undefined) return next();
  res.json({ agents: [], orphanedOverrides: [] });
});

export default router;
