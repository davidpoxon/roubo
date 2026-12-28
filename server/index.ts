import express from "express";
import cors from "cors";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import type * as http from "node:http";

import { WebSocketServer } from "ws";
import { installAppLogging } from "./services/app-log.js";
import { loadEnvFile, importLoginShellEnv } from "./services/env.js";
import { describeSpawnHelperProblem } from "./services/pty-preflight.js";
import { checkForUpdate } from "./services/version-check.js";
import { warmAgentVersion } from "./services/agent-version-probe.js";
import { isAgentNotAvailable, listAgents, resolveAgent } from "./services/agent-plugin-registry.js";
import * as projectRegistry from "./services/project-registry.js";
import { initializeIntegrationMigrations } from "./services/integration-migrations.js";
import * as benchManager from "./services/bench-manager.js";
import { registerSpecbenchVariantHost } from "./lib/specbench-variant-host.js";
import { registerSpecbenchTestbenchAdapter } from "./lib/specbench-testbench-adapter.js";
import { isAlertExternalId } from "./services/alert-external-id.js";
import * as processManager from "./services/process-manager.js";
import * as terminalService from "./services/terminal.js";
import { releaseDeliveryControlWaiters } from "./services/delivery-control-outbox.js";
import {
  isLiveV3DeliveryHost,
  stopDeliveryRecordWatch,
} from "./services/delivery-v3/record-service.js";
import { resumeGateSittingWatches } from "./services/gate-pin.js";
import projectsRouter from "./routes/projects.js";
import benchesRouter from "./routes/benches.js";
import containersRouter from "./routes/containers.js";
import filesystemRouter from "./routes/filesystem.js";
import terminalRouter from "./routes/terminal.js";
import testbenchRouter, {
  TESTBENCH_CASE_STATUS_PATH,
  testbenchCaseStatusBodyParser,
} from "./routes/testbench.js";
import gatesRouter from "./routes/gates.js";
import deliveryRouter from "./routes/delivery.js";
import deliveryV3Router from "./routes/delivery-v3.js";
import deliveryV3DigestRouter from "./routes/delivery-v3-digest.js";
import deliveryV3AgentParamsRouter from "./routes/delivery-v3-agent-params.js";
import deliveryV3ControlsRouter from "./routes/delivery-v3-controls.js";
import deliveryV3PlanRouter from "./routes/delivery-v3-plan.js";
import deliveryV3LedgerRouter from "./routes/delivery-v3-ledger.js";
import deliveryImagesRouter from "./routes/delivery-images.js";
import screenFixturesRouter from "./routes/screen-fixtures.js";
import { registerScreenFixturesAtStart } from "./services/delivery-v3/screen-fixtures.js";
import specbenchSpecsRouter from "./routes/specbench-specs.js";
import issuesRouter from "./routes/issues.js";
import settingsRouter from "./routes/settings.js";
import migrationRouter from "./routes/migration.js";
import systemRouter from "./routes/system.js";
import jigsRouter from "./routes/jigs.js";
import appJigsRouter from "./routes/app-jigs.js";
import permissionsRouter from "./routes/permissions.js";
import projectSettingsRouter from "./routes/project-settings.js";
import benchesSettingsRouter from "./routes/benches-settings.js";
import pluginsGithubOauthRouter from "./routes/plugins-github-oauth.js";
import hooksRouter from "./routes/hooks.js";
import deliveryHooksRouter, { deliveryEventBodyParser } from "./routes/delivery-hooks.js";
import notificationsRouter from "./routes/notifications.js";
import integrationRouter from "./routes/integration.js";
import pluginsRouter from "./routes/plugins.js";
import agentsRouter from "./routes/agents.js";
import projectAgentsRouter from "./routes/project-agents.js";
import marketplaceRouter from "./routes/marketplace.js";
import testRouter from "./routes/test.js";
import * as jigManager from "./services/jig-manager.js";
import * as pluginManager from "./services/plugin-manager.js";
import * as pluginDirWatch from "./services/plugin-dir-watch.js";
import * as stateDirWatch from "./services/state-dir-watch.js";
import * as catalogClient from "./services/catalog-client.js";
import * as migrate from "./services/migrate.js";
import { getRouboDir } from "./services/state.js";
import { stateWipeContext, stateWipeRefusal } from "./lib/e2e-state-dir.js";
import { resolveClientDist } from "./clientDist.js";
import { DELIVERY_EVENT_HOOK_PATH } from "@roubo/shared/delivery-bench";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Re-exported so electron/src/bootstrap.ts can install logging as soon as it
// imports this module, before startServer runs, so a startServer failure is
// logged to the file too.
export { installAppLogging } from "./services/app-log.js";

export interface StartOptions {
  port?: number;
}

export interface ServerHandle {
  server: http.Server;
  port: number;
  shutdown: () => Promise<void>;
}

let envInitialized = false;
// Snapshot the externally-supplied ROUBO_PORT once, taken AFTER loadEnvFile()
// has had a chance to populate process.env from $ROUBO_DIR/.env, but BEFORE
// startServer ever publishes the bound port back into process.env. Without
// this snapshot, a second startServer() call with no options would re-use the
// previously-bound port instead of falling back to the default 3335.
let initialEnvPort: string | undefined;

export async function startServer(options: StartOptions = {}): Promise<ServerHandle> {
  if (!envInitialized) {
    // Idempotent, so calling it again from electron/src/bootstrap.ts right
    // after this module is imported (the CLI and dev-server entry points never
    // go through bootstrap.ts) is a no-op.
    installAppLogging();
    loadEnvFile();
    importLoginShellEnv();
    initialEnvPort = process.env.ROUBO_PORT;
    envInitialized = true;
    // A non-executable node-pty spawn-helper breaks every terminal, but stays
    // invisible until someone opens one (#1103). Say so at boot instead.
    const spawnHelperProblem = describeSpawnHelperProblem();
    if (spawnHelperProblem !== undefined) console.warn(spawnHelperProblem);
  }

  // Contradictory flags fail fast, before any state-touching work (issue #877).
  // ROUBO_E2E=1 means the test harness owns this process, but ROUBO_PRODUCTION
  // makes resolveRouboDir() point at the real ~/.roubo, which boot would then
  // mutate (migrate.run() writes state.json even on the no-op path). This
  // combination arises when the harness is launched from a bench terminal that
  // inherited the app's env; refusing here beats a half-working harness.
  // The e2e run of the packaged app is the exception (HR-TC-053): it names itself
  // with ROUBO_E2E_PACKAGED, and its ~/.roubo must be in a throwaway home.
  if (
    process.env.ROUBO_E2E === "1" &&
    process.env.ROUBO_PRODUCTION &&
    stateWipeRefusal(getRouboDir(), stateWipeContext()) !== null
  ) {
    throw new Error(
      "Refusing to start: ROUBO_E2E=1 and ROUBO_PRODUCTION are both set, so the e2e harness would run against the production ~/.roubo state. Unset ROUBO_PRODUCTION (bench terminals inherit it from the app; see issue #877).",
    );
  }

  const requestedPort = options.port ?? parseInt(initialEnvPort || "3335", 10);
  if (isNaN(requestedPort)) {
    throw new Error(`Invalid port: ${options.port ?? initialEnvPort}`);
  }

  const app = express();

  app.use(cors());
  // The delivery event route reads a batch of up to DELIVERY_EVENT_LOG_MAX
  // events, which is over the global limit, so it parses its own body first;
  // the global parser then skips the body it finds already read.
  app.use(DELIVERY_EVENT_HOOK_PATH, deliveryEventBodyParser);
  // The case status route can carry a mark's screenshot, over the global limit.
  app.use(TESTBENCH_CASE_STATUS_PATH, testbenchCaseStatusBodyParser);
  app.use(express.json({ limit: "210kb" }));

  // The screen fixtures come first: with ROUBO_E2E=1 they answer for the
  // bench `fixture` of the project `demo`, and pass each other request on.
  app.use("/api/projects", screenFixturesRouter);
  app.use("/api/projects", projectsRouter);
  app.use("/api/projects", benchesRouter);
  app.use("/api/projects", terminalRouter);
  app.use("/api/projects", testbenchRouter);
  app.use("/api/projects", gatesRouter);
  app.use("/api/projects", deliveryRouter);
  app.use("/api/projects", deliveryV3Router);
  app.use("/api/projects", deliveryV3DigestRouter);
  app.use("/api/projects", deliveryV3AgentParamsRouter);
  app.use("/api/projects", deliveryV3ControlsRouter);
  app.use("/api/projects", deliveryV3PlanRouter);
  app.use("/api/projects", deliveryV3LedgerRouter);
  app.use("/api/projects", deliveryImagesRouter);
  app.use("/api/projects", specbenchSpecsRouter);
  app.use("/api/projects", issuesRouter);
  app.use("/api/projects", jigsRouter);
  app.use("/api/projects", permissionsRouter);
  app.use("/api/projects", projectSettingsRouter);
  app.use("/api/projects", benchesSettingsRouter);
  app.use("/api/projects", integrationRouter);
  app.use("/api/projects", projectAgentsRouter);
  app.use("/api/plugins", pluginsRouter);
  app.use("/api/agents", agentsRouter);
  app.use("/api/marketplace", marketplaceRouter);
  app.use("/api/jigs", appJigsRouter);
  app.use("/api/containers", containersRouter);
  app.use("/api/filesystem/browse", filesystemRouter);
  app.use("/api/settings", settingsRouter);
  app.use("/api/system", systemRouter);
  app.use("/api/migration", migrationRouter);
  app.use("/api/plugins/github-com/oauth", pluginsGithubOauthRouter);
  app.use("/api/hooks", hooksRouter);
  app.use("/api/hooks", deliveryHooksRouter);
  app.use("/api/notifications", notificationsRouter);
  // WU-061 / FR-079: env-gated e2e reset route. The handler returns 404 when
  // ROUBO_E2E !== "1", so this mount is safe in production builds.
  app.use("/test", testRouter);

  app.get("/api/benches", (req, res) => {
    let benches = benchManager.getBenches();
    const issue = parseInt(req.query.issue as string, 10);
    if (!isNaN(issue)) {
      // The ?issue= filter targets GitHub issue numbers. Alert-backed benches reuse
      // assignedIssue.number for the alert number, so skip them to avoid colliding
      // with a real issue #N. See #297.
      benches = benches.filter(
        (b) => b.assignedIssue?.number === issue && !isAlertExternalId(b.assignedIssue?.externalId),
      );
    }
    res.json(benches);
  });

  const clientDist = resolveClientDist(__dirname);
  app.use(express.static(clientDist));
  app.get("/{*path}", (_req, res, next) => {
    if (_req.path.startsWith("/api")) return next();
    // `dotfiles: "allow"` is required because the absolute server path may
    // contain components that start with a dot (e.g. a workspace under
    // `~/.roubo/...`). The `send` library defaults to `ignore`, which makes
    // it 404 any sendFile whose path passes through a dot-prefixed segment,
    // breaking the SPA fallback for every non-root URL.
    res.sendFile(path.join(clientDist, "index.html"), { dotfiles: "allow" }, (err) => {
      if (err) next();
    });
  });

  const wss = new WebSocketServer({ noServer: true });

  // Initialize the project registry, run pending migrations, and bring up the
  // plugin manager BEFORE we bind the HTTP listener. This avoids a startup
  // race where the client could fetch /api/projects/:id/integration during
  // the window between `app.listen()` and `pluginManager.initialize()`
  // resolving, which returned `installed: false` for an installed plugin like
  // github-com and surfaced the WU-015 missing-plugin dialog spuriously.
  // First record what the state files hold, so a hand edit saved after this launch
  // read them and before their watch arms is applied when it arms (#2143).
  stateDirWatch.noteStateFilesAtLaunch();
  console.log("Initializing project registry...");
  projectRegistry.initialize();

  // With ROUBO_E2E=1, the project `demo` with the bench `fixture`, whose
  // Delivery tab opens the fixture of each prototype screen (DCB-WU-028). It
  // is held in memory, apart from the project registry.
  const screenFixtures = registerScreenFixturesAtStart();
  if (screenFixtures !== undefined) {
    console.log(`Registered the screen fixtures of ${screenFixtures.dir}`);
  }

  // Wire the registry's unregister guard to the in-memory bench map (#1204).
  // `bench-manager` imports `project-registry`, so the registry cannot import it
  // back; the composition root injects the accessor instead. This must land before
  // `app.listen()` so no DELETE /projects/:id can arrive with the seam unwired.
  projectRegistry.registerLiveBenchSource({
    listBenchIds: benchManager.getLiveBenchIds,
    dropBenches: benchManager.dropProjectBenches,
    removeWorkspaces: benchManager.removeProjectBenchWorkspaces,
    listStaleBenchIds: benchManager.getStaleBenchIds,
    loadMissingComponents: benchManager.loadMissingComponents,
  });

  console.log("Running migration check...");
  try {
    const outcome = await migrate.run();
    if (outcome.status === "success") {
      console.log(
        `Migration: bumped schemaVersion (${outcome.migratedProjectIds.length} projects)`,
      );
    } else if (outcome.status === "rolled-back") {
      console.warn(`Migration rolled back: ${outcome.reason ?? "unknown error"}`);
    }
  } catch (err) {
    console.error("Migration check failed:", (err as Error).message);
  }

  console.log("Initializing plugin manager...");
  try {
    // A component or agent plugin in the user plugins root with no consent
    // is held, not started, until it is consented (HR-FR-008). The e2e
    // harness serves its fixture plugins from the user plugins root with no
    // ConsentRecord and consents them per spec, so it launches without the
    // hold, as its reset re-initializes without it. The app of a user never
    // sets ROUBO_E2E.
    await pluginManager.initialize({ holdUnconsented: process.env.ROUBO_E2E !== "1" });
  } catch (err) {
    console.error("Plugin manager initialization failed:", (err as Error).message);
  }

  // The project registry initialized (above) before the plugin manager, so a
  // project's component bindings could not be validated against their bound
  // plugin's configSchema at registry-init time. Re-run that second pass now
  // that the component manifests are available, still before the HTTP listener
  // binds, so any invalid component config surfaces at config-load (#884,
  // CP-TC-005).
  projectRegistry.revalidateComponentBindings();

  // Wire the component-plugin crash-cleanup / auto-recovery hooks (#657).
  // The supervisor fires these when a `component` plugin crashes: pre-restart
  // reaps the resources the plugin owned (no orphans, no duplicate containers on
  // restart), and restarted re-provisions its components (auto-recovery). They
  // are injected (not imported) to avoid a plugin-manager → bench-manager cycle.
  // The swap hooks (HR-FR-009) ride the same seam: a swap asks bench-manager
  // which bindings a new manifest breaks and which benches, by project, hold
  // its resources, then re-binds the ledger to the new process without
  // stopping any resource.
  pluginManager.registerComponentPluginHooks({
    onComponentPluginPreRestart: benchManager.handleComponentPluginPreRestart,
    onComponentPluginRestarted: benchManager.handleComponentPluginRestarted,
    onComponentPluginBudgetExhausted: benchManager.handleComponentPluginBudgetExhausted,
    onComponentPluginSwapped: benchManager.handleComponentPluginSwapped,
    findBindingsBrokenBySwap: benchManager.findBindingsBrokenBySwap,
    findBenchesUsingPlugin: benchManager.findBenchesUsingPlugin,
    findBenchesRunningImperativePlugin: benchManager.findBenchesRunningImperativePlugin,
  });

  // Run integration backfills after the plugin runtime is up: the github-com
  // sources derivation issues a `listSourceCandidates` RPC, which needs a
  // ready plugin manager. Subscribes for later registerProject/reloadConfig
  // calls too.
  initializeIntegrationMigrations();

  let server: http.Server;
  try {
    server = await new Promise<http.Server>((resolve, reject) => {
      // Express also calls this when the server cannot listen, with the error.
      const s = app.listen(requestedPort, "127.0.0.1", (err) => (err ? reject(err) : resolve(s)));
    });
  } catch (err) {
    wss.close();
    await pluginManager.shutdown().catch(() => undefined);
    if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") {
      throw new Error(
        `Port ${requestedPort} is already in use. ` +
          "Stop the program that uses it, or set ROUBO_PORT to another port " +
          "(and DEV_API_PORT to the same one, for the dev client).",
        { cause: err },
      );
    }
    throw err;
  }

  const boundPort = (server.address() as AddressInfo).port;
  // Publish the actually-bound port so downstream code (e.g. the notification
  // hook URL an agent plugin's descriptor writes into its bench workspace)
  // resolves to a port that's actually listening, even when the server was
  // started with port: 0 (Electron production build).
  process.env.ROUBO_PORT = String(boundPort);
  console.log(`Roubo running on http://127.0.0.1:${boundPort}`);

  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "", `http://${request.headers.host}`);
    const match = url.pathname.match(/^\/ws\/terminal\/(.+)$/);

    if (match) {
      const sessionId = match[1];
      if (!terminalService.hasSession(sessionId)) {
        socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        terminalService.handleWebSocket(sessionId, ws);
      });
    } else {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
    }
  });

  // The delivery domain registers its Spec Bench host before the bench manager
  // hydrates and reconciles any Spec Bench (SB-FR-004).
  registerSpecbenchVariantHost();
  // And the Spec Bench's TestBench host, so a sitting's cases are marked on the
  // TestBench surfaces (SB-FR-026).
  registerSpecbenchTestbenchAdapter();

  console.log("Initializing bench manager...");
  benchManager.initialize();

  // Startup orphan sweep (#657): replay the ledger and stop any compose project
  // that ran on after the last quit or kill of Roubo (matching
  // `roubo-<projectId>-bench-<N>` only), before reconcile rebuilds the live bench view. Best-effort: a failure
  // here must not block boot.
  console.log("Sweeping orphaned compose projects...");
  await benchManager.sweepOrphanedComposeProjects().catch((err) => {
    console.error("Startup orphan sweep failed:", (err as Error).message);
  });

  console.log("Reconciling state with system...");
  await benchManager.reconcile();

  // A Spec Bench gate that waited for its build when the server stopped is
  // called once its build is up (SB-FR-023): its smoke check runs again.
  resumeGateSittingWatches(benchManager.getBenches());

  console.log("Loading persisted terminal sessions...");
  terminalService.loadPersistedSessions();
  // An idle host of a live v3 delivery raises no alert (DCB-FR-055): the
  // terminal service asks the record service which session is such a host.
  terminalService.setLiveDeliveryHostCheck(isLiveV3DeliveryHost);

  // Each project's jig watch follows the project: one is armed for each
  // project registered from now on, moved on a re-path and closed on an
  // unregister, in the app or by a hand edit of projects.json (HR-FR-014).
  console.log("Starting jig watchers...");
  jigManager.startAppJigsWatcher();
  const stopProjectJigWatches = jigManager.watchProjectJigs();

  // Watch each project's roubo.yaml, and each one registered from now on, so a
  // save applies with no relaunch (HR-FR-001).
  console.log("Starting roubo.yaml watchers...");
  projectRegistry.watchProjectConfigs();

  // Watch ~/.roubo/plugins, so a plugin installed, updated or removed there,
  // by the marketplace or by hand, takes effect with no relaunch (HR-FR-006,
  // HR-FR-007). Each change of the plugin set re-runs the component-binding
  // validation of every project.
  console.log("Starting plugin directory watcher...");
  const stopPluginSetListener = pluginDirWatch.onPluginSetChanged(() => {
    projectRegistry.revalidateComponentBindings();
  });
  try {
    await pluginDirWatch.startPluginDirWatch();
  } catch (err) {
    console.error("Plugin directory watcher failed to start:", (err as Error).message);
  }

  // Watch the state files in the Roubo state dir, so a hand edit of
  // projects.json, state.json, auth.json, plugins-consent.json,
  // plugins-state.json, settings.json or .env applies with no relaunch, while
  // the app's own writes of them are not applied again (HR-FR-011, HR-FR-012,
  // HR-FR-013). The boot-only keys of .env are the exception: a save that
  // changes one sends a notice that a relaunch is needed.
  console.log("Starting state file watcher...");
  try {
    await stateDirWatch.startStateDirWatch();
  } catch (err) {
    console.error("State file watcher failed to start:", (err as Error).message);
  }

  const statusInterval = setInterval(() => {
    benchManager.refreshComponentStatuses().catch(console.error);
  }, 5000);

  // One update check per launch. ROUBO_VERSION and ROUBO_QUIET are boot-only
  // .env keys, so a later edit of either gets the relaunch notice.
  if (!process.env.ROUBO_QUIET && process.env.ROUBO_VERSION) {
    void checkForUpdate(process.env.ROUBO_VERSION);
  }

  // Warm each agent plugin's declared version probe, fire-and-forget. By the
  // time the user opens the AI
  // Agents screen the detected CLI version is already cached, so the card renders
  // its compatibility verdict without a launch and without probing per request
  // (AP-TC-113, AP-TC-114).
  //
  // `listAgents` returns every installed agent whatever its status, so the warm is
  // gated on the same availability check a launch uses: a plugin the host refuses
  // to run must not have a manifest-declared command spawned on its behalf.
  for (const manifest of listAgents()) {
    if (!isAgentNotAvailable(resolveAgent(manifest.id))) {
      warmAgentVersion(manifest.id, manifest.agentCompatibility, manifest.agentInstallLocations);
    }
  }

  // Fetch + verify the hosted marketplace catalog on launch so the first
  // Plugins-view open serves a fresh, verified catalog and the on-disk cache is
  // warmed for offline degrade (CPHM-FR-001 / FR-009). Fire-and-forget: the
  // client degrades to its cache internally and never throws, so this must not
  // block or crash boot.
  void catalogClient.prefetch();

  let closed = false;
  const shutdown = async () => {
    if (closed) return;
    closed = true;
    clearInterval(statusInterval);
    // A held control read answers 200 with an empty list before its
    // connection closes (SB-FR-041).
    releaseDeliveryControlWaiters();
    stopDeliveryRecordWatch();
    stopProjectJigWatches();
    jigManager.stopAllWatchers();
    await projectRegistry.unwatchProjectConfigs();
    stopPluginSetListener();
    await pluginDirWatch.stopPluginDirWatch();
    await stateDirWatch.stopStateDirWatch();
    terminalService.destroyAllSessions();
    await new Promise<void>((r) => wss.close(() => r()));
    await pluginManager.shutdown();
    await processManager.stopAllProcesses();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  };

  return { server, port: boundPort, shutdown };
}

if (process.argv[1] && process.argv[1] === fileURLToPath(import.meta.url)) {
  const handle = await startServer();
  const onSignal = async () => {
    console.log("\nShutting down...");
    try {
      await handle.shutdown();
    } finally {
      process.exit(0);
    }
  };
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);
}
