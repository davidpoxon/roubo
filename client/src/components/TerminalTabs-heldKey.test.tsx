// The key press that moves the focus into a terminal is not for its program.
// The tabs, the terminals and xterm are the real ones here, because the browser gives the
// repeats of a held key to the terminal, and xterm reads them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import type { TerminalSession } from "@roubo/shared";
import { server } from "../test/fake-server";
import { renderWithProviders } from "../test/renderWithProviders";
import { makeSettings } from "../test/settings";
import ToastProvider from "./ToastProvider";
import TerminalTabs from "./TerminalTabs";

const TERMINALS = "/projects/:projectId/benches/:benchId/terminals" as const;

/** What the program of each session got from the keys, by the id of the session. */
const typed = new Map<string, string>();

class Socket {
  static readonly OPEN = 1;
  readyState = 1;
  readonly sessionId: string;
  constructor(url: string) {
    this.sessionId = url.split("/").at(-1) ?? "";
    typed.set(this.sessionId, "");
  }
  // Open as soon as the terminal listens, as in `givePileServer`.
  set onopen(open: () => void) {
    open();
  }
  send(frame: string) {
    const { type, data } = JSON.parse(frame) as { type: string; data: string };
    if (type === "input") typed.set(this.sessionId, typed.get(this.sessionId) + data);
  }
  close() {}
}

let sessions: TerminalSession[];
const session = (n: number) =>
  ({ id: `session-${n}`, label: `Terminal ${n} - Project #1`, status: "live" }) as TerminalSession;

/** The tabs of three sessions, with the sessions of `split` side by side. */
async function renderTabs(...split: number[]) {
  if (split.length > 0) {
    const children = split.map((n) => ({ type: "pane", sessionId: `session-${n}` }));
    const sizes = split.map(() => 1 / split.length);
    localStorage.setItem(
      "roubo-split-layout:proj:1",
      JSON.stringify({ version: 1, root: { type: "split", dir: "row", sizes, children } }),
    );
  }
  renderWithProviders(
    <ToastProvider>
      <TerminalTabs projectId="proj" benchId={1} projectName="Project" hasAssignedIssue={false} />
    </ToastProvider>,
  );
  await screen.findByRole("tab", { name: /^Terminal 1/ });
}

const tab = (n: number) => screen.getByRole("tab", { name: new RegExp(`^Terminal ${n}`) });
const menu = (n: number) => screen.getByRole("button", { name: `Pane menu for Terminal ${n}` });
/** The text area in which xterm reads the keys of a session. */
const input = (n: number) =>
  within(screen.getByRole("group", { name: `Terminal ${n}` })).getByRole("textbox", {
    name: "Terminal input",
  });

beforeEach(() => {
  localStorage.clear();
  typed.clear();
  vi.stubGlobal("WebSocket", Socket);
  sessions = [1, 2, 3].map(session);
  server.answer(`GET ${TERMINALS}`, () => sessions);
  server.answer(`POST ${TERMINALS}`, () => {
    sessions = [...sessions, session(4)];
    return { sessionId: "session-4" } as never;
  });
  server.answer("GET /settings", makeSettings());
  server.answer("GET /projects/:projectId/jigs", []);
  server.answer("GET /projects/:projectId/jigs/default", {} as never);
  server.answer("GET /projects/:projectId/agent-presets", { presets: [] } as never);
  server.answer("GET /projects/:projectId/agents", { agents: [] } as never);
});
afterEach(() => vi.unstubAllGlobals());

describe.each([
  { key: "Enter", text: "\r" },
  { key: "Space", text: " " },
])("TerminalTabs: $key, held while the focus goes into a terminal", ({ key, text }) => {
  /**
   * Hold the key on the control with the focus, until some of its repeats came to the terminal
   * of session `n`. Then release it, press it again there, and hold it there.
   */
  async function expectNoInputUntilRelease(user: UserEvent, n: number) {
    let repeats = 0;
    const count = (event: KeyboardEvent) => {
      if (event.repeat && event.target === input(n)) repeats += 1;
    };
    window.addEventListener("keydown", count, true);
    await user.keyboard(`[${key}>10]`);
    window.removeEventListener("keydown", count, true);
    expect(repeats).toBeGreaterThan(1);
    expect([...typed.values()].join("")).toBe("");

    await user.keyboard(`[/${key}][${key}][${key}>3/]`);
    expect(typed.get(`session-${n}`)).toBe(text.repeat(4));
  }

  it.each([
    { place: "the active pane of a split", split: [1, 2], n: 1 },
    { place: "another pane of a split", split: [1, 2], n: 2 },
    { place: "no pane of a split", split: [1, 2], n: 3 },
    { place: "the only pane", split: [], n: 1 },
    { place: "no pane, with no split", split: [], n: 2 },
  ])("gives the program no input from a tab whose session is in $place", async ({ split, n }) => {
    const user = userEvent.setup();
    await renderTabs(...split);
    act(() => tab(n).focus());
    await expectNoInputUntilRelease(user, n);
  });

  it.each([
    { action: "Split right", downs: 1, n: 4 },
    { action: "To tab", downs: 4, n: 2 },
  ])("gives the program no input from $action of the pane menu", async ({ action, downs, n }) => {
    const user = userEvent.setup();
    await renderTabs(1, 2);
    act(() => menu(1).focus());
    await user.keyboard(`{Enter}${"{ArrowDown}".repeat(downs)}`);
    expect(screen.getByRole("menuitem", { name: action })).toHaveFocus();
    await expectNoInputUntilRelease(user, n);
  });

  it.each([
    { place: "the active tab", n: 1 },
    { place: "another tab", n: 2 },
  ])("gives Return the focus, and does not press it, from $place", async ({ n }) => {
    const closeWindow = vi.fn();
    const keys = ["main", `facet:proj:1:session-${n}`];
    vi.stubGlobal("roubo", {
      closeWindow,
      listWindows: async () => ({ keys }),
      onWindowsChanged: () => () => {},
      layout: { get: async () => ({}) },
      onLayoutChanged: () => () => {},
    });
    const user = userEvent.setup();
    await renderTabs();
    await waitFor(() => expect(tab(1)).toHaveAttribute("aria-selected", "true"));
    act(() => tab(n).focus());
    await user.keyboard(`[${key}>10/]`);
    expect(screen.getByRole("button", { name: "Return" })).toHaveFocus();
    expect(closeWindow).not.toHaveBeenCalled();
  });

  it("gives the program no input when it had the same key before the focus left it", async () => {
    const user = userEvent.setup();
    await renderTabs(1, 2);
    act(() => input(1).focus());
    await user.keyboard(`[${key}]`);
    await user.keyboard("{Control>}{Shift>}G{/Shift}{/Control}");
    expect(tab(1)).toHaveFocus();
    await user.keyboard(`[${key}>3/]`);
    expect(input(1)).toHaveFocus();
    expect(typed.get("session-1")).toBe(text);
  });
});
