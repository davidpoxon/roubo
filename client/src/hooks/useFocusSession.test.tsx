// A click on the desktop notification of a session, in the main window and in the window of
// its bench. The window of one terminal is in FacetRoute.test.tsx, and which window the click
// brings to the front is in electron/src/main.test.ts.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import {
  createMemoryRouter,
  Link,
  Route,
  RouterProvider,
  Routes,
  useBlocker,
  useNavigate,
} from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalSession } from "@roubo/shared";
import BenchDetail from "../components/BenchDetail";
import NeedsResponsePile from "../components/pile/NeedsResponsePile";
import { server } from "../test/fake-server";
import { givePileServer, renderPile, wait, waitingBench as bench } from "../test/pile";
import { renderWithProviders } from "../test/renderWithProviders";
import { useAskedSession } from "./useAskedSession";
import { useFocusSession } from "./useFocusSession";

const DISMISS_NOTICES = "DELETE /projects/:projectId/benches/:benchId/notifications";
const DISMISS = "DELETE /projects/:projectId/benches/:benchId/notifications/:notificationId";
const SEEN = "POST /projects/:projectId/benches/:benchId/notifications/:notificationId/seen";
const TERMINALS = "GET /projects/:projectId/benches/:benchId/terminals";

let clickNotification: (sessionId: string) => void;
beforeEach(() => {
  givePileServer();
  server.answer(DISMISS_NOTICES, []);
  server.answer(DISMISS, []);
  server.answer(SEEN, []);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function Page() {
  useFocusSession();
  const navigate = useNavigate();
  return (
    <>
      <Link to="/">Home</Link>
      <Link to="/projects/web/benches/1">Bench</Link>
      <button onClick={() => void navigate(-1)}>Back</button>
      <Routes>
        <Route path="/" element={<NeedsResponsePile>The dashboard</NeedsResponsePile>} />
        <Route path="/projects/:projectId/benches/:benchId" element={<BenchDetail />} />
      </Routes>
    </>
  );
}

/** The desktop app of a window. A click is on a notification of bench 1 of the project `web`. */
function stubDesktopApp(windowKey: RouboWindowKey) {
  vi.stubGlobal("roubo", {
    windowKey,
    onFocusSession: (callback: (session: RouboSessionRef) => void) => {
      clickNotification = (sessionId) =>
        act(() => callback({ projectId: "web", benchId: 1, sessionId }));
      return () => undefined;
    },
    openBenchWindow: async () => ({ status: "focused", open: 1, cap: 8 }),
    listWindows: async () => ({ keys: [windowKey] }),
    onWindowsChanged: () => () => undefined,
    layout: { get: async () => ({}), setSplit: async () => undefined },
    onLayoutChanged: () => () => undefined,
  });
}

function renderWindow(windowKey: RouboWindowKey, ...benches: Parameters<typeof bench>[]) {
  stubDesktopApp(windowKey);
  return renderPile(<Page />, ...benches.map((args) => bench(...args)));
}

const activeTab = (name: RegExp) => screen.findByRole("tab", { name, selected: true });
/** The field that takes the keys of the terminal `b`. The other terminals stay on the page too. */
const terminalB = () =>
  within(screen.getByRole("group", { name: /^Shell b/ })).getByRole("textbox", {
    name: "Terminal input",
  });
const pile = () => screen.queryByRole("list", { name: "Benches that need a response" });

it("shows the terminal that waits on the page of its bench, in place of the pile", async () => {
  await renderWindow("main", ["api", 2, wait("c", 9)], ["web", 1, wait("a", 5), wait("b", 2)]);
  await screen.findByRole("list", { name: "Benches that need a response" });
  clickNotification("b");
  expect(pile()).not.toBeInTheDocument();
  expect(await activeTab(/^Shell b/)).toBeInTheDocument();
  await waitFor(() => expect(terminalB()).toHaveFocus());
});

it("keeps the strip and the card of the terminal that the window showed when the click gave it the focus", async () => {
  const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const { change } = await renderWindow("main", ["web", 1, wait("a", 5), wait("b", 2)]);
  clickNotification("a");
  await activeTab(/^Shell a/);
  expect(server.requests(SEEN)).toEqual([]);

  // The window gets the focus before its page hears that the user asked for `b`.
  hasFocus.mockReturnValue(true);
  act(() => void window.dispatchEvent(new Event("focus")));
  clickNotification("b");
  await activeTab(/^Shell b/);
  await waitFor(() => expect(server.requests(SEEN)).toHaveLength(2));
  const seenAt = new Date().toISOString();
  await change(bench("web", 1, { ...wait("a", 5), seenAt }, { ...wait("b", 2), seenAt }));
  expect(server.requests(DISMISS)).toEqual([]);

  await userEvent.click(screen.getByRole("tab", { name: /^Shell a/ }));
  await activeTab(/^Shell a/);
  const shellA = screen.getByRole("group", { name: /^Shell a/ });
  expect(within(shellA).getByText("Waiting for your input")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("link", { name: "Home" }));
  expect(
    within(await screen.findByRole("list", { name: "Benches that need a response" })).getByRole(
      "button",
      { name: /Shell a · inferred, Shell b · inferred/ },
    ),
  ).toBeInTheDocument();
});

it("shows it also when the user looks at another tab of the bench, on each click", async () => {
  await renderWindow("bench:web:1", ["web", 1]);
  clickNotification("a");
  await activeTab(/^Shell a/);
  for (const session of ["b", "b"]) {
    await userEvent.click(screen.getByRole("tab", { name: "Components" }));
    const visits = server.requests(DISMISS_NOTICES).length;
    clickNotification(session);
    expect(await activeTab(/^Terminal/)).toBeInTheDocument();
    await waitFor(() => expect(server.requests(DISMISS_NOTICES)).toHaveLength(visits + 1));
    expect(await activeTab(/^Shell b/)).toBeInTheDocument();
    await waitFor(() => expect(terminalB()).toHaveFocus());
  }
});

it("keeps the terminal that the user chose after the click, on the way back to the page", async () => {
  await renderWindow("main", ["web", 1]);
  clickNotification("b");
  await activeTab(/^Shell b/);
  await userEvent.click(screen.getByRole("tab", { name: /^Shell c/ }));
  await userEvent.click(screen.getByRole("link", { name: "Home" }));
  expect(screen.getByText("The dashboard")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(await activeTab(/^Shell c/)).toBeInTheDocument();
});

describe("while the page waits for the list of the terminals", () => {
  /** The user has the terminal `c` in use, and clicks a notification that the list lacks. */
  async function clickUnlisted() {
    await renderWindow("main", ["web", 1, wait("a", 5)]);
    clickNotification("c");
    await activeTab(/^Shell c/);
    const { release } = server.hold(TERMINALS);
    clickNotification("closed");
    return release;
  }

  it("goes to the tab of the bench that the user chooses", async () => {
    await clickUnlisted();
    await userEvent.click(screen.getByRole("tab", { name: "Components" }));
    expect(await activeTab(/^Components/)).toBeInTheDocument();
  });

  it("goes to the terminal that the user chooses, with the focus", async () => {
    await clickUnlisted();
    await userEvent.click(screen.getByRole("tab", { name: /^Shell b/ }));
    expect(await activeTab(/^Shell b/)).toBeInTheDocument();
    await waitFor(() => expect(terminalB()).toHaveFocus());
  });

  it("keeps the terminal in use for a later visit", async () => {
    const release = await clickUnlisted();
    await userEvent.click(screen.getByRole("link", { name: "Home" }));
    release(
      ["a", "b", "c"].map(
        (id) => ({ id, label: `Shell ${id}`, status: "live" }) as TerminalSession,
      ),
    );
    await userEvent.click(screen.getByRole("link", { name: "Bench" }));
    expect(await activeTab(/^Shell c/)).toBeInTheDocument();
    expect(server.requests(SEEN)).toEqual([]);
  });
});

it("asks for nothing on a later visit when an unsaved form kept the user on its page", async () => {
  stubDesktopApp("main");
  function Form() {
    useFocusSession();
    const [isDirty, setIsDirty] = useState(true);
    const blocker = useBlocker(isDirty);
    const save = () => {
      blocker.reset?.();
      setIsDirty(false);
    };
    return (
      <>
        {blocker.state === "blocked" && <button onClick={save}>Stay and save</button>}
        <Link to="/projects/web/benches/1">Open the bench</Link>
      </>
    );
  }
  const BenchPage = () => <p>{`Asked for ${useAskedSession().asked?.sessionId ?? "nothing"}`}</p>;
  const router = createMemoryRouter([
    { path: "/", element: <Form /> },
    { path: "/projects/web/benches/1", element: <BenchPage /> },
  ]);
  renderWithProviders(<RouterProvider router={router} />);
  clickNotification("b");
  await userEvent.click(await screen.findByRole("button", { name: "Stay and save" }));
  await userEvent.click(screen.getByRole("link", { name: "Open the bench" }));
  expect(await screen.findByText("Asked for nothing")).toBeInTheDocument();
});

it("shows no other terminal until the list has the one that waits", async () => {
  await renderWindow("main", ["web", 1]);
  clickNotification("new");
  expect(await screen.findByRole("tab", { name: /^Shell a/ })).toBeInTheDocument();
  const session = { id: "new", label: "Shell new - Web #1", status: "live" } as TerminalSession;
  server.answer(TERMINALS, [session]);
  clickNotification("new");
  expect(screen.queryByRole("tab", { name: /^Shell/, selected: true })).not.toBeInTheDocument();
  expect(await activeTab(/^Shell new/)).toBeInTheDocument();
});

it("keeps the terminal in use when the one of the notification is closed", async () => {
  await renderWindow("main", ["web", 1, wait("a", 5)]);
  clickNotification("c");
  await activeTab(/^Shell c/);
  clickNotification("closed");
  expect(await activeTab(/^Shell c/)).toBeInTheDocument();
  expect(server.requests(SEEN)).toEqual([]);
});
