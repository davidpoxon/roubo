import "@testing-library/jest-dom/vitest";
import * as React from "react";
import { act } from "@testing-library/react";
import { notifyManager } from "@tanstack/react-query";
import { beforeEach, vi } from "vitest";
import { _resetBenchViewStateForTest } from "../hooks/useBenchViewState";

// The setup of the `dom` project (vitest.config.ts): each test file here runs
// in jsdom.

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// jsdom prints "Not implemented: HTMLCanvasElement's getContext()" on stderr
// whenever a component touches canvas. Stub it once globally so it's a no-op.
HTMLCanvasElement.prototype.getContext = vi.fn(
  () => null,
) as typeof HTMLCanvasElement.prototype.getContext;

if (!window.matchMedia) {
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
//
// An `await act(...)` gives its last updates to React in a later task. An act() between the
// two takes away the queue of updates, and React then warns of each update until that task,
// such as that of an age on the page (#2390). So a notification that comes while React has a
// queue adds to it. Only the internals of React say that it has one.
const { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: internals } =
  React as unknown as Record<string, { actQueue: unknown[] | null }>;
notifyManager.setNotifyFunction((notify) => {
  if (internals.actQueue === null) act(notify);
  else notify();
});

// Each test has a page of its own, which reads the stored view of a bench anew.
beforeEach(_resetBenchViewStateForTest);
