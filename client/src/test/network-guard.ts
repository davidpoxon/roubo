import { afterEach, expect } from "vitest";

// A client test must not reach the network (#1840). In jsdom a request to a
// server that does not run fails where the test does not see it. So a `fetch`
// that the fake server (`fake-server.ts`) does not answer and that no test
// replaced fails the test, and the failure names the call.
//
// A loopback URL is let through: a test that starts its own server on
// 127.0.0.1 means to call it. So is a `data:` URL, which reaches no network.
//
// This file is a setup file of each project, and two of the three also hold the
// tests of the server. So the guard is for a test file below `client/src`.
const testPath = expect.getState().testPath ?? "";
if (/[\\/]client[\\/]src[\\/]/.test(testPath)) {
  const realFetch = globalThis.fetch;
  const unmocked: string[] = [];
  const reachesNoNetwork = /^(data:|https?:\/\/(127\.0\.0\.1|localhost|\[::1\])[:/])/;

  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (reachesNoNetwork.test(url)) return realFetch(input, init);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    unmocked.push(`${method} ${url}`);
    return Promise.reject(new Error(`Unmocked fetch in a client test: ${method} ${url}`));
  }) as typeof fetch;

  afterEach(() => {
    const calls = [...new Set(unmocked.splice(0))];
    if (calls.length > 0) {
      throw new Error(
        `This test sent a request that has no answer. If the test means to send it, give the answer with server.answer() of client/src/test/fake-server.ts:\n  ${calls.join("\n  ")}`,
      );
    }
  });
}
