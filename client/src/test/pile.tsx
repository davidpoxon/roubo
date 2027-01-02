// A page with the pile of waiting benches, and the server behind it. The bench in the top card,
// its tabs, its terminal and xterm are the real ones.
import { act, render, waitFor } from "@testing-library/react";
import { notifyManager, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { expect, vi } from "vitest";
import type {
  Bench,
  BenchNotification,
  NotificationOrigin,
  RegisteredProject,
  TerminalSession,
} from "@roubo/shared";
import TeardownTrackerProvider from "../components/ClearingTrackerProvider";
import ToastProvider from "../components/ToastProvider";
import { SETTLE_MS } from "../components/pile/work-in-progress";
import { nextFrame } from "./frames";
import { server } from "./fake-server";
import { makeBench, makeProject } from "./projects";
import { makeQueryClient } from "./renderWithProviders";
import { makeSettings } from "./settings";

/** The notification of a terminal that began to wait `minutes` ago. An old record has no origin. */
export function wait(
  sessionId: string,
  minutes: number,
  origin?: NotificationOrigin,
): BenchNotification {
  return {
    id: `wait-${sessionId}`,
    type: origin === "hook" ? "agent-waiting" : "terminal-waiting",
    priority: "action-needed",
    sourceSessionId: sessionId,
    createdAt: new Date(Date.now() - minutes * 60_000 - 5_000).toISOString(),
    metadata: { label: `Shell ${sessionId} - Web #1`, ...(origin && { origin }) },
  };
}

export const waitingBench = (
  projectId: string,
  id: number,
  ...notifications: BenchNotification[]
): Bench => makeBench({ projectId, id, notifications });

/**
 * Give the server two projects, `web` ("My Project") and `api`, which has no config, as one
 * whose folder is gone. Each bench has the terminals `a` to `d`. Returns what each terminal
 * got as input, by its id.
 */
export function givePileServer(): Map<string, string> {
  localStorage.clear();
  const typed = new Map<string, string>();
  vi.stubGlobal(
    "WebSocket",
    class {
      static readonly OPEN = 1;
      readonly readyState = 1;
      constructor(private readonly url: string) {}
      // It is open as soon as the terminal listens, in the `act` that shows the terminal. An
      // `act` of its own, a moment later, can end during the last part of another one. React
      // then has none for a short time, and warns of each update, such as that of an age.
      set onopen(open: () => void) {
        open();
      }
      send(frame: string) {
        const message = JSON.parse(frame) as { type: string; data?: string };
        if (message.type !== "input") return;
        const id = this.url.slice(this.url.lastIndexOf("/") + 1);
        typed.set(id, (typed.get(id) ?? "") + message.data);
      }
      close() {}
    },
  );
  server.answer("GET /projects", [
    makeProject({ id: "web" }),
    makeProject({ id: "api", config: undefined }) as RegisteredProject,
  ]);
  server.answer("GET /settings", makeSettings());
  server.answer("GET /plugins", { plugins: [] } as never);
  for (const route of [
    "GET /projects/:projectId/integration",
    "GET /projects/:projectId/jigs/default",
  ] as const) {
    server.answer(route, {} as never);
  }
  server.answer("GET /projects/:projectId/jigs", []);
  server.answer("GET /projects/:projectId/agent-presets", { presets: [] } as never);
  server.answer("GET /projects/:projectId/agents", { agents: [] } as never);
  server.answer("GET /projects/:projectId/benches/:benchId/tools", []);
  server.answer(
    "GET /projects/:projectId/benches/:benchId/terminals",
    ["a", "b", "c", "d"].map(
      (id) => ({ id, label: `Shell ${id} - Web #1`, status: "live" }) as TerminalSession,
    ),
  );
  return typed;
}

/**
 * Wait until the page knows that no menu is open and that no request runs, which it says a
 * moment later. Without this wait, the pile can come between two calls of `act`.
 */
export const settle = (): Promise<void> =>
  act(async () => {
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    const end = performance.now() + SETTLE_MS;
    while (performance.now() < end) await frame();
    await frame();
  });

/** Show `page` on a server that has these benches, and give a function that changes them. */
export async function renderPile(page: ReactNode, ...initial: Bench[]) {
  let benches = initial;
  const queryClient = makeQueryClient();
  server.answer("GET /benches", () => benches);
  server.answer("GET /projects/:projectId/benches/:benchId", ({ path }) => {
    const [, , projectId, , id] = path.split("/");
    return benches.find((b) => b.projectId === projectId && b.id === Number(id)) as Bench;
  });
  render(<main>{page}</main>, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ToastProvider>
            <TeardownTrackerProvider>{children}</TeardownTrackerProvider>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>
    ),
  });
  // An answer that is on its way would take the place of a later change.
  await waitFor(() => expect(queryClient.getQueryData(["benches"])).toBeDefined());
  return {
    queryClient,
    /** Change the benches, as a frame of the notification stream does. */
    change: async (...next: Bench[]) => {
      await act(async () => {
        benches = next;
        queryClient.setQueryData(["benches"], next);
        for (const bench of next) {
          queryClient.setQueryData(["bench", bench.projectId, bench.id], bench);
        }
        // The query client tells its readers later, and in order, so this comes after them.
        // A frame can come before them, when the page asked for one already.
        await new Promise<void>((done) => notifyManager.schedule(done));
      });
      await nextFrame();
    },
  };
}
