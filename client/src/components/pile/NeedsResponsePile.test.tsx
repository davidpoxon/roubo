import { beforeEach, describe, expect, it } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "vitest-axe";
import type { Bench, BenchNotification, NotificationOrigin } from "@roubo/shared";
import { expectNoAxeFindings } from "../../test/axe";
import { server } from "../../test/fake-server";
import { makeBench, makeProject } from "../../test/projects";
import { makeQueryClient, renderWithProviders } from "../../test/renderWithProviders";
import NeedsResponsePile from "./NeedsResponsePile";
import { usePile } from "./pile-selector";

const NOTIFICATION = "/projects/:projectId/benches/:benchId/notifications/:notificationId";

/** A terminal that began to wait `minutes` ago. With no origin, the record is an old one. */
function wait(sessionId: string, minutes: number, origin?: NotificationOrigin): BenchNotification {
  return {
    id: `wait-${sessionId}`,
    type: origin === "hook" ? "agent-waiting" : "terminal-waiting",
    priority: "action-needed",
    sourceSessionId: sessionId,
    createdAt: new Date(Date.now() - minutes * 60_000 - 5_000).toISOString(),
    metadata: { label: `Shell ${sessionId} - Web #1`, ...(origin && { origin }) },
  };
}

const bench = (projectId: string, id: number, ...notifications: BenchNotification[]): Bench =>
  makeBench({ projectId, id, notifications });

function Pile() {
  return (
    <NeedsResponsePile
      cards={usePile()}
      renderBench={({ key }) => <button type="button">{`Live view of ${key}`}</button>}
    />
  );
}

/** Show the pile, and give a function that changes the benches as a frame of the server does. */
async function renderPile(...benches: Bench[]) {
  const queryClient = makeQueryClient();
  server.answer("GET /benches", benches);
  renderWithProviders(<Pile />, { queryClient });
  await screen.findByRole("list", { name: "Benches that need a response" });
  return (...next: Bench[]) => queryClient.setQueryData(["benches"], next);
}

const cards = () => screen.queryAllByRole("listitem").map((card) => card.textContent);
const live = () => screen.getByRole("button", { name: /^Live view/ }).textContent;
const titleBar = (name: RegExp) => screen.getByRole("button", { name });

beforeEach(() => {
  // A project with no config, such as one whose folder is gone, has only its id.
  server.answer("GET /projects", [
    makeProject({ id: "web" }),
    makeProject({ id: "api", config: undefined }),
  ]);
  server.hold("GET /projects/:projectId/benches/:benchId/terminals");
});

describe("NeedsResponsePile", () => {
  it("names the project, the bench, the terminal, the origin and the age on a title bar", async () => {
    await renderPile(
      bench("web", 1, wait("a", 9, "hook")),
      bench("api", 2, wait("b", 4, "quiescence")),
    );
    expect(titleBar(/^api/)).toHaveAccessibleName("api Bench 2 Shell b · inferred 4m 5s");
    expect(cards()[0]).toMatch(/^My Project Bench 1 Shell a · signalled 9m 5s/);
  });

  it("raises a lower card with a click, and with Enter", async () => {
    const user = userEvent.setup();
    await renderPile(
      bench("web", 1, wait("a", 9, "hook")),
      bench("web", 2, wait("b", 5, "hook")),
      bench("api", 1, wait("c", 1, "hook")),
    );
    expect(live()).toBe("Live view of web:1");

    await user.click(titleBar(/^api Bench 1/));
    expect(live()).toBe("Live view of api:1");

    act(() => titleBar(/^My Project Bench 2/).focus());
    await user.keyboard("{Enter}");
    expect(live()).toBe("Live view of web:2");
  });

  it("keeps the card on top when another bench has waited longer, and puts that one on top after it", async () => {
    const [first, second] = [bench("web", 1, wait("a", 5)), bench("web", 2, wait("b", 9))];
    const change = await renderPile(first);
    change(first, second);
    await waitFor(() => expect(cards()).toHaveLength(2));
    expect(live()).toBe("Live view of web:1");

    change(second);
    await waitFor(() => expect(live()).toBe("Live view of web:2"));
    change();
    await waitFor(() => expect(cards()).toEqual([]));
  });

  it("MBI-TC-032 keeps one card for a bench with two waiting terminals until both resume", async () => {
    const change = await renderPile(bench("web", 1, wait("a", 9, "hook"), wait("b", 5, "hook")));
    expect(cards()).toEqual([expect.stringMatching(/Shell a · signalled, Shell b · signalled/)]);

    change(bench("web", 1, wait("b", 5, "hook")));
    await waitFor(() => expect(cards()).toEqual([expect.not.stringContaining("Shell a")]));
    expect(cards()).toEqual([expect.stringContaining("Shell b · signalled")]);

    change(bench("web", 1));
    await waitFor(() => expect(cards()).toEqual([]));
  });

  it("dismisses the inferred waits of a card, and offers that on no signalled one", async () => {
    const user = userEvent.setup();
    server.answer(`DELETE ${NOTIFICATION}`, []);
    await renderPile(
      bench("web", 1, wait("a", 9, "hook")),
      bench("web", 2, wait("b", 5, "hook"), wait("c", 4, "quiescence"), wait("d", 3)),
    );
    const dismiss = screen.getAllByRole("button", { name: /^Dismiss/ });
    expect(dismiss.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Dismiss My Project Bench 2",
    ]);
    await user.click(dismiss[0]);
    await waitFor(() => expect(server.requests(`DELETE ${NOTIFICATION}`)).toHaveLength(2));
    expect(
      server.requests(`DELETE ${NOTIFICATION}`).map(({ path }) => path.split("/").at(-1)),
    ).toEqual(["wait-c", "wait-d"]);
    expect(live()).toBe("Live view of web:1");
  });

  it("has no axe findings, and Tab reaches each title bar in order", async () => {
    const user = userEvent.setup();
    await renderPile(
      bench("web", 1, wait("a", 9, "hook")),
      bench("web", 2, wait("b", 5, "hook")),
      bench("api", 1, wait("c", 1, "hook")),
    );
    const pile = screen.getByRole("list");
    expectNoAxeFindings(await axe(pile));
    for (const name of [/^Live view/, /^My Project Bench 2/, /^api Bench 1/]) {
      await user.tab();
      expect(within(pile).getByRole("button", { name })).toHaveFocus();
    }
  });
});
