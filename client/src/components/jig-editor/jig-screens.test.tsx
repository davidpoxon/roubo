import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import {
  GLOBAL_DEFAULT_JIG_ID,
  type JigCreateRequest,
  type JigDetail,
  type JigReference,
  type JigUpdateRequest,
} from "@roubo/shared";
import { refusal, server } from "../../test/fake-server";
import { pasteInto } from "../../test/fields";
import { makeProject } from "../../test/projects";
import { renderWithProviders } from "../../test/renderWithProviders";
import ProjectSettings from "../ProjectSettings";
import ProjectSettingsTab from "../ProjectSettingsTab";
import ToastProvider from "../ToastProvider";
import JigEditor from "./JigEditor";

// The two lists of jigs and the editor, from the click to the list that the user
// comes back to. The server keeps its jigs in memory, so a list that is not read
// again after a change shows the old jigs and fails the test.

// CodeMirror needs a layout, which jsdom does not have.
vi.mock("./JigMarkdownEditor", () => ({
  default: ({ value, onChange }: { value: string; onChange: (text: string) => void }) => (
    <textarea
      aria-label="Jig markdown content"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));

interface Screens {
  list: "app" | "project";
  settings: string;
  source: JigDetail["source"];
  back: string;
  use: JigReference;
  place: string;
}

const APP: Screens = {
  list: "app",
  settings: "/settings#jigs",
  source: "app",
  back: "Settings",
  use: { type: "app-default" },
  place: "Set as the app-level default jig in Settings.",
};
const PROJECT: Screens = {
  list: "project",
  settings: "/projects/shop/settings",
  source: "project",
  back: "Project settings",
  use: { type: "project-default", projectId: "shop", projectName: "Shop" },
  place: 'Default jig for "Shop".',
};

const ROUTES = {
  app: {
    list: "GET /jigs",
    create: "POST /jigs",
    read: "GET /jigs/:jigId",
    change: "PUT /jigs/:jigId",
    remove: "DELETE /jigs/:jigId",
  },
  project: {
    list: "GET /projects/:projectId/jigs",
    create: "POST /projects/:projectId/jigs",
    read: "GET /projects/:projectId/jigs/:jigId",
    change: "PUT /projects/:projectId/jigs/:jigId",
    remove: "DELETE /projects/:projectId/jigs/:jigId",
  },
} as const;

// What the other parts of the settings pages read. They are not under test, and
// stay loading.
const OTHER_READS = [
  "GET /settings",
  "GET /agents",
  "GET /agents/presets",
  "GET /projects/:projectId/agents",
  "GET /projects/:projectId/benches",
  "GET /projects/:projectId/integration",
  "GET /projects/:projectId/issue-types",
  "GET /projects/:projectId/jigs/default",
  "GET /projects/:projectId/jigs/issue-type-mappings",
  "GET /projects/:projectId/permissions",
  "GET /projects/:projectId/permissions/capabilities",
  "GET /projects/:projectId/settings",
] as const;

let jigs: JigDetail[];

function makeJig(name: string, source: JigDetail["source"], content = "Fix the bug."): JigDetail {
  return {
    id: name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/-$/, ""),
    name,
    description: `What ${name} does`,
    icon: "bug",
    source,
    content,
    sizeBytes: content.length,
    approxTokens: 3,
  };
}

/** The list has the built-in jig first, and no text of a jig. */
function listJigs() {
  const builtIn = { ...makeJig("Default", "app"), id: GLOBAL_DEFAULT_JIG_ID };
  return [builtIn, ...jigs].map(({ content: _content, sizeBytes: _size, ...meta }) => meta);
}

function serveJigs({ list, source }: Screens) {
  const routes = ROUTES[list];
  const answerFor = (id: string, answer: (jig: JigDetail) => JigDetail) => {
    const jig = jigs.find((one) => one.id === id);
    return jig ? answer(jig) : refusal(404, { error: "Jig not found" });
  };
  // An app route has no project. The server knows one project only.
  const isUnknown = ({ projectId = "shop" }: Record<string, string>) => projectId !== "shop";
  const noProject = refusal(404, { error: "Project not found" });
  server.answer(routes.list, ({ params }) => (isUnknown(params) ? noProject : listJigs()));
  server.answer(routes.read, ({ params }) =>
    isUnknown(params) ? noProject : answerFor(params.jigId, (jig) => jig),
  );
  server.answer(routes.create, ({ params, body }) => {
    if (isUnknown(params)) return noProject;
    const request = body as JigCreateRequest;
    const created = { ...makeJig(request.name, source), ...request };
    jigs = [...jigs, created];
    return created;
  });
  server.answer(routes.change, ({ params, body }) => {
    if (isUnknown(params)) return noProject;
    return answerFor(params.jigId, (jig) => {
      const { agentPluginId, ...texts } = body as JigUpdateRequest;
      const changed = { ...jig, ...texts, agentPluginId: agentPluginId ?? undefined };
      jigs = jigs.map((one) => (one === jig ? changed : one));
      return changed;
    });
  });
  server.answer(routes.remove, ({ params }) => {
    if (isUnknown(params)) return noProject;
    jigs = jigs.filter((jig) => jig.id !== params.jigId);
  });
  server.answer("GET /projects", [makeProject({ id: "shop" })]);
  for (const route of OTHER_READS) server.hold(route);
}

function openSettings(path: string) {
  const router = createMemoryRouter(
    [
      { path: "/settings", element: <ProjectSettings /> },
      { path: "/jigs/new", element: <JigEditor mode="create" scope="global" /> },
      { path: "/jigs/edit/:jigId", element: <JigEditor mode="edit" scope="global" /> },
      { path: "/projects/:projectId/settings/*", element: <ProjectSettingsTab /> },
      {
        path: "/projects/:projectId/jigs/new",
        element: <JigEditor mode="create" scope="project" />,
      },
      {
        path: "/projects/:projectId/jigs/edit/:jigId",
        element: <JigEditor mode="edit" scope="project" />,
      },
    ],
    { initialEntries: [path] },
  );
  renderWithProviders(
    <ToastProvider>
      <RouterProvider router={router} />
    </ToastProvider>,
  );
}

// The editor goes back to the settings page, and the app's one opens on its
// first tab.
async function openList(user: UserEvent, { list }: Screens) {
  if (list === "app") await user.click(await screen.findByRole("tab", { name: "Jigs" }));
}

describe.each([APP, PROJECT])("the jigs of the $list settings", (screens) => {
  const { list, settings, source, back, use, place } = screens;

  beforeEach(() => {
    jigs = [makeJig("Bug fix", source)];
    serveJigs(screens);
  });

  it("takes a deleted jig out of the list", async () => {
    jigs = [makeJig("Bug fix", source), makeJig("Review", source)];
    const user = userEvent.setup();
    openSettings(settings);
    await user.click(await screen.findByRole("button", { name: "Delete Bug fix" }));
    await user.click(await screen.findByRole("button", { name: "Delete" }));

    expect(await screen.findByText("Jig deleted.")).toBeInTheDocument();
    // An open dialog hides the page behind it, so the list shows a link again
    // once the dialog is closed.
    expect(await screen.findByRole("link", { name: "Edit Review" })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: "Edit Bug fix" })).not.toBeInTheDocument(),
    );
  });

  it("lists a jig that the user created", async () => {
    const user = userEvent.setup();
    openSettings(settings);
    await screen.findByRole("link", { name: "Edit Bug fix" });
    await user.click(screen.getByRole("link", { name: "New jig" }));

    await pasteInto(user, screen.getByRole("textbox", { name: "Jig name" }), "Review");
    await pasteInto(user, screen.getByRole("textbox", { name: "Jig description" }), "Read it");
    await pasteInto(user, screen.getByRole("textbox", { name: "Jig markdown content" }), "Look.");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText("Jig saved.")).toBeInTheDocument();
    await openList(user, screens);
    expect(await screen.findByRole("link", { name: "Edit Review" })).toBeInTheDocument();
    expect(screen.getByText("Read it")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Edit Bug fix" })).toBeInTheDocument();
  });

  it("shows the new name and text of a jig that the user changed", async () => {
    const user = userEvent.setup();
    openSettings(settings);
    await user.click(await screen.findByRole("link", { name: "Edit Bug fix" }));
    const name = await screen.findByRole("textbox", { name: "Jig name" });
    await pasteInto(user, name, "es");
    await pasteInto(
      user,
      screen.getByRole("textbox", { name: "Jig markdown content" }),
      " Test it.",
    );
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText("Jig saved.")).toBeInTheDocument();
    await openList(user, screens);
    await user.click(await screen.findByRole("link", { name: "Edit Bug fixes" }));
    expect(await screen.findByRole("textbox", { name: "Jig markdown content" })).toHaveValue(
      "Fix the bug. Test it.",
    );
  });

  it("opens a copy of a jig under a name that is free, and lists it", async () => {
    jigs = [makeJig("Bug fix", source, "Find the cause."), makeJig("Bug fix (copy)", source)];
    const user = userEvent.setup();
    openSettings(settings);
    await user.click(await screen.findByRole("button", { name: "Duplicate Bug fix" }));

    expect(await screen.findByRole("textbox", { name: "Jig name" })).toHaveValue(
      "Bug fix (copy 2)",
    );
    expect(screen.getByRole("textbox", { name: "Jig markdown content" })).toHaveValue(
      "Find the cause.",
    );
    await user.click(screen.getByRole("button", { name: back }));
    await openList(user, screens);
    expect(await screen.findByRole("link", { name: "Edit Bug fix (copy 2)" })).toBeInTheDocument();
  });

  it("keeps a jig that is in use, and says where", async () => {
    server.answer(
      ROUTES[list].remove,
      refusal(409, {
        error: "Jig is still referenced and cannot be deleted",
        code: "JIG_REFERENCED",
        references: [use],
      }),
    );
    const user = userEvent.setup();
    openSettings(settings);
    await user.click(await screen.findByRole("button", { name: "Delete Bug fix" }));
    await user.click(await screen.findByRole("button", { name: "Delete" }));

    expect(await screen.findByRole("heading", { name: "Jig is in use" })).toBeInTheDocument();
    expect(screen.getByText(place)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "OK" }));
    expect(await screen.findByRole("link", { name: "Edit Bug fix" })).toBeInTheDocument();
  });
});

it("takes a jig out of the list when the user deletes it in the editor", async () => {
  jigs = [makeJig("Bug fix", "app"), makeJig("Review", "app")];
  serveJigs(APP);
  const user = userEvent.setup();
  openSettings(APP.settings);
  await user.click(await screen.findByRole("link", { name: "Edit Bug fix" }));
  await pasteInto(user, await screen.findByRole("textbox", { name: "Jig name" }), "es");
  await user.click(screen.getByRole("button", { name: "Delete" }));
  const dialog = await screen.findByRole("dialog", { name: 'Delete "Bug fix"?' });
  await user.click(within(dialog).getByRole("button", { name: "Delete" }));

  expect(await screen.findByText("Jig deleted.")).toBeInTheDocument();
  await openList(user, APP);
  expect(await screen.findByRole("link", { name: "Edit Review" })).toBeInTheDocument();
  await waitFor(() =>
    expect(screen.queryByRole("link", { name: "Edit Bug fix" })).not.toBeInTheDocument(),
  );
});

describe("a change of a project's jig that the server refuses", () => {
  beforeEach(() => {
    jigs = [makeJig("Bug fix", "project")];
    serveJigs(PROJECT);
  });

  it("stays in the editor with the name that the user typed", async () => {
    server.answer(
      ROUTES.project.change,
      refusal(409, { error: "A jig named 'Bug fixes' already exists", code: "DUPLICATE_NAME" }),
    );
    const user = userEvent.setup();
    openSettings(PROJECT.settings);
    await user.click(await screen.findByRole("link", { name: "Edit Bug fix" }));
    await pasteInto(user, await screen.findByRole("textbox", { name: "Jig name" }), "es");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText("Another jig already uses this name.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Jig name" })).toHaveValue("Bug fixes");
  });

  it("says why the jig cannot be copied", async () => {
    server.answer(
      ROUTES.project.create,
      refusal(409, { error: "A jig with id 'bug-fix-copy' already exists", code: "DUPLICATE_ID" }),
    );
    const user = userEvent.setup();
    openSettings(PROJECT.settings);
    await user.click(await screen.findByRole("button", { name: "Duplicate Bug fix" }));

    expect(
      await screen.findByText("A jig with id 'bug-fix-copy' already exists"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Duplicate Bug fix" })).toBeEnabled();
  });
});
