"use strict";

// A component plugin whose config is its provision descriptor, so a test says in
// `roubo.yaml` what the server must run for the component.
const rpc = require("vscode-jsonrpc/node");

const connection = rpc.createMessageConnection(
  new rpc.StreamMessageReader(process.stdin),
  new rpc.StreamMessageWriter(process.stdout),
);
connection.onRequest("translate", ({ config }) => ({ schemaVersion: 1, ...config }));
connection.listen();
