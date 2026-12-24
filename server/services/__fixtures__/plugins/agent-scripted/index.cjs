"use strict";

// An agent plugin that gives the launch descriptor of one file, `launch.json`
// in its own folder: `server/test/live-agents.ts` writes the descriptor there,
// and reads back what the server asked for.
const fs = require("node:fs");
const path = require("node:path");
const rpc = require("vscode-jsonrpc/node");

const FILE = path.join(path.dirname(require.main.filename), "launch.json");

const connection = rpc.createMessageConnection(
  new rpc.StreamMessageReader(process.stdin),
  new rpc.StreamMessageWriter(process.stdout),
);
connection.onRequest("translateLaunch", (params) => {
  const state = JSON.parse(fs.readFileSync(FILE, "utf8"));
  state.requests.push(params);
  fs.writeFileSync(FILE, JSON.stringify(state));
  if (state.refusal) throw new Error(state.refusal);
  return state.descriptor;
});
connection.listen();
