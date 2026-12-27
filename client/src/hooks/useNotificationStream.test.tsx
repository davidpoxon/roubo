import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { renderHookWithProviders, makeQueryClient } from "../test/renderWithProviders";
import { passTime, useFakeClock } from "../test/fake-clock";
import { SSE_RECONNECT_MS, useNotificationStream } from "./useNotificationStream";
import { deliveryQueryKey, useDelivery } from "./useDelivery";
import {
  INPUT_SURFACES,
  type Bench,
  type BenchNotification,
  type InputChangedEvent,
} from "@roubo/shared";
import {
  DELIVERY_CONTROL_SCHEMA_ID,
  DELIVERY_CONTROL_SCHEMA_VERSION,
  type DeliveryControl,
} from "@roubo/shared/delivery-control-contract";
import { subscribeInputChanged } from "../lib/input-changed";
import { deliverySnapshot } from "../test/delivery-fixtures";
import { server } from "../test/fake-server";
import { integrationWith } from "../test/integration";
import { useProjectIntegration } from "./useProjectIntegration";
import { expectConsole } from "../../../shared/test/console.js";

const FETCH_DELIVERY = "GET /projects/:projectId/benches/:benchId/delivery";

interface MockEventSource {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  onopen: ((event: Event) => void) | null;
  readyState: number;
  close: ReturnType<typeof vi.fn>;
  _fire: (data: unknown) => void;
  _fireError: (event?: Event) => void;
  _open: () => void;
}

function makeMockEventSource(): MockEventSource {
  const source: MockEventSource = {
    onmessage: null,
    onerror: null,
    onopen: null,
    readyState: 0,
    close: vi.fn(),
    _fire(data: unknown) {
      this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent);
    },
    _fireError(event: Event = new Event("error")) {
      this.onerror?.(event);
    },
    _open() {
      this.readyState = 1;
      this.onopen?.(new Event("open"));
    },
  };
  return source;
}

// Each construction opens a new mock connection; `mockSource` is the latest.
let mockSource: MockEventSource;
const MockEventSource = vi.fn(function MockEventSourceCtor() {
  mockSource = makeMockEventSource();
  return mockSource;
});

const showNotification = vi.fn();

function makeNotification(priority: "action-needed" | "info", id = "n1"): BenchNotification {
  return { id, type: "agent-waiting", priority, createdAt: "2024-01-01" };
}

function makeClientBench(overrides?: Partial<Bench>): Bench {
  return {
    id: 1,
    projectId: "p1",
    branch: "bench-1",
    workspacePath: "/ws/p1/bench-1",
    status: "preparing",
    ports: { backend: 5001 },
    components: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    provisioningSteps: [],
    teardownSteps: [],
    notifications: [],
    ...overrides,
  } as Bench;
}

beforeEach(() => {
  mockSource = makeMockEventSource();
  vi.stubGlobal("EventSource", MockEventSource);
  showNotification.mockClear();
  Object.defineProperty(window, "roubo", {
    configurable: true,
    value: { showNotification },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  Object.defineProperty(window, "roubo", {
    configurable: true,
    value: undefined,
  });
});

describe("useNotificationStream", () => {
  it("opens an EventSource connection on mount", () => {
    renderHookWithProviders(() => useNotificationStream());
    expect(MockEventSource).toHaveBeenCalledWith("/api/notifications/stream");
  });

  it("closes the EventSource on unmount", () => {
    const { unmount } = renderHookWithProviders(() => useNotificationStream());
    unmount();
    expect(mockSource.close).toHaveBeenCalled();
  });

  it("invalidates bench queries on notification event", () => {
    const queryClient = makeQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    renderHookWithProviders(() => useNotificationStream(), { queryClient });

    mockSource._fire({
      type: "notifications",
      projectId: "proj-1",
      benchId: 2,
      notifications: [],
    });

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["benches"] });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["bench", "proj-1", 2],
    });
  });

  it("invalidates queries with correct bench and project from event data", () => {
    const queryClient = makeQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    renderHookWithProviders(() => useNotificationStream(), { queryClient });

    mockSource._fire({
      type: "notifications",
      projectId: "my-project",
      benchId: 5,
      notifications: [],
    });

    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["bench", "my-project", 5],
    });
  });

  it("silently ignores malformed SSE messages", () => {
    const queryClient = makeQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    renderHookWithProviders(() => useNotificationStream(), { queryClient });

    expect(() => {
      mockSource.onmessage?.({ data: "not-json" } as MessageEvent);
    }).not.toThrow();
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it("logs SSE connection errors to console.error", () => {
    const lines = expectConsole("error", "[useNotificationStream] SSE error: Event");

    renderHookWithProviders(() => useNotificationStream());

    mockSource._fireError(new Event("error"));

    expect(lines).toHaveLength(1);
  });

  it("fires showNotification for new action-needed notification", () => {
    renderHookWithProviders(() => useNotificationStream());
    mockSource._fire({
      type: "notifications",
      projectId: "p1",
      benchId: 1,
      notifications: [makeNotification("action-needed", "n1")],
    });
    expect(showNotification).toHaveBeenCalledOnce();
    expect(showNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        routeTo: "roubo://project/p1/bench/1",
      }),
    );
  });

  it("does not fire showNotification for info notifications", () => {
    renderHookWithProviders(() => useNotificationStream());
    mockSource._fire({
      type: "notifications",
      projectId: "p1",
      benchId: 1,
      notifications: [makeNotification("info", "n1")],
    });
    expect(showNotification).not.toHaveBeenCalled();
  });

  it("does not re-fire showNotification for the same notification id", () => {
    renderHookWithProviders(() => useNotificationStream());
    const payload = {
      type: "notifications" as const,
      projectId: "p1",
      benchId: 1,
      notifications: [makeNotification("action-needed", "n1")],
    };
    mockSource._fire(payload);
    mockSource._fire(payload);
    expect(showNotification).toHaveBeenCalledOnce();
  });

  it("fires showNotification for different notification ids separately", () => {
    renderHookWithProviders(() => useNotificationStream());
    mockSource._fire({
      type: "notifications",
      projectId: "p1",
      benchId: 1,
      notifications: [makeNotification("action-needed", "n1")],
    });
    mockSource._fire({
      type: "notifications",
      projectId: "p1",
      benchId: 1,
      notifications: [makeNotification("action-needed", "n2")],
    });
    expect(showNotification).toHaveBeenCalledTimes(2);
  });

  it("does not fire showNotification when window.roubo is undefined", () => {
    Object.defineProperty(window, "roubo", {
      configurable: true,
      value: undefined,
    });
    renderHookWithProviders(() => useNotificationStream());
    expect(() => {
      mockSource._fire({
        type: "notifications",
        projectId: "p1",
        benchId: 1,
        notifications: [makeNotification("action-needed", "n1")],
      });
    }).not.toThrow();
    expect(showNotification).not.toHaveBeenCalled();
  });

  describe("bench-status events", () => {
    it("patches the bench detail cache to the new status without invalidating", () => {
      const queryClient = makeQueryClient();
      const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
      queryClient.setQueryData<Bench>(["bench", "p1", 1], makeClientBench({ status: "preparing" }));

      renderHookWithProviders(() => useNotificationStream(), { queryClient });

      mockSource._fire({
        type: "bench-status",
        projectId: "p1",
        benchId: 1,
        status: "idle",
      });

      const cached = queryClient.getQueryData<Bench>(["bench", "p1", 1]);
      expect(cached?.status).toBe("idle");
      expect(invalidateSpy).not.toHaveBeenCalled();
    });

    it("patches the bench in the all-benches list cache to the new status", () => {
      const queryClient = makeQueryClient();
      queryClient.setQueryData<Bench[]>(
        ["benches"],
        [
          makeClientBench({ id: 1, projectId: "p1", status: "preparing" }),
          makeClientBench({ id: 2, projectId: "p1", status: "active" }),
        ],
      );

      renderHookWithProviders(() => useNotificationStream(), { queryClient });

      mockSource._fire({
        type: "bench-status",
        projectId: "p1",
        benchId: 1,
        status: "idle",
      });

      const cached = queryClient.getQueryData<Bench[]>(["benches"]);
      expect(cached?.find((b) => b.id === 1)?.status).toBe("idle");
      expect(cached?.find((b) => b.id === 2)?.status).toBe("active");
    });

    it("patches the per-project benches list cache too", () => {
      const queryClient = makeQueryClient();
      queryClient.setQueryData<Bench[]>(
        ["benches", "p1"],
        [makeClientBench({ id: 1, projectId: "p1", status: "preparing" })],
      );

      renderHookWithProviders(() => useNotificationStream(), { queryClient });

      mockSource._fire({
        type: "bench-status",
        projectId: "p1",
        benchId: 1,
        status: "idle",
      });

      const cached = queryClient.getQueryData<Bench[]>(["benches", "p1"]);
      expect(cached?.[0].status).toBe("idle");
    });

    it("does not fire showNotification on bench-status events", () => {
      renderHookWithProviders(() => useNotificationStream());

      mockSource._fire({
        type: "bench-status",
        projectId: "p1",
        benchId: 1,
        status: "idle",
      });

      expect(showNotification).not.toHaveBeenCalled();
    });

    it("is a no-op when there is no cached bench detail to patch", () => {
      const queryClient = makeQueryClient();

      renderHookWithProviders(() => useNotificationStream(), { queryClient });

      expect(() => {
        mockSource._fire({
          type: "bench-status",
          projectId: "p1",
          benchId: 99,
          status: "idle",
        });
      }).not.toThrow();
    });
  });

  describe("delivery frames", () => {
    function frame(seq: number, change: "snapshot" | "controls" = "snapshot") {
      return { type: "delivery", projectId: "p1", benchId: 1, change, seq };
    }

    it("SB-TC-037 a held snapshot is read again after a decision answer at the same seq", async () => {
      const queryClient = makeQueryClient();
      server.answer(FETCH_DELIVERY, deliverySnapshot(7));
      const { result } = renderHookWithProviders(
        () => {
          useNotificationStream();
          return useDelivery("p1", 1);
        },
        { queryClient },
      );
      await waitFor(() => expect(result.current.data?.seq).toBe(7));
      const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

      // The answer adds no event, so the server's frame carries the seq the
      // client holds; a snapshot frame at that seq is skipped...
      act(() => mockSource._fire(frame(7)));
      expect(invalidateSpy).not.toHaveBeenCalled();

      // ...but the controls frame is not: the client reads the snapshot again
      // and shows the answer pending.
      const pending: DeliveryControl = {
        $schema: DELIVERY_CONTROL_SCHEMA_ID,
        schemaVersion: DELIVERY_CONTROL_SCHEMA_VERSION,
        delivery_id: "demo-delivery-1",
        control_seq: 1,
        kind: "decision-answer",
        target_id: "decision-1",
        body: { option: "yes" },
        status: "pending",
        durability: "durable",
        issued_at: "2026-10-16T10:00:00Z",
      };
      server.answer(FETCH_DELIVERY, deliverySnapshot(7, { controls: [pending] }));
      act(() => mockSource._fire(frame(7, "controls")));
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: deliveryQueryKey("p1", 1) });
      await waitFor(() => expect(result.current.data?.controls).toEqual([pending]));
    });

    it("refetches the delivery snapshot for a frame past the held seq, and skips one it holds", () => {
      const queryClient = makeQueryClient();
      queryClient.setQueryData(deliveryQueryKey("p1", 1), deliverySnapshot(9));
      const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
      renderHookWithProviders(() => useNotificationStream(), { queryClient });

      mockSource._fire(frame(9));
      expect(invalidateSpy).not.toHaveBeenCalled();

      mockSource._fire(frame(12));
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: deliveryQueryKey("p1", 1) });
      expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ["benches"] });
      expect(showNotification).not.toHaveBeenCalled();
    });

    it("DCB-TC-012 dcb_tc_012 reads the view again for a record frame at a seq it holds, with no event", () => {
      const queryClient = makeQueryClient();
      queryClient.setQueryData(deliveryQueryKey("p1", 1), deliverySnapshot(9));
      const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
      renderHookWithProviders(() => useNotificationStream(), { queryClient });

      // A beat of the host changes the record file and sends no event.
      mockSource._fire({ type: "delivery", projectId: "p1", benchId: 1, change: "record", seq: 9 });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: deliveryQueryKey("p1", 1) });
    });

    it("leaves the delivery queries alone on the first open", () => {
      const queryClient = makeQueryClient();
      const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
      renderHookWithProviders(() => useNotificationStream(), { queryClient });
      mockSource._open();
      expect(invalidateSpy).not.toHaveBeenCalled();
    });

    it("lets a dropped connection reconnect on its own, and opens no second stream", () => {
      expectConsole("error", "[useNotificationStream] SSE error");
      renderHookWithProviders(() => useNotificationStream());
      mockSource.readyState = 0;
      mockSource._fireError();
      expect(MockEventSource).toHaveBeenCalledTimes(1);
    });

    it("SB-TC-054: The event stream reconnects automatically after a disconnect", async () => {
      // The reconnect delay passes on a fake clock, so the test does not wait for it.
      useFakeClock();
      try {
        expectConsole("error", "[useNotificationStream] SSE error");
        const queryClient = makeQueryClient();
        server.answer(FETCH_DELIVERY, deliverySnapshot(7));
        const { result } = renderHookWithProviders(
          () => {
            useNotificationStream();
            return useDelivery("p1", 1);
          },
          { queryClient },
        );
        const first = mockSource;
        first._open();
        await waitFor(() => expect(result.current.data?.seq).toBe(7));

        // Step 1: the server kills the connection and the browser gives it up;
        // the client opens the stream again within 5 seconds.
        const killedAt = Date.now();
        act(() => {
          first.readyState = 2;
          first._fireError();
        });
        expect(first.close).toHaveBeenCalled();
        expect(MockEventSource).toHaveBeenCalledTimes(1);
        await passTime(SSE_RECONNECT_MS);
        expect(MockEventSource).toHaveBeenCalledTimes(2);
        expect(Date.now() - killedAt).toBeLessThan(5_000);
        const second = mockSource;
        expect(second).not.toBe(first);

        // Step 2: events were posted during the gap, so their frames never
        // arrived. On reconnect the client refetches the snapshot, which holds
        // every accepted event.
        server.answer(FETCH_DELIVERY, deliverySnapshot(10));
        act(() => second._open());
        await waitFor(() => expect(result.current.data?.seq).toBe(10));

        // A frame that jumps past the held seq is a gap: refetched as well.
        server.answer(FETCH_DELIVERY, deliverySnapshot(14));
        act(() => second._fire(frame(14)));
        await waitFor(() => expect(result.current.data?.seq).toBe(14));
      } finally {
        vi.useRealTimers();
      }
    });

    it("stops reconnecting once unmounted", async () => {
      vi.useFakeTimers();
      try {
        expectConsole("error", "[useNotificationStream] SSE error");
        const { unmount } = renderHookWithProviders(() => useNotificationStream());
        mockSource.readyState = 2;
        mockSource._fireError();
        unmount();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(MockEventSource).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("input-changed events", () => {
    const OTHER_METHODS = [
      "clear",
      "resetQueries",
      "removeQueries",
      "cancelQueries",
      "setQueryData",
      "setQueriesData",
    ] as const;

    function fireAndCollect(event: InputChangedEvent) {
      const queryClient = makeQueryClient();
      const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
      const refetchSpy = vi.spyOn(queryClient, "refetchQueries");
      const others = OTHER_METHODS.map((m) => vi.spyOn(queryClient, m));
      const seen: InputChangedEvent[] = [];
      const unsubscribe = subscribeInputChanged((e) => seen.push(e));
      renderHookWithProviders(() => useNotificationStream(), { queryClient });
      act(() => mockSource._fire(event));
      unsubscribe();
      // invalidateQueries refetches the active queries of its key itself.
      const refetches = refetchSpy.mock.calls.flatMap(([filters]) =>
        filters?.type === "active" ? [] : [filters],
      );
      return { invalidateSpy, refetches, others, seen };
    }

    it("HR-TC-035 invalidates only the projects, raw-config and benches keys of a project-config change and hands the event to the notices", () => {
      const event: InputChangedEvent = {
        type: "input-changed",
        surface: "project-config",
        outcome: "applied",
        projectId: "p1",
        benchIds: [1, 2],
        summary: "Project config applied",
      };
      const { invalidateSpy, others, seen } = fireAndCollect(event);

      expect(invalidateSpy.mock.calls.map(([arg]) => arg)).toEqual([
        { queryKey: ["projects"] },
        { queryKey: ["raw-config", "p1"] },
        { queryKey: ["benches"] },
      ]);
      for (const spy of others) expect(spy).not.toHaveBeenCalled();
      expect(showNotification).not.toHaveBeenCalled();
      expect(seen).toEqual([event]);
    });

    // The keys each input refreshes, written out literally rather than read
    // from the client's own map, so a change to the map fails this test. The
    // map holds the spec's keys plus the keys of the views that each input
    // also feeds. Each input is sent as the server sends it: its surface, and
    // for a state file the file's name as `input`.
    // What a project shows from its integration plugin: the integration of the
    // project, and the queries that the plugin answers (#1873).
    const ISSUE_SOURCE_KEYS = [
      ["project-integration"],
      ["issues"],
      ["filter-facets"],
      ["sort-fields"],
      ["facet-options"],
      ["issue-types"],
      ["integration-source-candidates"],
      ["integration-status-categories"],
      ["github-derived-sources"],
      ["source-options"],
      ["bench-issue"],
    ];
    const EXPECTED_KEYS: [string, Partial<InputChangedEvent>, unknown[][]][] = [
      [
        "project-config",
        { surface: "project-config" },
        [["projects"], ["raw-config", "p1"], ["benches"]],
      ],
      [
        "plugin",
        { surface: "plugin" },
        [["plugins"], ["agent-plugins"], ...ISSUE_SOURCE_KEYS, ["benches"]],
      ],
      ["settings", { surface: "settings", input: "settings.json" }, [["settings"]]],
      [
        "projects",
        { surface: "project-config", input: "projects.json" },
        [
          ["projects"],
          ["benches"],
          ["bench"],
          ...ISSUE_SOURCE_KEYS,
          ["project-settings"],
          ["raw-config"],
          ["integration-fields"],
          ["issue-type-mappings"],
          ["jig-default"],
          ["jigs"],
          ["project-agents"],
          ["agent-presets"],
        ],
      ],
      ["bench-state", { surface: "bench", input: "state.json" }, [["benches"], ["bench", "p1", 4]]],
      [
        "auth",
        { surface: "github", input: "auth.json" },
        [
          ["settings"],
          ["issues"],
          ["plugin-connection-status", "github-com"],
          ["github-derived-sources"],
        ],
      ],
      [
        "consent",
        { surface: "plugin", input: "plugins-consent.json" },
        [["plugins"], ["agent-plugins"]],
      ],
      [
        "plugin-state",
        { surface: "plugin", input: "plugins-state.json" },
        [["plugins"], ["agent-plugins"], ...ISSUE_SOURCE_KEYS],
      ],
      ["env", { surface: "environment", input: ".env" }, [["settings"], ["env-keys"]]],
    ];

    it("HR-TC-035 invalidates exactly the keys each input refreshes and nothing else", () => {
      expect(EXPECTED_KEYS.map(([input]) => input)).toEqual([
        "project-config",
        "plugin",
        "settings",
        "projects",
        "bench-state",
        "auth",
        "consent",
        "plugin-state",
        "env",
      ]);
      const surfaces = new Set(EXPECTED_KEYS.map(([, fields]) => fields.surface));
      expect([...surfaces].sort()).toEqual([...INPUT_SURFACES].sort());
      for (const [input, fields, keys] of EXPECTED_KEYS) {
        const { invalidateSpy, refetches, others } = fireAndCollect({
          type: "input-changed",
          surface: "settings",
          outcome: "applied",
          projectId: "p1",
          pluginId: "plug",
          benchIds: [4],
          summary: "change applied",
          ...fields,
        });
        expect(
          invalidateSpy.mock.calls.map(([arg]) => arg),
          `the keys a change of ${input} refreshes`,
        ).toEqual(keys.map((queryKey) => ({ queryKey })));
        // The integration of a project loads again with no page on screen (#1881).
        const integration = ISSUE_SOURCE_KEYS[0];
        expect(refetches, `what a change of ${input} loads again off screen`).toEqual(
          keys.includes(integration) ? [{ queryKey: integration, type: "inactive" }] : [],
        );
        for (const spy of others) expect(spy).not.toHaveBeenCalled();
      }
    });

    // #1881: the page of a project decides its prompts from the copy in the cache.
    it.each([
      ["a plugin folder", {}],
      ["plugins-state.json", { input: "plugins-state.json" }],
    ])(
      "a project that is not on screen has the new plugin status after a change of %s",
      async (_, input) => {
        server.answer("GET /projects/:projectId/integration", integrationWith("disabled"));
        const queryClient = makeQueryClient();
        const page = renderHookWithProviders(() => useProjectIntegration("p1"), { queryClient });
        await waitFor(() => expect(page.result.current.data?.plugin?.status).toBe("disabled"));
        page.unmount();
        renderHookWithProviders(() => useNotificationStream(), { queryClient });

        server.answer("GET /projects/:projectId/integration", integrationWith("enabled"));
        act(() =>
          mockSource._fire({
            type: "input-changed",
            surface: "plugin",
            outcome: "applied",
            summary: "Plugin change applied.",
            ...input,
          }),
        );

        await waitFor(() =>
          expect(queryClient.getQueryData(["project-integration", "p1"])).toEqual(
            integrationWith("enabled"),
          ),
        );
      },
    );

    it("refreshes the settings key on a settings save made in the app", () => {
      const { invalidateSpy } = fireAndCollect({
        type: "input-changed",
        surface: "settings",
        outcome: "applied",
        input: "settings.json",
        summary: "Settings applied: default agent.",
      });
      expect(invalidateSpy.mock.calls.map(([arg]) => arg)).toEqual([{ queryKey: ["settings"] }]);
    });

    it("invalidates only projects and benches on a roubo.yaml change with no project", () => {
      const { invalidateSpy } = fireAndCollect({
        type: "input-changed",
        surface: "project-config",
        outcome: "applied",
        summary: "Project config applied.",
      });
      expect(invalidateSpy.mock.calls.map(([arg]) => arg)).toEqual([
        { queryKey: ["projects"] },
        { queryKey: ["benches"] },
      ]);
    });

    it("refreshes every bench detail key on a state.json edit that names no one project", () => {
      const { invalidateSpy } = fireAndCollect({
        type: "input-changed",
        surface: "bench",
        input: "state.json",
        outcome: "applied",
        summary: "Bench state applied: bench 1 on a and bench 2 on b.",
      });
      expect(invalidateSpy.mock.calls.map(([arg]) => arg)).toEqual([
        { queryKey: ["benches"] },
        { queryKey: ["bench"] },
      ]);
    });

    it("never invalidates the whole cache or the delivery keys on an input change", () => {
      const { invalidateSpy } = fireAndCollect({
        type: "input-changed",
        surface: "settings",
        outcome: "rejected",
        summary: "Settings change rejected",
        error: { path: "settings.json", first: "theme: invalid" },
      });
      expect(invalidateSpy.mock.calls.map(([arg]) => arg)).toEqual([{ queryKey: ["settings"] }]);
    });
  });
});
