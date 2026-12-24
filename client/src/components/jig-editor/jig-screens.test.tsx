import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { GLOBAL_DEFAULT_JIG_ID, type JigDetail, type JigReference } from "@roubo/shared";
import { pasteInto } from "../../test/fields";
import { renderWithProviders } from "../../test/renderWithProviders";
import ProjectSettings from "../ProjectSettings";
import ProjectSettingsTab from "../ProjectSettingsTab";
import ToastProvider from "../ToastProvider";
import JigEditor from "./JigEditor";

// The two lists of jigs and the editor, from the click to the list that the user
// comes back to. `fetch` answers as a server that keeps its jigs in memory, so a
// list that is not read again after a change shows the old jigs and fails the
// test.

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
  list: string;
  settings: string;
  jigs: string;
  source: JigDetail["source"];
  back: string;
  use: JigReference;
  place: string;
}

const APP: Screens = {
  list: "app",
  settings: "/settings#jigs",
  jigs: "/jigs",
  source: "app",
  back: "Settings",
  use: { type: "app-default" },
  place: "Set as the app-level default jig in Settings.",
};
const PROJECT: Screens = {
  list: "project",
  settings: "/projects/shop/settings",
  jigs: "/projects/shop/jigs",
  source: "project",
  back: "Project settings",
  use: { type: "project-default", projectId: "shop", projectName: "Shop" },
  place: 'Default jig for "Shop".',
};

/** What the server answers with status 409. */
type Refusal = { error: string; code: string; references?: JigReference[] };

let jigs: JigDetail[];
let refusal: Refusal | undefined;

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

function serveJigs({ jigs: base, source }: Screens) {
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const path = url.replace("/api", "");
    if (path === "/projects") return Promise.resolve(Response.json([{ id: "shop" }]));
    const id = path.startsWith(`${base}/`) ? path.slice(base.length + 1) : undefined;
    // The other parts of the settings pages are not under test, and stay loading.
    if ((path !== base && id === undefined) || id === "default" || id === "issue-type-mappings") {
      return new Promise(() => undefined);
    }
    if (refusal && method !== "GET") {
      return Promise.resolve(Response.json(refusal, { status: 409 }));
    }
    const body = init?.body ? JSON.parse(init.body as string) : {};
    const found = jigs.find((jig) => jig.id === id);
    if (id !== undefined && !found) {
      return Promise.resolve(Response.json({ error: "Jig not found" }, { status: 404 }));
    }
    if (method === "POST") {
      const created = { ...makeJig(body.name, source), ...body };
      jigs = [...jigs, created];
      return Promise.resolve(Response.json(created, { status: 201 }));
    }
    if (method === "PUT") {
      const changed = { ...found, ...body };
      jigs = jigs.map((jig) => (jig === found ? changed : jig));
      return Promise.resolve(Response.json(changed));
    }
    if (method === "DELETE") {
      jigs = jigs.filter((jig) => jig !== found);
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    return Promise.resolve(Response.json(id === undefined ? listJigs() : found));
  });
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

beforeEach(() => {
  refusal = undefined;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each([APP, PROJECT])("the jigs of the $list settings", (screens) => {
  const { settings, source, back, use, place } = screens;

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
    refusal = { error: "In use", code: "JIG_REFERENCED", references: [use] };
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
    refusal = { error: "A jig named 'Bug fixes' already exists", code: "DUPLICATE_NAME" };
    const user = userEvent.setup();
    openSettings(PROJECT.settings);
    await user.click(await screen.findByRole("link", { name: "Edit Bug fix" }));
    await pasteInto(user, await screen.findByRole("textbox", { name: "Jig name" }), "es");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText("Another jig already uses this name.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Jig name" })).toHaveValue("Bug fixes");
  });

  it("says why the jig cannot be copied", async () => {
    refusal = { error: "A jig with id 'bug-fix-copy' already exists", code: "DUPLICATE_ID" };
    const user = userEvent.setup();
    openSettings(PROJECT.settings);
    await user.click(await screen.findByRole("button", { name: "Duplicate Bug fix" }));

    expect(
      await screen.findByText("A jig with id 'bug-fix-copy' already exists"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Duplicate Bug fix" })).toBeEnabled();
  });
});
