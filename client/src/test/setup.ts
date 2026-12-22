import "@testing-library/jest-dom/vitest";
import "./console-guard";
import { afterEach, expect, vi } from "vitest";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// jsdom prints "Not implemented: HTMLCanvasElement's getContext()" on stderr
// whenever a component touches canvas. Stub it once globally so it's a no-op.
if (typeof HTMLCanvasElement !== "undefined") {
  HTMLCanvasElement.prototype.getContext = vi.fn(
    () => null,
  ) as typeof HTMLCanvasElement.prototype.getContext;
}

if (typeof window !== "undefined" && !window.matchMedia) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

// A query that settles while a test waits on something else updates React
// state outside act(), and React then warns on the console (#1844). Each
// notification of a query is an update that the test expects, so it runs
// inside act(), as it does in the tests of TanStack Query itself.
if (typeof window !== "undefined") {
  const [{ act }, { notifyManager }] = await Promise.all([
    import("@testing-library/react"),
    import("@tanstack/react-query"),
  ]);
  notifyManager.setNotifyFunction((notify) => {
    act(notify);
  });
}

// A client test must not reach the network (#1840). A test that mocks
// `lib/api` in part keeps the real function of each endpoint that the mock does
// not list, and in jsdom that call fails where the test does not see it. So a
// `fetch` that no test replaced fails the test, and the failure names the call.
//
// A loopback URL is let through: a test that starts its own server on
// 127.0.0.1 means to call it. So is a `data:` URL, which reaches no network.
//
// This file is the setup of each test file of the repository, so the guard is
// for a test that has a `window`, and for a test file below `client/src` that
// asks for the node environment.
const testPath = expect.getState().testPath ?? "";
if (typeof window !== "undefined" || /[\\/]client[\\/]src[\\/]/.test(testPath)) {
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
