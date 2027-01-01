// The update page with a fake updater of the desktop app behind it.
import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { vi } from "vitest";
import type { NotesFile, UpdatesState, UpdatesTarget } from "@roubo/shared/update-contracts";
import App from "../App";
import ToastProvider from "../components/ToastProvider";
import UpdatesPage from "../components/UpdatesPage";
import { server } from "./fake-server";
import { renderWithProviders } from "./renderWithProviders";

export const target = (version: string, buildDate: string): UpdatesTarget => ({
  version,
  kind: "stable",
  buildDate,
  size: 1,
  drops: [],
  held: false,
  blocked: false,
});

export const LATER_BUILD = {
  version: "0.6.2",
  kind: "stable",
  buildDate: "2026-12-29T09:00:00Z",
  size: 142_000_000,
} as const;

export const UP_TO_DATE: UpdatesState = {
  support: "full",
  running: { version: "0.6.1", kind: "stable", buildDate: "2026-12-21T09:00:00Z" },
  channel: "stable",
  phase: "current",
  // On the clock of the user, so the page shows 14:02 in each time zone.
  checkedAt: new Date(2026, 11, 31, 14, 2).toISOString(),
  targets: [
    target("0.5.2", "2026-09-22T09:00:00Z"),
    target("0.6.0", "2026-12-07T09:00:00Z"),
    // The feed also has the running build.
    target("0.6.1", "2026-12-21T09:00:00Z"),
  ],
};

export const READY: UpdatesState = { ...UP_TO_DATE, phase: "ready", ready: LATER_BUILD };

/**
 * Puts an updater with this state behind the page, or one that cannot give its state. `push`
 * sends the page the next state. The test removes it with `vi.unstubAllGlobals()`.
 */
export function installUpdater(state: UpdatesState | Error) {
  const listeners = new Set<(state: UpdatesState) => void>();
  const getNotes = vi.fn((_version: string) => Promise.resolve<NotesFile | null>(null));
  const check = vi.fn(() => Promise.resolve());
  const setChannel = vi.fn((_channel: UpdatesState["channel"]) => Promise.resolve());
  const chooseTarget = vi.fn((_version: string) => Promise.resolve());
  const cancelReady = vi.fn(() => Promise.resolve());
  const applyNow = vi.fn(() => Promise.resolve());
  const markNotesShown = vi.fn((_version: string) => Promise.resolve());
  vi.stubGlobal("roubo", {
    updates: {
      getState: () => (state instanceof Error ? Promise.reject(state) : Promise.resolve(state)),
      onState: (callback: (state: UpdatesState) => void) => {
        listeners.add(callback);
        return () => void listeners.delete(callback);
      },
      getNotes,
      check,
      setChannel,
      chooseTarget,
      cancelReady,
      applyNow,
      markNotesShown,
    },
  });
  const push = (next: UpdatesState) =>
    act(() => {
      for (const listener of listeners) listener(next);
    });
  return {
    push,
    getNotes,
    check,
    setChannel,
    chooseTarget,
    cancelReady,
    applyNow,
    markNotesShown,
  };
}

export const renderUpdatesPage = (address = "/updates") =>
  renderWithProviders(
    <MemoryRouter initialEntries={[address]}>
      <UpdatesPage />
    </MemoryRouter>,
  );

/** What the app needs around it: a server with no project, and a stream with no event. */
export function answerApp() {
  vi.stubGlobal(
    "EventSource",
    class extends EventTarget {
      close() {}
    },
  );
  server.hold("GET /settings");
  server.hold("GET /system/status");
  server.answer("GET /projects", []);
  server.answer("GET /benches", []);
}

/** The app at this address, beside a text field, with an updater in this state. */
export function renderApp(state: UpdatesState, address = "/projects") {
  const updater = installUpdater(state);
  let navigate: (path: string) => void = () => undefined;
  const stop = () => () => undefined;
  vi.stubGlobal("roubo", {
    ...window.roubo,
    listWindows: async () => ({ keys: ["main"] }),
    onWindowsChanged: stop,
    onDeepLink: stop,
    onFocusSession: stop,
    onNavigate: (listener: typeof navigate) => {
      navigate = listener;
      return () => undefined;
    },
    setTitleBarOverlayTheme: () => undefined,
    setBadgeCount: () => undefined,
  });
  const page = renderWithProviders(
    <ToastProvider>
      <section aria-label="A form">
        <input aria-label="A name" />
      </section>
      <MemoryRouter initialEntries={[address]}>
        <App />
      </MemoryRouter>
    </ToastProvider>,
  );
  /** Opens a page from the menu of the desktop app. */
  const openFromMenu = (path: string) => act(() => navigate(path));
  return { ...updater, ...page, openFromMenu };
}

/** The entry of a release in the release list. */
export const row = (version: string) =>
  within(screen.getByRole("list", { name: "Releases" })).getByRole("button", {
    name: new RegExp(`^${version.replaceAll(".", "\\.")}`),
  });

/** Selects a control of the page, and gives the dialog with this title that it opens. */
export async function openDialog(role: "button" | "radio", name: string, title: string) {
  await userEvent.click(await screen.findByRole(role, { name }));
  return within(await screen.findByRole("dialog", { name: title }));
}
