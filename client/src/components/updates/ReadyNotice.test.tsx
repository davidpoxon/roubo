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

const ANNOUNCEMENT = "Roubo 0.6.2 is ready. It applies when you select Apply now or quit.";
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
    const notice = screen.getByRole("region", { name: "Update notice" });
    expect(notice).toHaveTextContent("Roubo 0.6.2 is ready");
    expect(notice).toHaveTextContent("It applies when you select Apply now or quit.");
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

  it("names a return in the notice, in its confirm and in the mark", async () => {
    server.answer("GET /running-sessions", []);
    const ready = {
      version: "0.5.2",
      kind: "stable",
      buildDate: "2026-09-22T09:00:00Z",
      size: 142_000_000,
    } as const;
    renderApp({ ...READY, ready });
    const notice = await screen.findByRole("region", { name: "Update notice" });
    expect(notice).toHaveTextContent("The return to 0.5.2 is ready");
    expect(
      screen.getByText(
        "The return to 0.5.2 is ready. It applies when you select Apply now or quit.",
      ),
    ).toHaveAttribute("aria-live", "polite");
    await userEvent.click(await button("Apply now"));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Restart Roubo to return to 0.5.2?" }),
    );
    expect(dialog.getByText("This return loses nothing.")).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Not now" }));
    await userEvent.click(await button("Close"));
    expect(await button("Updates, a return is ready")).toBeInTheDocument();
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

  it("stays closed after a reload for a build that comes back after another one", async () => {
    const { push, unmount } = renderApp(READY);
    await userEvent.click(await button("Close"));
    push({ ...READY, ready: NEXT });
    await userEvent.click(await button("Close"));
    unmount();

    renderApp(READY);
    expect(await button("Updates, an update is ready")).toBeInTheDocument();
    expect(queryNotice()).not.toBeInTheDocument();
  });

  it("is announced one time, in a live region that stays on the page", async () => {
    const { push } = renderApp(READY);
    await button("Close");
    const region = screen.getByText(ANNOUNCEMENT);
    expect(region).toHaveAttribute("aria-live", "polite");

    await userEvent.click(await button("See what changes"));
    await userEvent.click(await button("Projects"));
    expect(queryNotice()).toBeInTheDocument();
    expect(region).toBeInTheDocument();
    expect(region).toBeEmptyDOMElement();

    push({ ...READY, ready: NEXT });
    expect(region).toHaveTextContent("Roubo 0.6.3 is ready.");
  });

  it("leaves its mark on the collapsed sidebar too", async () => {
    renderApp(READY);
    await userEvent.click(await button("Close"));
    await userEvent.click(await button("Collapse sidebar"));
    expect(queryMark()).toBeInTheDocument();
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
