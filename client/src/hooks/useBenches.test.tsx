import { describe, it, expect } from "vitest";
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, screen, waitFor } from "@testing-library/react";
import ToastProvider from "../components/ToastProvider";
import { makeQueryClient, renderHookWithProviders } from "../test/renderWithProviders";
import {
  useAllBenches,
  useProjectBenches,
  useBenchDetail,
  useCreateBench,
  useTeardownBench,
  useStartBench,
  useStopBench,
  useStartComponent,
  useStopComponent,
  useCleanupAndRetryBench,
  useRestartBenchWithConfig,
} from "./useBenches";
import { refusal, server } from "../test/fake-server";
import { makeBench } from "../test/projects";

const TEARDOWN_BENCH = "DELETE /projects/:projectId/benches/:benchId";

describe("useAllBenches", () => {
  it("calls fetchAllBenches and returns data", async () => {
    const benches = [makeBench({ id: 1, projectId: "p1", branch: "main" })];
    server.answer("GET /benches", benches);
    const { result } = renderHookWithProviders(() => useAllBenches());
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("GET /benches")).toHaveLength(1);
    expect(result.current.data).toEqual(benches);
  });
});

describe("useProjectBenches", () => {
  it("calls fetchBenches when projectId is provided", async () => {
    const benches = [makeBench({ id: 1, projectId: "p1", branch: "main" })];
    server.answer("GET /projects/:projectId/benches", benches);
    const { result } = renderHookWithProviders(() => useProjectBenches("p1"));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("GET /projects/:projectId/benches")).toEqual([
      { path: "/projects/p1/benches" },
    ]);
  });

  it("calls fetchAllBenches when projectId is undefined", async () => {
    const benches = [makeBench({ id: 1, projectId: "p1" })];
    server.answer("GET /benches", benches);
    const { result } = renderHookWithProviders(() => useProjectBenches(undefined));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("GET /benches")).toHaveLength(1);
    expect(server.requests("GET /projects/:projectId/benches")).toEqual([]);
  });
});

describe("useBenchDetail", () => {
  it("calls fetchBench with projectId and benchId", async () => {
    const bench = makeBench({ id: 2, projectId: "p1", branch: "dev" });
    server.answer("GET /projects/:projectId/benches/:benchId", bench);
    const { result } = renderHookWithProviders(() => useBenchDetail("p1", 2));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("GET /projects/:projectId/benches/:benchId")).toEqual([
      { path: "/projects/p1/benches/2" },
    ]);
    expect(result.current.data).toEqual(bench);
  });
});

describe("useCreateBench", () => {
  it("calls createBench with projectId and branch", async () => {
    const bench = makeBench({ id: 1, projectId: "p1", branch: "feat" });
    server.answer("POST /projects/:projectId/benches", bench);
    const { result } = renderHookWithProviders(() => useCreateBench());
    result.current.mutate({ projectId: "p1", branch: "feat" });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("POST /projects/:projectId/benches")).toEqual([
      { path: "/projects/p1/benches", body: { branch: "feat" } },
    ]);
  });

  it("calls createBench with externalId for the combined assign flow", async () => {
    const response = {
      status: "success" as const,
      bench: makeBench({ id: 1 }),
      terminalSessionId: "term-1",
    };
    server.answer("POST /projects/:projectId/benches", response);
    const { result } = renderHookWithProviders(() => useCreateBench());
    result.current.mutate({ projectId: "p1", externalId: "owner/repo#42" });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("POST /projects/:projectId/benches")).toEqual([
      { path: "/projects/p1/benches", body: { externalId: "owner/repo#42", appTheme: "light" } },
    ]);
  });

  it("calls createBench with externalId for the alert flow", async () => {
    const response = {
      status: "success" as const,
      bench: makeBench({ id: 1 }),
      terminalSessionId: "term-1",
    };
    server.answer("POST /projects/:projectId/benches", response);
    const { result } = renderHookWithProviders(() => useCreateBench());
    result.current.mutate({ projectId: "p1", externalId: "org/repo#code-scanning-117" });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("POST /projects/:projectId/benches")).toEqual([
      {
        path: "/projects/p1/benches",
        body: { externalId: "org/repo#code-scanning-117", appTheme: "light" },
      },
    ]);
  });

  it("calls createBench with branchConflictResolution", async () => {
    const response = {
      status: "success" as const,
      bench: makeBench({ id: 1 }),
      terminalSessionId: "term-1",
    };
    server.answer("POST /projects/:projectId/benches", response);
    const { result } = renderHookWithProviders(() => useCreateBench());
    result.current.mutate({
      projectId: "p1",
      externalId: "owner/repo#42",
      branchConflictResolution: "resume",
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("POST /projects/:projectId/benches")).toEqual([
      {
        path: "/projects/p1/benches",
        body: {
          externalId: "owner/repo#42",
          appTheme: "light",
          branchConflictResolution: "resume",
        },
      },
    ]);
  });

  it("handles branchConflict response from createBench", async () => {
    const conflictResponse = {
      status: "conflict" as const,
      branchConflict: {
        branchExists: true,
        worktreeExists: false,
        workspaceExists: false,
        branchName: "issue-42-fix",
      },
    };
    server.answer("POST /projects/:projectId/benches", conflictResponse);
    const { result } = renderHookWithProviders(() => useCreateBench());
    result.current.mutate({ projectId: "p1", externalId: "owner/repo#42" });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(conflictResponse);
  });
});

describe("useTeardownBench", () => {
  it("calls teardownBench with projectId, benchId, and removeWorkspace", async () => {
    const bench = makeBench({ id: 3, projectId: "p1", status: "clearing" });
    server.answer(TEARDOWN_BENCH, bench);
    const { result } = renderHookWithProviders(() => useTeardownBench());
    result.current.mutate({ projectId: "p1", benchId: 3, removeWorkspace: false });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(TEARDOWN_BENCH)).toEqual([
      { path: "/projects/p1/benches/3?removeWorkspace=false" },
    ]);
  });

  it("passes force=true through to teardownBench when specified", async () => {
    const bench = makeBench({ id: 3, projectId: "p1", status: "clearing" });
    server.answer(TEARDOWN_BENCH, bench);
    const { result } = renderHookWithProviders(() => useTeardownBench());
    result.current.mutate({ projectId: "p1", benchId: 3, removeWorkspace: true, force: true });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(TEARDOWN_BENCH)).toEqual([
      { path: "/projects/p1/benches/3?removeWorkspace=true&force=true" },
    ]);
  });
});

describe("useStartBench", () => {
  it("calls startBench with projectId and benchId", async () => {
    const bench = makeBench({ id: 1, projectId: "p1", status: "active" });
    server.answer("POST /projects/:projectId/benches/:benchId/start", bench);
    const { result } = renderHookWithProviders(() => useStartBench());
    result.current.mutate({ projectId: "p1", benchId: 1 });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("POST /projects/:projectId/benches/:benchId/start")).toEqual([
      { path: "/projects/p1/benches/1/start" },
    ]);
  });
});

describe("useCleanupAndRetryBench", () => {
  it("asks for the cleanup of the bench of the project", async () => {
    const route = "POST /projects/:projectId/benches/:benchId/cleanup-and-retry";
    server.answer(route, makeBench({ id: 2, projectId: "p1", status: "preparing" }));
    const { result } = renderHookWithProviders(() => useCleanupAndRetryBench());
    result.current.mutate({ projectId: "p1", benchId: 2 });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(route)).toEqual([{ path: "/projects/p1/benches/2/cleanup-and-retry" }]);
  });
});

describe("useRestartBenchWithConfig", () => {
  it("asks for the restart of the bench of the project", async () => {
    const route = "POST /projects/:projectId/benches/:benchId/restart-with-config";
    server.answer(route, makeBench({ id: 2, projectId: "p1", status: "active" }));
    const { result } = renderHookWithProviders(() => useRestartBenchWithConfig());
    result.current.mutate({ projectId: "p1", benchId: 2 });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(route)).toEqual([
      { path: "/projects/p1/benches/2/restart-with-config" },
    ]);
  });
});

const inApp = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={makeQueryClient()}>
    <ToastProvider>{children}</ToastProvider>
  </QueryClientProvider>
);

describe("useStopBench", () => {
  it("calls stopBench with projectId and benchId", async () => {
    const bench = makeBench({ id: 1, projectId: "p1", status: "idle" });
    server.answer("POST /projects/:projectId/benches/:benchId/stop", bench);
    const { result } = renderHook(() => useStopBench(), { wrapper: inApp });
    result.current.mutate({ projectId: "p1", benchId: 1 });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests("POST /projects/:projectId/benches/:benchId/stop")).toEqual([
      { path: "/projects/p1/benches/1/stop" },
    ]);
  });

  it("shows why the bench does not stop (#2052)", async () => {
    const stop = "POST /projects/:projectId/benches/:benchId/stop";
    server.answer(stop, refusal(500, { error: "no daemon" }));
    const { result } = renderHook(() => useStopBench(), { wrapper: inApp });
    result.current.mutate({ projectId: "p1", benchId: 1 });
    expect(await screen.findByRole("status")).toHaveTextContent("Stop failed: no daemon");
  });
});

describe("useStartComponent", () => {
  it("calls startComponent with projectId, benchId, and component", async () => {
    const bench = makeBench({ id: 1, projectId: "p1", status: "active" });
    server.answer("POST /projects/:projectId/benches/:benchId/components/:component/start", bench);
    const { result } = renderHookWithProviders(() => useStartComponent());
    result.current.mutate({ projectId: "p1", benchId: 1, component: "backend" });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(
      server.requests("POST /projects/:projectId/benches/:benchId/components/:component/start"),
    ).toEqual([{ path: "/projects/p1/benches/1/components/backend/start" }]);
  });
});

describe("useStopComponent", () => {
  it("calls stopComponent with projectId, benchId, and component", async () => {
    const bench = makeBench({ id: 1, projectId: "p1", status: "active" });
    server.answer("POST /projects/:projectId/benches/:benchId/components/:component/stop", bench);
    const { result } = renderHook(() => useStopComponent(), { wrapper: inApp });
    result.current.mutate({ projectId: "p1", benchId: 1, component: "backend" });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(
      server.requests("POST /projects/:projectId/benches/:benchId/components/:component/stop"),
    ).toEqual([{ path: "/projects/p1/benches/1/components/backend/stop" }]);
  });

  it("shows why the component does not stop (#2052)", async () => {
    const stop = "POST /projects/:projectId/benches/:benchId/components/:component/stop";
    server.answer(stop, refusal(500, { error: "no daemon" }));
    const { result } = renderHook(() => useStopComponent(), { wrapper: inApp });
    result.current.mutate({ projectId: "p1", benchId: 1, component: "db" });
    expect(await screen.findByRole("status")).toHaveTextContent("Stop failed: no daemon");
  });
});
