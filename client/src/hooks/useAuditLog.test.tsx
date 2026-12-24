import { describe, it, expect } from "vitest";
import { waitFor } from "@testing-library/react";
import type { AuditEntry } from "@roubo/shared";
import { renderHookWithProviders } from "../test/renderWithProviders";
import { useAuditLog } from "./useAuditLog";
import { server } from "../test/fake-server";

const FETCH_AUDIT_LOG = "GET /projects/:projectId/benches/:benchId/audit-log";

const entries: AuditEntry[] = [
  {
    ts: "2026-06-21T00:00:00.000Z",
    pluginId: "github-com",
    benchId: 1,
    method: "host.process.start",
    params: {},
    outcome: "allowed",
  },
];

describe("useAuditLog", () => {
  it("fetches the bench audit log", async () => {
    server.answer(FETCH_AUDIT_LOG, entries);
    const { result } = renderHookWithProviders(() => useAuditLog("p1", 1));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(FETCH_AUDIT_LOG)).toEqual([
      { path: "/projects/p1/benches/1/audit-log" },
    ]);
    expect(result.current.data).toEqual(entries);
  });

  it("passes the pluginId filter through", async () => {
    server.answer(FETCH_AUDIT_LOG, entries);
    const { result } = renderHookWithProviders(() => useAuditLog("p1", 1, "github-com"));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(server.requests(FETCH_AUDIT_LOG)).toEqual([
      { path: "/projects/p1/benches/1/audit-log?pluginId=github-com" },
    ]);
  });
});
