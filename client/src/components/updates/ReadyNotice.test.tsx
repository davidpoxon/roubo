import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";
import type { UpdatesState } from "@roubo/shared/update-contracts";
import App from "../../App";
import { expectNoAxeFindings } from "../../test/axe";
import { server } from "../../test/fake-server";
import { renderWithProviders } from "../../test/renderWithProviders";
import ToastProvider from "../ToastProvider";
import { installUpdater, LATER_BUILD, READY, UP_TO_DATE } from "../../test/updates";

const NEXT = { ...LATER_BUILD, version: "0.6.3" };

/** The app on the page of the projects, beside a text field, with an updater in this state. */
function renderApp(state: UpdatesState) {
  const updater = installUpdater(state);
  const stop = () => () => undefined;
  vi.stubGlobal("roubo", {
    ...window.roubo,
    listWindows: async () => ({ keys: ["main"] }),
    onWindowsChanged: stop,
    onDeepLink: stop,
    onFocusSession: stop,
    onNavigate: stop,
    setTitleBarOverlayTheme: () => undefined,
    setBadgeCount: () => undefined,
  });
  const page = renderWithProviders(
    <ToastProvider>
      <section aria-label="A form">
        <input aria-label="A name" />
      </section>
      <MemoryRouter initialEntries={["/projects"]}>
        <App />
      </MemoryRouter>
    </ToastProvider>,
  );
  return { ...updater, ...page };
}

const button = (name: string) => screen.findByRole("button", { name });
const queryNotice = () => screen.queryByText("It applies when you select Apply now or quit.");
const queryMark = () => screen.queryByRole("button", { name: "Updates, an update is ready" });

describe("ReadyNotice", () => {
  beforeEach(() => {
    localStorage.clear();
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
  });
  afterEach(() => void vi.unstubAllGlobals());

  it("PU-TC-032 raises a notice that does not block the window", async () => {
    const { push } = renderApp(UP_TO_DATE);
    const field = screen.getByRole("textbox", { name: "A name" });
    await userEvent.click(field);
    expect(queryNotice()).not.toBeInTheDocument();
    push(READY);
    expect(queryNotice()).toBeInTheDocument();
    expect(document.body).toHaveTextContent("Roubo 0.6.2 is ready");
    expect(field).toHaveFocus();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(queryMark()).not.toBeInTheDocument();

    await userEvent.click(await button("See what changes"));
    expect(await screen.findByRole("heading", { name: "Updates" })).toBeInTheDocument();
    expect(queryNotice()).not.toBeInTheDocument();

    await userEvent.click(await button("Projects"));
    await userEvent.click(await button("Close"));
    expect(queryNotice()).not.toBeInTheDocument();
    expect(queryMark()).toBeInTheDocument();

    push({ ...READY });
    expect(queryNotice()).not.toBeInTheDocument();
  });

  it("asks before it applies the build", async () => {
    server.answer("GET /running-sessions", []);
    const { applyNow } = renderApp(READY);
    await userEvent.click(await button("Apply now"));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Restart Roubo to apply 0.6.2?" }),
    );
    await dialog.findByText(/^No agent session and no terminal runs\./);
    expect(applyNow).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole("button", { name: "Restart now" }));
    expect(applyNow).toHaveBeenCalledTimes(1);
  });

  it("stays closed for its build after a reload, and rises for the next build", async () => {
    const { unmount } = renderApp(READY);
    await userEvent.click(await button("Close"));
    unmount();

    const { push } = renderApp(READY);
    expect(await button("Updates, an update is ready")).toBeInTheDocument();
    expect(queryNotice()).not.toBeInTheDocument();
    push({ ...READY, ready: NEXT });
    expect(queryNotice()).toBeInTheDocument();
    expect(queryMark()).not.toBeInTheDocument();
  });

  it("goes when the user closes the notice in another window", async () => {
    const first = renderApp(READY);
    await userEvent.click(await button("Close"));
    const closed = { ...localStorage };
    first.unmount();
    localStorage.clear();

    renderApp(READY);
    await button("Close");
    act(() => {
      for (const [key, value] of Object.entries(closed)) localStorage.setItem(key, value);
      window.dispatchEvent(new StorageEvent("storage"));
    });
    expect(queryNotice()).not.toBeInTheDocument();
    expect(queryMark()).toBeInTheDocument();
  });

  it("gives the focus back when the user closes it, and has no axe violation", async () => {
    renderApp(READY);
    await button("Close");
    expectNoAxeFindings(await axe(document.body));
    const field = screen.getByRole("textbox", { name: "A name" });
    await userEvent.click(field);
    await userEvent.click(await button("Close"));
    expect(field).toHaveFocus();
  });
});
