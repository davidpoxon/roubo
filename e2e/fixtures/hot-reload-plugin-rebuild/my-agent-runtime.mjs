// The runtime of the `my-agent` plugin that the HR-TC-013 journey rebuilds.
//
// Each build of its entry, dist/index.js, imports this file by its path in the
// repository and gives it the name of the build
// (e2e/hot-reload/plugin-rebuild-journey.spec.ts), because `vscode-jsonrpc` does
// not resolve from the plugins folder of an e2e server.

import { fileURLToPath } from "node:url";
import * as rpc from "vscode-jsonrpc/node";

const CLI = fileURLToPath(new URL("./my-agent-cli.mjs", import.meta.url));

/** Answer each launch with the agent CLI, which prints the build that launched it. */
export function startPlugin(build) {
  const connection = rpc.createMessageConnection(
    new rpc.StreamMessageReader(process.stdin),
    new rpc.StreamMessageWriter(process.stdout),
  );
  connection.onRequest("translateLaunch", () => ({
    schemaVersion: 1,
    kind: "agent-launch",
    command: process.execPath,
    args: [CLI, build],
  }));
  connection.listen();
}
