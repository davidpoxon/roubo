import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import { useMutation, type QueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { useNavigate, type NavigateFunction } from "react-router";
import { axe } from "vitest-axe";
import { expectNoAxeFindings } from "../../test/axe";
import { passTime, useFakeClock, useFakeClockUser } from "../../test/fake-clock";
import { refusal, server } from "../../test/fake-server";
import { nextFrame } from "../../test/frames";
import { givePileServer, renderPile, wait, waitingBench as bench } from "../../test/pile";
import ProjectSidebar from "../ProjectSidebar";
import { RegisterProjectModalProvider } from "../RegisterProjectModalProvider";
import NeedsResponsePile from "./NeedsResponsePile";
import { endReturn, showPile as bringBack } from "./usePileVisibility";
import { LEAVE_MS, TYPING_HOLD_MS } from "./useTopCard";

const NOTIFICATION = "/projects/:projectId/benches/:benchId/notifications/:notificationId";

let typed: Map<string, string>;
beforeEach(() => {
  typed = givePileServer();
});
afterEach(async () => {
  act(endReturn);
  // jsdom gives no more frames when the one it waits for stays behind on the fake clock.
  if (vi.isFakeTimers()) await passTime(20);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const dashboard = (
  <>
    <h2>The dashboard</h2>
    <input aria-label="Filter" />
    <button type="button">A button</button>
  </>
);
const pile = <NeedsResponsePile>{dashboard}</NeedsResponsePile>;
const showPile = async (...benches: Parameters<typeof bench>[]) => {
  const page = await renderPile(pile, ...benches.map((args) => bench(...args)));
  await screen.findByRole("list", { name: "Benches that need a response" });
  return page;
};
const isDashboard = () => screen.queryByRole("heading", { name: "The dashboard" }) !== null;
const cards = () => screen.queryAllByRole("listitem").map((card) => card.textContent);
/** The live bench of the top card, whose name is that of its project and its number. */
const live = (name: string) => screen.getByRole("region", { name });
const titleBar = (name: RegExp) => screen.getByRole("button", { name });
const activeTab = async (name: string) =>
  within(await screen.findByRole("region", { name })).findByRole("tab", {
    name: /^Shell/,
    selected: true,
  });
/** The field that takes the keys for a terminal, by the id of the terminal. */
const terminal = (id: string) =>
  within(screen.getByRole("group", { name: new RegExp(`^Shell ${id}`) })).getByRole("textbox", {
    name: "Terminal input",
  });

/** Start a request that changes something, and give the function that ends it with an error. */
function startRequest(queryClient: QueryClient) {
  let refuse: (reason: Error) => void = () => undefined;
  const mutationFn = () => new Promise((_, reject) => (refuse = reject));
  const request = queryClient.getMutationCache().build(queryClient, { mutationFn });
  let running: Promise<unknown> = Promise.resolve();
  act(() => void (running = request.execute(undefined).catch(() => undefined)));
  return () => {
    refuse(new Error("Uncommitted work"));
    return act(() => running);
  };
}

/** A dialog over the page, as each modal of the app puts it there. */
async function openDialog() {
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  document.body.append(dialog);
  await act(async () => {});
  return dialog;
}

describe("NeedsResponsePile", () => {
  it("takes the place of the dashboard when a bench waits", async () => {
    const { change } = await renderPile(pile, bench("web", 1), bench("api", 2));
    expect(isDashboard()).toBe(true);
    expect(cards()).toEqual([]);

    await change(bench("web", 1, wait("b", 2, "hook")), bench("api", 2));
    expect(isDashboard()).toBe(false);
    expect(await activeTab("My Project Bench 1")).toHaveAccessibleName("Shell b");
    expect(document.body).toHaveFocus();
  });

  it("puts the next bench that waits under the first one", async () => {
    const first = bench("web", 1, wait("b", 2, "hook"));
    const { change } = await showPile(["web", 1, wait("b", 2, "hook")]);
    await change(first, bench("api", 2, wait("c", 1, "hook")));
    expect(cards()).toEqual([
      expect.stringMatching(/^My Project Bench 1/),
      expect.stringMatching(/^api Bench 2 Shell c · signalled 1m \ds$/),
    ]);
    expect(live("My Project Bench 1")).toBeVisible();
  });

  it("gives the dashboard back when no bench waits", async () => {
    const { change } = await showPile(["web", 1, wait("b", 2, "hook")]);
    expect(isDashboard()).toBe(false);
    await change(bench("web", 1));
    await waitFor(() => expect(isDashboard()).toBe(true));
    expect(cards()).toEqual([]);
  });

  it("MBI-TC-041 names the project, the bench, the terminal, the origin and the age on a title bar", async () => {
    // The ages stand still, and the other timers run.
    vi.useFakeTimers({ toFake: ["Date"] });
    await showPile(["web", 1, wait("a", 9, "hook")], ["api", 2, wait("b", 4, "quiescence")]);
    const lower = titleBar(/^api/);
    expect(lower.textContent).toMatchInlineSnapshot(`"api Bench 2 Shell b · inferred 4m 5s"`);
    expect(lower).toHaveAccessibleName(lower.textContent ?? "");
    expect(cards()[0]).toMatch(/^My Project Bench 1 Shell a · signalled 9m 5s$/);
  });

  it.each([
    { how: "a click", raise: (user: UserEvent, bar: HTMLElement) => user.click(bar) },
    {
      how: "Enter",
      raise: (user: UserEvent, bar: HTMLElement) => {
        act(() => bar.focus());
        return user.keyboard("{Enter}");
      },
    },
  ])("MBI-TC-030 raises a lower card with $how, and gives its terminal the focus", async (by) => {
    const user = userEvent.setup();
    await showPile(
      ["web", 1, wait("a", 9, "hook")],
      ["web", 2, wait("b", 5, "hook")],
      ["api", 1, wait("c", 1, "hook")],
    );
    await by.raise(user, titleBar(/^api Bench 1/));
    expect(await activeTab("api Bench 1")).toHaveAccessibleName("Shell c");
    await waitFor(() => expect(terminal("c")).toHaveFocus());
  });

  it("raises a card again after another one", async () => {
    const user = userEvent.setup();
    await showPile(["web", 1, wait("a", 9, "hook")], ["api", 2, wait("b", 4, "hook")]);
    await user.click(titleBar(/^api/));
    expect(live("api Bench 2")).toBeVisible();
    await user.click(titleBar(/^My Project/));
    expect(live("My Project Bench 1")).toBeVisible();
    await waitFor(() => expect(terminal("a")).toHaveFocus());
  });

  it.each([
    { key: "Enter", text: "\r" },
    { key: "Space", text: " " },
  ])("gives the program no input from a held $key that raises a card", async ({ key, text }) => {
    const user = userEvent.setup();
    await showPile(["web", 1, wait("a", 9, "hook")], ["api", 2, wait("b", 4, "hook")]);
    act(() => titleBar(/^api/).focus());
    await user.keyboard(`[${key}>10/]`);
    await activeTab("api Bench 2");
    await waitFor(() => expect(terminal("b")).toHaveFocus());
    expect([...typed.values()].join("")).toBe("");

    await user.keyboard(`[${key}]`);
    expect(typed.get("b")).toBe(text);
  });

  it("gives Return the focus when the terminal of a raised card is in its own window", async () => {
    vi.stubGlobal("roubo", {
      windowKey: "main",
      layout: { get: async () => ({}), setSplit: async () => {} },
      onLayoutChanged: () => () => {},
      listWindows: async () => ({ keys: ["main", "facet:api:2:b"] }),
      onWindowsChanged: () => () => {},
    });
    const user = userEvent.setup();
    await showPile(["web", 1, wait("a", 9, "hook")], ["api", 2, wait("b", 4, "hook")]);
    await user.click(titleBar(/^api/));
    const card = await screen.findByRole("region", { name: "api Bench 2" });
    await waitFor(() => expect(within(card).getByRole("button", { name: "Return" })).toHaveFocus());
  });

  it("leaves the focus in the terminal of a tab that the user chose while the raised one was not listed", async () => {
    const user = userEvent.setup();
    // Its wait is newer than the list, which can therefore lack it.
    const unlisted = wait("new", -1, "hook");
    await showPile(["web", 1, wait("a", 9, "hook")], ["api", 2, unlisted]);
    await user.click(titleBar(/^api/));
    const card = await screen.findByRole("region", { name: "api Bench 2" });
    await user.click(await within(card).findByRole("tab", { name: "Shell b" }));
    await waitFor(() => expect(terminal("b")).toHaveFocus());
  });

  it("gives the terminal of the top card the focus on a press on its title bar", async () => {
    const user = userEvent.setup();
    await showPile(["web", 1, wait("b", 9, "hook")]);
    const card = live("My Project Bench 1");
    await activeTab("My Project Bench 1");
    await user.click(within(card).getByRole("tab", { name: "Shell a" }));
    await user.click(within(card).getByRole("tab", { name: "Info" }));

    await user.click(titleBar(/^My Project Bench 1/));
    expect(await activeTab("My Project Bench 1")).toHaveAccessibleName("Shell b");
    await waitFor(() => expect(terminal("b")).toHaveFocus());
  });

  it("MBI-TC-032 keeps one card for a bench with two waiting terminals until both resume", async () => {
    const { change } = await showPile(["web", 1, wait("a", 9, "hook"), wait("b", 5, "hook")]);
    expect(cards()).toEqual([expect.stringMatching(/Shell a · signalled, Shell b · signalled/)]);
    expect(await activeTab("My Project Bench 1")).toHaveAccessibleName("Shell a");

    await change(bench("web", 1, wait("b", 5, "hook")));
    expect(cards()).toEqual([expect.stringMatching(/^My Project Bench 1 Shell b · signalled/)]);
    expect(await activeTab("My Project Bench 1")).toHaveAccessibleName("Shell b");

    await change(bench("web", 1));
    await waitFor(() => expect(cards()).toEqual([]));
  });

  it("keeps the card on top when another bench has waited longer", async () => {
    const { change } = await showPile(["web", 1, wait("a", 5)]);
    await change(bench("web", 1, wait("a", 5)), bench("web", 2, wait("b", 9)));
    expect(cards()).toHaveLength(2);
    expect(live("My Project Bench 1")).toBeVisible();
  });

  it("MBI-TC-035 moves no focus, scroll or tab when a card comes or goes", async () => {
    const user = userEvent.setup();
    const first = bench("web", 1, wait("a", 9, "hook"));
    const { change } = await showPile(["web", 1, wait("a", 9, "hook")]);
    const tab = await activeTab("My Project Bench 1");
    await user.click(terminal("a"));
    const [caret, card] = [terminal("a"), live("My Project Bench 1")];
    card.scrollTop = 40;

    const expectNoMove = () => {
      expect(caret).toHaveFocus();
      expect(card).toBeInTheDocument();
      expect(card.scrollTop).toBe(40);
      expect(tab).toHaveAttribute("aria-selected", "true");
    };
    await change(first, bench("api", 2, wait("b", 4, "hook")));
    expect(cards()).toHaveLength(2);
    expectNoMove();
    await change(first, bench("api", 2));
    expect(cards()).toHaveLength(1);
    expectNoMove();
  });

  it("keeps the focus on the title bar of a card that comes to the top", async () => {
    const second = bench("api", 2, wait("b", 4, "hook"));
    const { change } = await showPile(["web", 1, wait("a", 9, "hook")], ["api", 2, wait("b", 4)]);
    act(() => titleBar(/^api/).focus());
    await change(bench("web", 1), second);
    expect(await activeTab("api Bench 2")).toHaveAccessibleName("Shell b");
    expect(titleBar(/^api/)).toHaveFocus();
  });

  it("MBI-TC-036 has no axe findings", async () => {
    await showPile(["web", 1, wait("a", 9, "hook")], ["api", 1, wait("c", 1)]);
    await activeTab("My Project Bench 1");
    // The age on a title bar can change during the scan.
    expectNoAxeFindings(await act(() => axe(document.body)));
  });

  it("MBI-TC-036 gives Tab Show benches and each title bar before the live bench", async () => {
    const user = userEvent.setup();
    await showPile(
      ["web", 1, wait("a", 9, "hook")],
      ["web", 2, wait("b", 5, "hook")],
      ["api", 1, wait("c", 1, "hook")],
    );
    await activeTab("My Project Bench 1");
    await user.tab();
    expect(screen.getByRole("button", { name: "Show benches" })).toHaveFocus();
    for (const name of [/^My Project Bench 1/, /^My Project Bench 2/, /^api Bench 1/]) {
      await user.tab();
      expect(titleBar(name)).toHaveFocus();
    }
    await user.tab();
    expect(live("My Project Bench 1")).toContainElement(document.activeElement as HTMLElement);
  });

  describe("Show benches", () => {
    const page = (
      <RegisterProjectModalProvider>
        <ProjectSidebar />
        {pile}
      </RegisterProjectModalProvider>
    );
    const badge = (count: number) =>
      screen.getByRole("button", { name: `Needs a response: ${count}` });
    /** Hide the pile, and wait until it no longer has its top card. */
    const hide = async (user: UserEvent) => {
      await user.click(screen.getByRole("button", { name: "Show benches" }));
      await passTime(LEAVE_MS);
    };
    const [first, second, third] = [
      bench("web", 1, wait("a", 9, "hook")),
      bench("api", 2, wait("b", 5, "hook")),
      bench("web", 3, wait("c", 1, "hook")),
    ];
    const inPile = () =>
      within(screen.getByRole("list", { name: "Benches that need a response" }))
        .getAllByRole("button", { name: /signalled/ })
        .map((bar) => /Bench \d/.exec(bar.textContent)?.[0]);

    it("MBI-TC-034 hides the pile behind a sidebar badge, which brings it back in the same order", async () => {
      const user = useFakeClockUser();
      const { change } = await renderPile(page, first, second, bench("web", 3));
      await user.click(await screen.findByRole("button", { name: /^api Bench 2/ }));
      expect(inPile()).toEqual(["Bench 2", "Bench 1"]);

      await hide(user);
      expect(isDashboard()).toBe(true);
      expect(badge(2)).toHaveTextContent("2");

      await change(first, second, third);
      expect(isDashboard()).toBe(true);
      expect(badge(3)).toHaveTextContent("3");

      await user.click(badge(3));
      expect(isDashboard()).toBe(false);
      expect(inPile()).toEqual(["Bench 2", "Bench 1", "Bench 3"]);
      await waitFor(() => expect(terminal("b")).toHaveFocus());
    });

    it("keeps its badge until a request of the dashboard ends and the pile shows", async () => {
      const user = useFakeClockUser();
      const { queryClient } = await renderPile(page, first, second);
      await screen.findByRole("list", { name: "Benches that need a response" });
      await hide(user);
      const end = startRequest(queryClient);
      await user.click(badge(2));
      await passTime(1_000);
      expect(isDashboard()).toBe(true);
      expect(badge(2)).toBeInTheDocument();

      await end();
      await waitFor(() => expect(inPile()).toEqual(["Bench 1", "Bench 2"]));
      expect(screen.queryByRole("button", { name: /^Needs a response/ })).not.toBeInTheDocument();
      await waitFor(() => expect(terminal("a")).toHaveFocus());
    });

    it("puts the longest wait on top when the bench that was there waits no more", async () => {
      const user = useFakeClockUser();
      const { change } = await renderPile(page, first, second, third);
      await screen.findByRole("list", { name: "Benches that need a response" });
      await hide(user);
      await change(bench("web", 1), second, third);
      await user.click(badge(2));
      await waitFor(() => expect(inPile()).toEqual(["Bench 2", "Bench 3"]));
    });

    it("stays hidden when a bench begins to wait after all the others got their answer", async () => {
      const user = useFakeClockUser();
      const { change } = await renderPile(page, first, second);
      await screen.findByRole("list", { name: "Benches that need a response" });
      await hide(user);
      await change(bench("web", 1), bench("api", 2));
      expect(screen.queryByRole("button", { name: /^Needs a response/ })).not.toBeInTheDocument();
      await change(first, bench("api", 2));
      expect(badge(1)).toBeInTheDocument();
      expect(isDashboard()).toBe(true);
    });

    it("comes back with no change of the focus when the user moved on in the meantime", async () => {
      const user = useFakeClockUser();
      await renderPile(page, first, second);
      await screen.findByRole("list", { name: "Benches that need a response" });
      await hide(user);
      const dialog = await openDialog();
      await user.click(badge(2));
      const projects = screen.getByRole("button", { name: "Projects" });
      act(() => projects.focus());
      dialog.remove();
      await waitFor(() => expect(isDashboard()).toBe(false));
      await activeTab("My Project Bench 1");
      expect(projects).toHaveFocus();
    });
  });

  // What a scroll area does before its rows are there is in e2e, in pile-scroll.spec.ts. Here the
  // whole area is not on the page yet.
  describe("a list of the dashboard that loads again after Show benches", () => {
    let hasRows: boolean;
    let listPage: number;
    let load: () => void;
    let navigate: NavigateFunction;
    function List() {
      const [isLoaded, setIsLoaded] = useState(hasRows);
      const to = useNavigate();
      useEffect(() => {
        load = () => setIsLoaded(true);
        navigate = to;
      }, [to]);
      return isLoaded ? <ul aria-label="Cuts" data-scroll-key={listPage} /> : null;
    }
    const list = () => screen.getByRole("list", { name: "Cuts" });
    const showBenches = async () =>
      userEvent.click(await screen.findByRole("button", { name: "Show benches" }));

    beforeEach(async () => {
      hasRows = true;
      listPage = 2;
      const page = (
        <NeedsResponsePile>
          <List />
        </NeedsResponsePile>
      );
      const { change } = await renderPile(page, bench("web", 1));
      list().scrollTop = 40;
      await change(bench("web", 1, wait("a", 5, "hook")));
      hasRows = false;
      await showBenches();
    });

    it("gets its position also when the pile came back before the list", async () => {
      act(bringBack);
      await showBenches();
      act(load);
      await waitFor(() => expect(list().scrollTop).toBe(40));
    });

    it.each([
      { act: "press", by: () => userEvent.click(document.body) },
      { act: "key", by: () => userEvent.keyboard("{PageDown}") },
    ])("gets no position after a $act of the user", async ({ by }) => {
      await by();
      act(load);
      await nextFrame();
      expect(list().scrollTop).toBe(0);
    });

    it("gets no position when it shows another page of its rows", async () => {
      listPage = 1;
      act(load);
      await nextFrame();
      expect(list().scrollTop).toBe(0);
    });

    it("gets no position on another page of the app", async () => {
      await act(async () => navigate("/other"));
      act(load);
      await nextFrame();
      expect(list().scrollTop).toBe(0);
    });
  });

  it("dismisses the inferred waits of a card, and offers that on no signalled one", async () => {
    const user = userEvent.setup();
    server.answer(`DELETE ${NOTIFICATION}`, []);
    await showPile(
      ["web", 1, wait("a", 9, "hook")],
      ["web", 2, wait("b", 5, "hook"), wait("c", 4, "quiescence"), wait("d", 3)],
    );
    const dismiss = screen.getByRole("button", { name: /^Dismiss/ });
    expect(dismiss).toHaveAccessibleName("Dismiss My Project Bench 2");
    await user.click(dismiss);
    await waitFor(() => expect(server.requests(`DELETE ${NOTIFICATION}`)).toHaveLength(2));
    expect(
      server.requests(`DELETE ${NOTIFICATION}`).map(({ path }) => path.split("/").at(-1)),
    ).toEqual(["wait-c", "wait-d"]);
    expect(live("My Project Bench 1")).toBeVisible();
  });

  it("stays while a dialog is open, on one and the same terminal, and leaves when it closes", async () => {
    const { change } = await showPile(["web", 1, wait("a", 9, "hook")]);
    await activeTab("My Project Bench 1");
    const input = terminal("a");
    const dialog = await openDialog();
    useFakeClock();
    await change(bench("web", 1));
    await passTime(TYPING_HOLD_MS);
    expect(terminal("a")).toBe(input);
    dialog.remove();
    await passTime(LEAVE_MS);
    await passTime(LEAVE_MS);
    expect(isDashboard()).toBe(true);
  });

  it("stays while a request of the card runs, so that the card shows its result", async () => {
    const { queryClient, change } = await showPile(["web", 1, wait("a", 9, "hook")]);
    await activeTab("My Project Bench 1");
    useFakeClock();
    const end = startRequest(queryClient);
    await change(bench("web", 1));
    await passTime(TYPING_HOLD_MS);
    expect(live("My Project Bench 1")).toBeVisible();

    await end();
    await passTime(LEAVE_MS);
    await passTime(LEAVE_MS);
    expect(isDashboard()).toBe(true);
  });

  it.each([
    { what: "Show benches", name: "Show benches" },
    { what: "a press on a lower card", name: /^api Bench 2/ },
  ])("shows the answer to Clear after $what while the request runs", async ({ name }) => {
    const user = userEvent.setup();
    await showPile(["web", 1, wait("a", 9, "hook")], ["api", 2, wait("b", 4, "hook")]);
    const { release } = server.hold("DELETE /projects/:projectId/benches/:benchId");
    await user.click(await screen.findByRole("button", { name: /^Clear/ }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Clear" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    const control = screen.getByRole("button", { name });
    await user.click(control);
    release(
      refusal(409, {
        error: "dirty",
        code: "bench-dirty",
        reasons: [{ kind: "stash", location: "workspace", detail: "2 stashes" }],
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: /uncommitted work detected/i });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(control).not.toHaveAttribute("aria-disabled"));
    await user.click(control);
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "My Project Bench 1" })).not.toBeInTheDocument(),
    );
  });

  describe("after the first key of an answer", () => {
    /** Type the first key of an answer in the top card, which ends its wait. Then the benches are `next`. */
    async function answer(user: UserEvent, ...next: ReturnType<typeof bench>[]) {
      const { change } = await showPile(["web", 1, wait("a", 9, "hook")]);
      await activeTab("My Project Bench 1");
      await user.click(terminal("a"));
      await user.keyboard("y");
      await change(...next);
    }

    it("starts the time of the hold again at each key", async () => {
      const user = useFakeClockUser();
      await answer(user, bench("web", 1));
      const input = terminal("a");
      await passTime(TYPING_HOLD_MS - 100);
      await user.keyboard("e");
      // A card whose hold is over needs LEAVE_MS of its own to go.
      await passTime(TYPING_HOLD_MS - LEAVE_MS - 100);
      await passTime(LEAVE_MS);
      expect(input).toHaveFocus();
      expect(typed.get("a")).toBe("ye");
      await passTime(100);
      await passTime(LEAVE_MS);
      expect(isDashboard()).toBe(true);
    });

    it("leaves when no key came for the time of the hold, and the next one comes up", async () => {
      const next = bench("api", 2, wait("c", 1, "hook"));
      await answer(useFakeClockUser(), bench("web", 1), next);
      await passTime(TYPING_HOLD_MS);
      await passTime(LEAVE_MS);
      expect(live("api Bench 2")).toBeVisible();
      expect(document.body).toHaveFocus();
    });

    it("offers no Dismiss for a wait that is over", async () => {
      const user = useFakeClockUser();
      const { change } = await showPile(["web", 1, wait("a", 9)]);
      expect(screen.getByRole("button", { name: /^Dismiss/ })).toBeVisible();
      await activeTab("My Project Bench 1");
      await user.click(terminal("a"));
      await user.keyboard("y");
      await change(bench("web", 1));
      expect(live("My Project Bench 1")).toBeVisible();
      expect(screen.queryByRole("button", { name: /^Dismiss/ })).not.toBeInTheDocument();
    });

    it("leaves at once when the focus leaves it", async () => {
      const user = useFakeClockUser();
      await answer(user, bench("web", 1));
      await passTime(LEAVE_MS * 2);
      expect(live("My Project Bench 1")).toBeVisible();
      await user.click(document.body);
      await passTime(LEAVE_MS + 10);
      expect(isDashboard()).toBe(true);
    });

    it("keeps the terminal in use when another one of the bench still waits", async () => {
      await answer(useFakeClockUser(), bench("web", 1, wait("b", 5, "hook")));
      expect(await activeTab("My Project Bench 1")).toHaveAccessibleName("Shell a");
      await passTime(TYPING_HOLD_MS);
      expect(await activeTab("My Project Bench 1")).toHaveAccessibleName("Shell b");
    });
  });

  describe("when the first card comes", () => {
    const first = bench("web", 1, wait("a", 5, "hook"));

    it("waits while the focus is in a text field, and shows when it leaves", async () => {
      const user = userEvent.setup();
      const { change } = await renderPile(pile, bench("web", 1));
      await user.type(screen.getByRole("textbox", { name: "Filter" }), "abc");
      await change(first);
      await screen.findByDisplayValue("abc");
      expect(cards()).toEqual([]);
      act(() => screen.getByRole("textbox", { name: "Filter" }).blur());
      await waitFor(() => expect(cards()).toHaveLength(1));
    });

    it("waits while a dialog is open, and shows when it closes", async () => {
      const { change } = await renderPile(pile, bench("web", 1));
      const dialog = await openDialog();
      await change(first);
      expect(cards()).toEqual([]);
      dialog.remove();
      await waitFor(() => expect(cards()).toHaveLength(1));
    });

    it("waits for a request of the dashboard, and for the dialog that shows its result", async () => {
      const user = userEvent.setup();
      let refuse: (reason: Error) => void = () => undefined;
      function Clear() {
        const { mutate, isError } = useMutation({
          mutationFn: () => new Promise((_, reject) => (refuse = reject)),
        });
        return (
          <>
            <button onClick={() => mutate()}>Clear</button>
            {isError && createPortal(<div role="dialog">Clear anyway?</div>, document.body)}
          </>
        );
      }
      const page = (
        <NeedsResponsePile>
          <Clear />
        </NeedsResponsePile>
      );
      const { change } = await renderPile(page, bench("web", 1));
      await user.click(screen.getByRole("button", { name: "Clear" }));
      await change(first);
      expect(cards()).toEqual([]);
      useFakeClock();
      refuse(new Error("Uncommitted work"));
      await passTime(1_000);
      expect(screen.getByRole("dialog")).toHaveTextContent("Clear anyway?");
      expect(cards()).toEqual([]);
    });

    it("waits while the dashboard holds it", async () => {
      const page = <NeedsResponsePile isHeld>{dashboard}</NeedsResponsePile>;
      await renderPile(page, first);
      expect(isDashboard()).toBe(true);
      expect(cards()).toEqual([]);
    });

    it("does not wait for a button that has the focus", async () => {
      const { change } = await renderPile(pile, bench("web", 1));
      act(() => screen.getByRole("button", { name: "A button" }).focus());
      await change(first);
      expect(cards()).toHaveLength(1);
    });
  });

  it.each([
    { where: "in the window of a bench", windowKey: "bench:web:1", isOff: false },
    { where: "when it is off", windowKey: "main", isOff: true },
  ])("shows the dashboard $where", async ({ windowKey, isOff }) => {
    vi.stubGlobal("roubo", { windowKey });
    const page = <NeedsResponsePile isOff={isOff}>{dashboard}</NeedsResponsePile>;
    await renderPile(page, bench("web", 1, wait("a", 5, "hook")));
    expect(isDashboard()).toBe(true);
    expect(cards()).toEqual([]);
  });
});
