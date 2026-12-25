"use strict";

// An integration plugin over the issues of one file, `tracker.json` in its own
// folder: `server/test/live-tracker.ts` writes the issues there, with the
// answers and the refusals of a test, and reads back what the server asked for.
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
  // As the GitHub plugin does, an issue names only the open issues that block it.
  getIssue: (state, { externalId }) => {
    const issue = find(state, externalId);
    const isClosed = (id) =>
      state.issues.some((i) => i.externalId === id && i.currentState === "closed");
    return { ...issue, blockedBy: issue.blockedBy.filter((id) => !isClosed(id)) };
  },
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
// Ask the host for the token of the user, as a plugin does before its first
// request, and compare it with the one that the tracker accepts.
async function checkToken({ slot, token }) {
  const held = await connection.sendRequest("host.credentials.get", { slot });
  if (held === token) return { ok: true };
  return { ok: false, errors: [{ field: slot, message: "401 Unauthorized" }] };
}

connection.onRequest(async (method, params) => {
  const state = JSON.parse(fs.readFileSync(FILE, "utf8"));
  const checksToken = method === "validateConfig" && state.login !== null;
  const known =
    state.hangs.includes(method) ||
    [state.refusals, state.answers, METHODS].some((has) => Object.hasOwn(has, method));
  if (!known && !checksToken) {
    throw new rpc.ResponseError(rpc.ErrorCodes.MethodNotFound, `Unhandled method ${method}`);
  }
  state.calls.push({ method, params });
  try {
    if (state.hangs.includes(method)) return new Promise(() => {});
    if (state.refusals[method]) throw new Error(state.refusals[method]);
    if (Object.hasOwn(state.answers, method)) return state.answers[method];
    if (METHODS[method]) return METHODS[method](state, params);
  } finally {
    // A test can read the file at any time, so it is always a whole one.
    fs.writeFileSync(`${FILE}.new`, JSON.stringify(state));
    fs.renameSync(`${FILE}.new`, FILE);
  }
  return checkToken(state.login);
});
connection.listen();
