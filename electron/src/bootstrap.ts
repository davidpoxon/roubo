import type { ServerHandle } from "../../server/dist/index.js";
import type * as runner from "../../server/dist/state-runner.js";

export type ServerHandleLike = Pick<ServerHandle, "port" | "shutdown">;

/** The part of `shared/state-runner.ts` that the start of the app uses, from the built server. */
export type StateRunner = Pick<typeof runner, "openState" | "markGoodStart">;

/** That file, also with what the updater and the quit use. */
export type StateModule = StateRunner &
  Pick<typeof runner, "HEAD_FORMAT" | "returnStatement" | "runDowns">;

/**
 * Load the runner of the state steps, which is a file of its own beside the server. Null in
 * a development run: its server runs alone, and opens a state folder of its own.
 */
export async function loadStateRunner(deps: {
  env: NodeJS.ProcessEnv;
  importRunner: () => Promise<StateModule>;
}): Promise<StateModule | null> {
  return deps.env.ROUBO_DEV === "1" ? null : deps.importRunner();
}

export interface BootstrapDeps {
  env: NodeJS.ProcessEnv;
  importServer: () => Promise<{
    startServer: (opts: { port: number }) => Promise<ServerHandleLike>;
    installAppLogging: () => void;
  }>;
}

export interface BootstrapResult {
  url: string;
  serverHandle: ServerHandleLike | null;
}

export async function resolveBootstrap(deps: BootstrapDeps): Promise<BootstrapResult> {
  if (deps.env.ROUBO_DEV === "1") {
    return { url: "http://localhost:3334", serverHandle: null };
  }

  deps.env.ROUBO_PRODUCTION = "1";
  const { startServer, installAppLogging } = await deps.importServer();
  // Installed as soon as the server module has loaded and before startServer
  // can throw, so a startServer failure (StartGate logs "the server did not
  // start") lands in the log file too: installAppLogging patches the global
  // console object, so the later console.error call of StartGate is teed
  // automatically. A failure to import the server module itself happens before
  // this line and is not logged to the file (AP-NFR-003-adjacent, TODO: cite
  // tracking issue once filed).
  installAppLogging();
  const handle = await startServer({ port: 0 });
  return { url: `http://127.0.0.1:${handle.port}`, serverHandle: handle };
}
