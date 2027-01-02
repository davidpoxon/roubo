// The cut list of a project after something else took its place: the pile of waiting benches, or
// the settings of the project. The dashboard, the cut list and the pile are the real ones, over
// the server of the pile tests. The bench in the top card is not, because it takes the most time
// and has its own tests (pile/NeedsResponsePile.test.tsx).
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { Link, Navigate, Route, Routes } from "react-router";
import { makeIssue } from "../../../shared/test/issues";
import { refusal, server } from "../test/fake-server";
import { makeIntegration } from "../test/integration";
import { givePileServer, renderPile, wait, waitingBench, settle } from "../test/pile";
import { makeProject } from "../test/projects";
import BenchDashboard from "./BenchDashboard";
import BenchesTab from "./BenchesTab";
import { RegisterProjectModalProvider } from "./RegisterProjectModalProvider";
import { endReturn } from "./pile/usePileVisibility";

vi.mock("./BenchDetail", () => ({ default: () => <p>The live bench</p> }));

const quiet = waitingBench("web", 1);
const waiting = waitingBench("web", 1, wait("a", 5, "hook"));

function giveServer() {
  givePileServer();
  server.answer("GET /projects", [makeProject({ id: "web" }), makeProject({ id: "other" })]);
  server.answer("GET /projects/:projectId/benches", [quiet]);
  server.answer("GET /projects/:projectId/integration", makeIntegration());
  server.answer("GET /projects/:projectId/integration/filter-facets", [
    { id: "type", label: "Type", type: "enum" },
  ]);
  server.answer("GET /projects/:projectId/issues/sort-fields", [
    { id: "title", label: "Title", defaultDir: "desc" },
  ]);
  // Two pages, whose one issue names the page and the sort that the client asked for.
  server.answer("GET /projects/:projectId/issues", ({ query }) => {
    const page = query.get("cursor") ?? "first";
    const title = `${page} page, by ${query.get("sortBy") ?? "key"}`;
    return {
      items: [makeIssue({ externalId: `${page}-1`, title, issueType: "Bug" })],
      nextCursor: page === "first" ? "second" : null,
    };
  });
}

// The first page and the first list of options take much longer than the later ones, and no test
// is to pay for that (docs/testing.md, the time budget). The answers here are for this page only:
// each test starts with none, and gets its own from the beforeEach below.
beforeAll(async () => {
  giveServer();
  const { user } = await openBenchesPage();
  await choose(user, "Sort cut list", "Title");
  cleanup();
});
beforeEach(giveServer);
afterEach(() => {
  act(endReturn);
  vi.unstubAllGlobals();
});

async function openBenchesPage() {
  const page = await renderPile(
    <RegisterProjectModalProvider>
      <Link to="/projects/web">Go to web</Link>
      <Link to="/projects/other">Go to other</Link>
      <Routes>
        <Route path="/" element={<Navigate to="/projects/web" />} />
        <Route path="/projects/:projectId" element={<BenchDashboard />}>
          <Route index element={<BenchesTab />} />
          <Route path="settings" element={<p>The settings</p>} />
        </Route>
      </Routes>
    </RegisterProjectModalProvider>,
    quiet,
  );
  await screen.findByText("first page, by key");
  const user = userEvent.setup();
  return {
    user,
    ...page,
    /** The pile takes the place of the page, and Show benches gives the page back. */
    showAndHidePile: async () => {
      await settle();
      await page.change(waiting);
      const showBenches = await screen.findByRole("button", { name: "Show benches" });
      expect(screen.queryByText("Cut List")).not.toBeInTheDocument();
      await user.click(showBenches);
      expect(await screen.findByText("Cut List")).toBeInTheDocument();
    },
    /** The settings take the place of the cut list too, in less time than the pile. */
    goToSettingsAndBack: async () => {
      await goToSettings(user);
      await user.click(screen.getByRole("link", { name: "Benches" }));
    },
  };
}

async function choose(user: UserEvent, control: string, option: string) {
  await user.click(screen.getByRole("button", { name: control }));
  await user.click(await screen.findByRole("option", { name: option }));
  // The list stays open after a choice, and Escape would clear the choice.
  await user.click(document.body);
}
const nextPage = (user: UserEvent) => user.click(screen.getByRole("button", { name: "Next page" }));
async function goToSettings(user: UserEvent) {
  await user.click(screen.getByRole("link", { name: "Settings" }));
  await screen.findByText("The settings");
  expect(screen.queryByText("Cut List")).not.toBeInTheDocument();
}
async function collapseBugs(user: UserEvent) {
  await choose(user, "Group cut list", "Type");
  await user.click(await screen.findByRole("button", { name: /^Bug/ }));
  expect(screen.queryByText("first page, by key")).not.toBeInTheDocument();
}

describe("the cut list after something else took its place", () => {
  it("is on the same page with the same sort after the pile", async () => {
    const { user, showAndHidePile } = await openBenchesPage();
    await choose(user, "Sort cut list", "Title");
    await screen.findByText("first page, by title");
    await nextPage(user);
    await screen.findByText("second page, by title");

    await showAndHidePile();
    expect(await screen.findByText("second page, by title")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Sort cut list by Title, descending" }),
    ).toBeInTheDocument();
  });

  it("keeps its collapsed groups after the pile", async () => {
    const { user, showAndHidePile } = await openBenchesPage();
    await collapseBugs(user);

    await showAndHidePile();
    expect(await screen.findByRole("button", { name: /^Bug/ })).toBeInTheDocument();
    expect(screen.queryByText("first page, by key")).not.toBeInTheDocument();
  });

  it("expands its groups when the user goes to another project", async () => {
    const { user } = await openBenchesPage();
    await collapseBugs(user);

    await user.click(screen.getByRole("link", { name: "Go to other" }));
    await screen.findByText("first page, by key");
    await user.click(screen.getByRole("link", { name: "Go to web" }));
    expect(await screen.findByRole("button", { name: /^Bug/ })).toBeInTheDocument();
    expect(screen.getByText("first page, by key")).toBeInTheDocument();
  });

  it("goes to the previous page with the same sort from the page that it kept", async () => {
    const { user, goToSettingsAndBack } = await openBenchesPage();
    await choose(user, "Sort cut list", "Title");
    await screen.findByText("first page, by title");
    await nextPage(user);
    await screen.findByText("second page, by title");

    await goToSettingsAndBack();
    expect(await screen.findByText("second page, by title")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Previous page" }));
    expect(await screen.findByText("first page, by title")).toBeInTheDocument();
  });

  it("is on the first page when the user changed the sort on the second one", async () => {
    const { user, goToSettingsAndBack } = await openBenchesPage();
    await nextPage(user);
    await screen.findByText("second page, by key");
    await choose(user, "Sort cut list", "Title");
    await screen.findByText("first page, by title");

    await goToSettingsAndBack();
    expect(await screen.findByText("first page, by title")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous page" })).toBeDisabled();
  });

  it("is on the first page with the same sort when the user changed the grouping on the second one", async () => {
    const { user, goToSettingsAndBack } = await openBenchesPage();
    await choose(user, "Sort cut list", "Title");
    await screen.findByText("first page, by title");
    await nextPage(user);
    await screen.findByText("second page, by title");
    await choose(user, "Group cut list", "Type");
    await screen.findByText("first page, by title");

    await goToSettingsAndBack();
    expect(await screen.findByText("first page, by title")).toBeInTheDocument();
  });

  it("leaves a page that does not load any more, and keeps the sort", async () => {
    const { user, queryClient, goToSettingsAndBack } = await openBenchesPage();
    await choose(user, "Sort cut list", "Title");
    await screen.findByText("first page, by title");
    await nextPage(user);
    await screen.findByText("second page, by title");
    server.answer("GET /projects/:projectId/issues", ({ query }) =>
      query.has("cursor")
        ? refusal(502, { error: "The tracker does not answer" })
        : { items: [makeIssue({ externalId: "1", title: "the way out" })], nextCursor: "second" },
    );
    await act(() => queryClient.invalidateQueries({ queryKey: ["issues"] }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Previous page" })).not.toBeInTheDocument(),
    );

    await goToSettingsAndBack();
    expect(await screen.findByText("the way out")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Sort cut list by Title, descending" }),
    ).toBeInTheDocument();
  });

  it("starts at the first page with no sort when the integration changes while the list shows", async () => {
    const { user, queryClient } = await openBenchesPage();
    await choose(user, "Sort cut list", "Title");
    await screen.findByText("first page, by title");
    await nextPage(user);
    await screen.findByText("second page, by title");
    act(() =>
      queryClient.setQueryData(
        ["project-integration", "web"],
        makeIntegration({ effective: { plugin: "ghe" } }),
      ),
    );
    expect(await screen.findByText("first page, by key")).toBeInTheDocument();
  });

  it("starts at the first page with no sort when the project got another integration", async () => {
    const { user, queryClient } = await openBenchesPage();
    await choose(user, "Sort cut list", "Title");
    await screen.findByText("first page, by title");
    await nextPage(user);
    await screen.findByText("second page, by title");

    await goToSettings(user);
    act(() =>
      queryClient.setQueryData(
        ["project-integration", "web"],
        makeIntegration({ effective: { plugin: "ghe" } }),
      ),
    );
    await user.click(screen.getByRole("link", { name: "Benches" }));
    expect(await screen.findByText("first page, by key")).toBeInTheDocument();
  });
});
