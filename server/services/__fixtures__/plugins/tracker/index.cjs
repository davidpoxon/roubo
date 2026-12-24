"use strict";

// An integration plugin over the issues of one file, `tracker.json` in its own
// folder: `server/test/live-tracker.ts` writes the issues there, and reads back
// what the server asked for.
const fs = require("node:fs");
const path = require("node:path");
const rpc = require("vscode-jsonrpc/node");

const FILE = path.join(path.dirname(require.main.filename), "tracker.json");

function find(state, externalId) {
  const issue = state.issues.find((candidate) => candidate.externalId === externalId);
  if (!issue) throw new Error(`No issue ${externalId}`);
  return issue;
}

const METHODS = {
  getIssue: (state, { externalId }) => find(state, externalId),
  getComments: (state, { externalId }) => state.comments[externalId] ?? [],
  applyTransition(state, { externalId, transition }) {
    const issue = find(state, externalId);
    if (!issue.allowedTransitions.includes(transition)) {
      throw new Error(`${externalId} has no transition ${transition}`);
    }
    const close = transition === "close";
    issue.currentState = close ? "closed" : "open";
    issue.allowedTransitions = [close ? "reopen" : "close"];
    return issue;
  },
  createIssue(state, { repoFullName, title, body }) {
    const number = state.issues.length + 500;
    const externalId = `${repoFullName}#${number}`;
    const url = `https://github.com/${repoFullName}/issues/${number}`;
    state.issues.push({
      ...state.template,
      externalId,
      externalUrl: url,
      title,
      body: body ?? null,
    });
    return { ref: externalId, url };
  },
  addBlockedBy(state, { blockedRef, blockerRef }) {
    find(state, blockedRef).blockedBy.push(blockerRef);
    find(state, blockerRef).blocks.push(blockedRef);
    return null;
  },
};

const connection = rpc.createMessageConnection(
  new rpc.StreamMessageReader(process.stdin),
  new rpc.StreamMessageWriter(process.stdout),
);
for (const [method, answer] of Object.entries(METHODS)) {
  connection.onRequest(method, (params) => {
    const state = JSON.parse(fs.readFileSync(FILE, "utf8"));
    state.calls.push({ method, params });
    try {
      if (state.refusals[method]) throw new Error(state.refusals[method]);
      return answer(state, params);
    } finally {
      fs.writeFileSync(FILE, JSON.stringify(state));
    }
  });
}
connection.listen();
