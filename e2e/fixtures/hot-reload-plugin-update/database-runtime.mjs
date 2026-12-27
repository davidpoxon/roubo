// The runtime of the `database` plugin that the HR-TC-012 journey installs and
// updates. The real plugin is in the roubo-plugins repository and builds against
// the published SDK, so the e2e suite cannot load it. As the real one does, this
// maps the config of a component to a `docker` ProvisionDescriptor
// (shared/provision-descriptor-schema.ts), and the host starts the container.
//
// The entry of each release imports this file by its path in the repository
// (e2e/hot-reload/plugin-update-source.ts), because `vscode-jsonrpc` does not
// resolve from the plugins folder of an e2e server.

import * as rpc from "vscode-jsonrpc/node";

const connection = rpc.createMessageConnection(
  new rpc.StreamMessageReader(process.stdin),
  new rpc.StreamMessageWriter(process.stdout),
);

connection.onRequest("translate", ({ config }) => ({
  schemaVersion: 1,
  kind: "docker",
  composeFile: config.composeFile,
  service: config.service,
}));

connection.listen();
