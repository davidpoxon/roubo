import { describe, it, expect } from "vitest";
import { waitFor } from "@testing-library/react";
import { renderHookWithProviders } from "../test/renderWithProviders";
import { useGlobalJigs, useJigs, useInjectJig } from "./useJigs";
import { server } from "../test/fake-server";
import type { JigMeta } from "@roubo/shared";

const INJECT_JIG = "POST /projects/:projectId/benches/:benchId/inject-jig";

function jig(over: Partial<JigMeta>): JigMeta {
  return { id: "jig", name: "Jig", description: "", icon: "hammer", source: "app", ...over };
}

describe("useGlobalJigs", () => {
  it("calls fetchGlobalJigs and returns data", async () => {
    const jigs = [jig({ id: "bp1", name: "Jig 1" })];
    server.answer("GET /jigs", jigs);
    const { result } = renderHookWithProviders(() => useGlobalJigs());
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("GET /jigs")).toHaveLength(1);
    expect(result.current.data).toEqual(jigs);
  });
});

describe("useJigs", () => {
  it("does not fetch when projectId is undefined", () => {
    const { result } = renderHookWithProviders(() => useJigs(undefined));
    expect(result.current.fetchStatus).toBe("idle");
    expect(server.requests("GET /projects/:projectId/jigs")).toEqual([]);
  });

  it("fetches when projectId is provided", async () => {
    const jigs = [jig({ id: "bp2", name: "Project Jig" })];
    server.answer("GET /projects/:projectId/jigs", jigs);
    const { result } = renderHookWithProviders(() => useJigs("proj-1"));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("GET /projects/:projectId/jigs")).toEqual([
      { path: "/projects/proj-1/jigs" },
    ]);
    expect(result.current.data).toEqual(jigs);
  });
});

describe("useInjectJig", () => {
  it("calls injectJig with required args", async () => {
    server.answer(INJECT_JIG, {
      success: true,
      resolvedLength: 120,
    });
    const { result } = renderHookWithProviders(() => useInjectJig());
    result.current.mutate({ projectId: "p1", benchId: 2, jigId: "bp1" });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(INJECT_JIG)).toEqual([
      { path: "/projects/p1/benches/2/inject-jig", body: { jigId: "bp1" } },
    ]);
  });

  it("calls injectJig with optional sessionId", async () => {
    server.answer(INJECT_JIG, {
      success: true,
      resolvedLength: 120,
    });
    const { result } = renderHookWithProviders(() => useInjectJig());
    result.current.mutate({
      projectId: "p1",
      benchId: 2,
      jigId: "bp1",
      sessionId: "sess-42",
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(INJECT_JIG)).toEqual([
      { path: "/projects/p1/benches/2/inject-jig", body: { jigId: "bp1", sessionId: "sess-42" } },
    ]);
  });
});
