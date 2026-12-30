import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import App from "../../App";
import { server } from "../../test/fake-server";
import { givePileServer, renderPile, wait, waitingBench } from "../../test/pile";
import { renderWithProviders } from "../../test/renderWithProviders";
import TeardownTrackerProvider from "../ClearingTrackerProvider";
import ToastProvider from "../ToastProvider";
import NeedsResponsePile from "./NeedsResponsePile";

beforeEach(() => {
  givePileServer();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// Snapshots of what the user reads, and not of the elements.
describe("MBI-TC-041 the names of a waiting bench and of its window", () => {
  it("gives a lower card the project, the bench, the terminal, the origin and the age", async () => {
    // The age stands still, and the other timers run.
    vi.useFakeTimers({ toFake: ["Date"] });
    await renderPile(
      <NeedsResponsePile>The dashboard</NeedsResponsePile>,
      waitingBench("web", 1, wait("a", 9, "hook")),
      waitingBench("api", 2, wait("b", 4, "quiescence")),
      waitingBench("api", 3, wait("c", 2, "hook")),
    );
    const bars = await screen.findAllByRole("button", { name: /^api/ });
    expect(bars.map((bar) => bar.textContent)).toMatchInlineSnapshot(`
      [
        "api Bench 2 Shell b · inferred 4m 5s",
        "api Bench 3 Shell c · signalled 2m 5s",
      ]
    `);
  });

  it("gives the window of a bench the name of the bench", async () => {
    document.title = "Roubo";
    vi.stubGlobal("roubo", {
      windowKey: "bench:web:1",
      getAppVersion: () => new Promise(() => {}),
      layout: { get: async () => ({}), setSplit: async () => {} },
      onLayoutChanged: () => () => {},
      listWindows: async () => ({ keys: ["main", "bench:web:1"] }),
      onWindowsChanged: () => () => {},
      onDeepLink: () => () => {},
      onNavigate: () => () => {},
      setTitleBarOverlayTheme: () => {},
      setBadgeCount: () => {},
    });
    vi.stubGlobal(
      "EventSource",
      class {
        close() {}
      },
    );
    const bench = waitingBench("web", 1);
    server.answer("GET /benches", [bench]);
    server.answer("GET /projects/:projectId/benches/:benchId", bench);
    server.hold("DELETE /projects/:projectId/benches/:benchId/notifications");
    server.hold("GET /system/status");
    server.hold("GET /migration/status");
    server.hold("GET /marketplace/sources");
    renderWithProviders(
      <MemoryRouter initialEntries={["/projects/web/benches/1"]}>
        <ToastProvider>
          <TeardownTrackerProvider>
            <App />
          </TeardownTrackerProvider>
        </ToastProvider>
      </MemoryRouter>,
    );
    await waitFor(() => expect(document.title).toContain("My Project"));
    expect(document.title).toMatchInlineSnapshot(`"Bench 1 (My Project)"`);
  });
});
