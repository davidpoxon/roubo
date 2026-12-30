import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, MemoryRouter } from "react-router";
import { axe } from "vitest-axe";
import type { Bench, BenchNotification, RegisteredProject, TerminalSession } from "@roubo/shared";
import App from "../App";
import { expectNoAxeFindings } from "../test/axe";
import { refusal, server } from "../test/fake-server";
import { isLeaveTerminalKey } from "../lib/leave-terminal-key";
import { showFacetWindow } from "../lib/window-mode";
import { renderWithProviders } from "../test/renderWithProviders";
import ToastProvider from "./ToastProvider";
import TornOffPlaceholder from "./TornOffPlaceholder";

// The terminal needs a canvas and a socket. This one has the text area that takes the keys,
// and the key that leaves it.
vi.mock("./Terminal", () => ({
  default: ({
    sessionId,
    waitingNotificationId,
    onLeave,
  }: {
    sessionId: string;
    waitingNotificationId?: string;
    onLeave: () => void;
  }) => (
    <>
      <textarea
        aria-label={`Input of ${sessionId}`}
        onKeyDown={(event) => {
          if (isLeaveTerminalKey(event)) onLeave();
        }}
      />
      {waitingNotificationId !== undefined && <p>Waiting for your input</p>}
      <Link to="/updates">A link of the terminal</Link>
    </>
  ),
}));

vi.mock("./UpdatesPage", () => ({ default: () => <p>The updates</p> }));

const FACET = "facet:shop:7:s1";
const BENCH = {
  id: 7,
  projectId: "shop",
  branch: "issue-7",
  status: "active",
  notifications: [] as BenchNotification[],
} as Bench;
const SESSION: TerminalSession = {
  id: "s1",
  benchKey: "shop:7",
  label: "Terminal 1 - Shop #7",
  createdAt: "2026-01-01T00:00:00Z",
  status: "live",
};

describe("the window of a terminal", () => {
  const closeWindow = vi.fn();
  const openBenchWindow = vi.fn();
  /** The user clicks the desktop notification of the session. */
  let clickNotification: () => void;

  /** The page of that window, while the windows `others` are open too. */
  function renderWindow(...others: RouboWindowKey[]) {
    vi.stubGlobal("roubo", {
      windowKey: FACET,
      closeWindow,
      openBenchWindow,
      tearOffTerminal: async () => ({ status: "focused", open: 1, cap: 8 }),
      listWindows: async () => ({ keys: [...others, FACET] }),
      onWindowsChanged: () => () => undefined,
      onDeepLink: () => () => undefined,
      onFocusSession: (callback: (session: RouboSessionRef) => void) => {
        clickNotification = () =>
          act(() => callback({ projectId: "shop", benchId: 7, sessionId: "s1" }));
        return () => undefined;
      },
      onNavigate: () => () => undefined,
      setTitleBarOverlayTheme: vi.fn(),
      setBadgeCount: vi.fn(),
    });
    return renderWithProviders(
      <ToastProvider>
        <MemoryRouter initialEntries={["/projects/shop/benches/7"]}>
          <App />
        </MemoryRouter>
      </ToastProvider>,
    );
  }
  const terminal = () => screen.findByLabelText("Input of s1");

  beforeEach(() => {
    vi.stubGlobal(
      "EventSource",
      class extends EventTarget {
        close() {}
      },
    );
    closeWindow.mockReset().mockResolvedValue(undefined);
    openBenchWindow.mockReset().mockResolvedValue({ status: "opened", open: 2, cap: 8 });
    server.hold("GET /settings");
    server.answer("GET /projects", [
      { id: "shop", config: { project: { displayName: "Shop" } } } as RegisteredProject,
    ]);
    server.answer("GET /benches", [BENCH]);
    server.answer("GET /projects/:projectId/benches/:benchId", BENCH);
    server.answer("GET /projects/:projectId/benches/:benchId/terminals", [
      { ...SESSION, id: "s0", label: "Terminal 0 - Shop #7" },
      SESSION,
    ]);
  });
  afterEach(() => void vi.unstubAllGlobals());

  it("holds only that terminal, which takes the keys", async () => {
    const { container } = renderWindow("main");
    expect(await terminal()).toHaveFocus();
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    expect(closeWindow).not.toHaveBeenCalled();
    expectNoAxeFindings(await axe(container));
  });

  it("gives the focus to Return on the key that leaves the terminal", async () => {
    renderWindow("main");
    expect(await terminal()).toHaveFocus();
    await userEvent.keyboard("{Control>}{Shift>}G{/Shift}{/Control}");
    expect(screen.getByRole("button", { name: "Return" })).toHaveFocus();
  });

  it("gives the focus back to the terminal on a click on its notification", async () => {
    renderWindow("main");
    await terminal();
    const back = screen.getByRole("button", { name: "Return" });
    act(() => back.focus());
    clickNotification();
    expect(await terminal()).toHaveFocus();
  });

  it("MBI-TC-019 names the session with a Return control in the header and in the placeholder", async () => {
    const { unmount } = renderWindow("main");
    const header = within(screen.getByRole("banner"));
    expect(
      await header.findByRole("heading", { name: "Terminal 1, Bench 7 (Shop)" }),
    ).toBeInTheDocument();
    expect(document.title).toBe("Terminal 1, Bench 7 (Shop)");
    expect(header.getByRole("button", { name: "Return" })).toBeInTheDocument();
    unmount();

    renderWithProviders(<TornOffPlaceholder label="Terminal 1" onReturn={vi.fn()} />);
    expect(screen.getByText("Terminal 1 is in its own window")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Return" })).toBeInTheDocument();
  });

  it.each<{ name: string; others: RouboWindowKey[]; opened: unknown[] }>([
    { name: "goes back to the main window", others: ["main"], opened: [] },
    { name: "goes back to the window of its bench", others: ["bench:shop:7"], opened: [] },
    {
      name: "opens the window of its bench first when none shows the bench",
      others: ["bench:shop:8"],
      opened: [["shop", 7]],
    },
  ])("closes on Return, and $name", async ({ others, opened }) => {
    renderWindow(...others);
    await userEvent.click(screen.getByRole("button", { name: "Return" }));
    await waitFor(() => expect(closeWindow.mock.calls).toEqual([[]]));
    expect(openBenchWindow.mock.calls).toEqual(opened);
  });

  it("shows the page of a link with the sidebar, which leads back to the terminal", async () => {
    document.title = "Roubo";
    server.hold("GET /system/status");
    renderWindow("main", "bench:shop:7");
    const followLink = async () => {
      await screen.findByRole("heading", { name: "Terminal 1, Bench 7 (Shop)" });
      await userEvent.click(screen.getByRole("link", { name: "A link of the terminal" }));
      await screen.findByRole("navigation");
      expect(screen.queryByLabelText("Input of s1")).not.toBeInTheDocument();
      expect(document.title).toBe("Roubo");
    };
    await followLink();
    await userEvent.click(await screen.findByRole("button", { name: /issue-7/ }));
    // Tear off in another window asks for the terminal too.
    await followLink();
    await showFacetWindow("shop", 7, "s1");
    expect(await terminal()).toBeInTheDocument();
    // So does a click on the notification of the terminal.
    await followLink();
    clickNotification();
    expect(await terminal()).toHaveFocus();
    expect(openBenchWindow).not.toHaveBeenCalled();
  });

  it("says that the terminal could not be returned", async () => {
    closeWindow.mockRejectedValue(new Error("Roubo quits"));
    renderWindow("main");
    await userEvent.click(screen.getByRole("button", { name: "Return" }));
    expect(await screen.findByText("The terminal could not be returned")).toBeInTheDocument();
  });

  it("stays open on Return when the cap refuses the window of its bench", async () => {
    openBenchWindow.mockResolvedValue({ status: "refused", open: 8, cap: 8 });
    renderWindow("bench:shop:8");
    await userEvent.click(screen.getByRole("button", { name: "Return" }));
    expect(await screen.findByText(/^Roubo allows up to 8 windows/)).toBeInTheDocument();
    expect(closeWindow).not.toHaveBeenCalled();
  });

  it("shows a session that ended, and stays open", async () => {
    server.answer("GET /projects/:projectId/benches/:benchId/terminals", [
      { ...SESSION, status: "ended" },
    ]);
    renderWindow("main");
    expect(await terminal()).toBeInTheDocument();
    expect(closeWindow).not.toHaveBeenCalled();
  });

  it("closes itself for a session that is gone, and says so while it is the last window", async () => {
    server.answer("GET /projects/:projectId/benches/:benchId/terminals", []);
    renderWindow();
    await waitFor(() => expect(closeWindow.mock.calls).toEqual([[]]));
    expect(screen.getByText("This terminal session is closed")).toBeInTheDocument();
  });

  it("stays open when the sessions could not be read", async () => {
    const TERMINALS = "GET /projects/:projectId/benches/:benchId/terminals" as const;
    server.answer(TERMINALS, refusal(500, "Internal Server Error"));
    renderWindow("main");
    await waitFor(() => expect(server.requests(TERMINALS)).toHaveLength(1));
    await screen.findByRole("heading", { name: "Bench 7 (Shop)" });
    expect(closeWindow).not.toHaveBeenCalled();
  });

  it("shows that the session waits, also after it marked that wait as seen", async () => {
    const waiting = (id: string, sourceSessionId: string): BenchNotification => ({
      id,
      type: "agent-waiting",
      priority: "action-needed",
      sourceSessionId,
      createdAt: "2026-01-01T00:00:00Z",
    });
    const SEEN =
      "POST /projects/:projectId/benches/:benchId/notifications/:notificationId/seen" as const;
    server.answer("GET /projects/:projectId/benches/:benchId", {
      ...BENCH,
      notifications: [waiting("n0", "s0"), waiting("n1", "s1")],
    });
    server.answer(SEEN, () => {
      server.answer("GET /projects/:projectId/benches/:benchId", {
        ...BENCH,
        notifications: [
          waiting("n0", "s0"),
          { ...waiting("n1", "s1"), seenAt: "2026-01-01T00:01:00Z" },
        ],
      });
      return [];
    });
    renderWindow("main");
    expect(await screen.findByText("Waiting for your input")).toBeInTheDocument();
    await waitFor(() =>
      expect(server.requests(SEEN)).toEqual([
        { path: "/projects/shop/benches/7/notifications/n1/seen" },
      ]),
    );
    await waitFor(() =>
      expect(server.requests("GET /projects/:projectId/benches/:benchId")).toHaveLength(2),
    );
    expect(screen.getByText("Waiting for your input")).toBeInTheDocument();
  });
});
