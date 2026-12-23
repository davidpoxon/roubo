import { afterEach, expect } from "vitest";

// A client test must not reach the network (#1840). A test that mocks
// `lib/api` in part keeps the real function of each endpoint that the mock does
// not list, and in jsdom that call fails where the test does not see it. So a
// `fetch` that no test replaced fails the test, and the failure names the call.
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
        `This test reached the real fetch. Mock the lib/api function of each call, or stub fetch in the test:\n  ${calls.join("\n  ")}`,
      );
    }
  });
}
