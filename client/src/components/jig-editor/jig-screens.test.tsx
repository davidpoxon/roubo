import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import type { JigDetail } from "@roubo/shared";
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

const SCREENS = [
  {
    list: "app",
    settings: "/settings#jigs",
    jigs: "/jigs",
    source: "app",
    back: "Settings",
  },
  {
    list: "project",
    settings: "/projects/shop/settings",
    jigs: "/projects/shop/jigs",
    source: "project",
    back: "Project settings",
  },
] as const;

type Refusal = { status: number; body: { error: string; code?: string; references?: unknown[] } };

let jigs: JigDetail[];
let refusal: Refusal | undefined;

function makeJig(name: string, source: JigDetail["source"], content = "Fix the bug."): JigDetail {
  return {
    id: name.toLowerCase().replaceAll(" ", "-"),
    name,
    description: `What ${name} does`,
    icon: "bug",
    source,
    content,
    sizeBytes: content.length,
    approxTokens: 3,
  };
}

function serveJigs(base: string, source: JigDetail["source"]) {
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
      return Promise.resolve(Response.json(refusal.body, { status: refusal.status }));
    }
    const body = init?.body ? JSON.parse(init.body as string) : {};
    const found = jigs.find((jig) => jig.id === id);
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
    return Promise.resolve(Response.json(id === undefined ? jigs : found));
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
async function openList(user: UserEvent) {
  const tab = screen.queryByRole("tab", { name: "Jigs" });
  if (tab) await user.click(tab);
}

beforeEach(() => {
  refusal = undefined;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each(SCREENS)(
  "the jigs of the $list settings",
  ({ settings, jigs: base, source, back }) => {
    beforeEach(() => {
      jigs = [makeJig("Bug fix", source)];
      serveJigs(base, source);
    });

    it("lists a jig that the user created", async () => {
      const user = userEvent.setup();
      openSettings(settings);
      await screen.findByRole("link", { name: "Edit Bug fix" });
      await user.click(screen.getByRole("link", { name: "New jig" }));

      await user.type(screen.getByRole("textbox", { name: "Jig name" }), "Review");
      await user.type(screen.getByRole("textbox", { name: "Jig description" }), "Read it");
      await user.type(screen.getByRole("textbox", { name: "Jig markdown content" }), "Look.");
      await user.click(screen.getByRole("button", { name: "Save" }));

      expect(await screen.findByText("Jig saved.")).toBeInTheDocument();
      await openList(user);
      expect(await screen.findByRole("link", { name: "Edit Review" })).toBeInTheDocument();
      expect(screen.getByText("Read it")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Edit Bug fix" })).toBeInTheDocument();
    });

    it("shows the new name and text of a jig that the user changed", async () => {
      const user = userEvent.setup();
      openSettings(settings);
      await user.click(await screen.findByRole("link", { name: "Edit Bug fix" }));
      const name = await screen.findByRole("textbox", { name: "Jig name" });
      await user.type(name, "es");
      await user.type(screen.getByRole("textbox", { name: "Jig markdown content" }), " Test it.");
      await user.click(screen.getByRole("button", { name: "Save" }));

      expect(await screen.findByText("Jig saved.")).toBeInTheDocument();
      await openList(user);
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
      await openList(user);
      expect(
        await screen.findByRole("link", { name: "Edit Bug fix (copy 2)" }),
      ).toBeInTheDocument();
    });

    it("takes a deleted jig out of the list", async () => {
      jigs = [makeJig("Bug fix", source), makeJig("Review", source)];
      const user = userEvent.setup();
      openSettings(settings);
      await user.click(await screen.findByRole("button", { name: "Delete Bug fix" }));
      await user.click(await screen.findByRole("button", { name: "Delete" }));

      await waitFor(() =>
        expect(screen.queryByRole("link", { name: "Edit Bug fix" })).not.toBeInTheDocument(),
      );
      expect(await screen.findByText("Jig deleted.")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Edit Review" })).toBeInTheDocument();
    });

    it("keeps a jig that is in use, and says where", async () => {
      refusal = {
        status: 409,
        body: { error: "In use", code: "JIG_REFERENCED", references: [{ type: "app-default" }] },
      };
      const user = userEvent.setup();
      openSettings(settings);
      await user.click(await screen.findByRole("button", { name: "Delete Bug fix" }));
      await user.click(await screen.findByRole("button", { name: "Delete" }));

      expect(await screen.findByRole("heading", { name: "Jig is in use" })).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "OK" }));
      expect(await screen.findByRole("link", { name: "Edit Bug fix" })).toBeInTheDocument();
    });

    it("stays in the editor when the server refuses the name", async () => {
      refusal = { status: 409, body: { error: "Name taken", code: "DUPLICATE_NAME" } };
      const user = userEvent.setup();
      openSettings(settings);
      await user.click(await screen.findByRole("link", { name: "Edit Bug fix" }));
      const name = await screen.findByRole("textbox", { name: "Jig name" });
      await user.type(name, "es");
      await user.click(screen.getByRole("button", { name: "Save" }));

      expect(await screen.findByText("Another jig already uses this name.")).toBeInTheDocument();
      expect(name).toHaveValue("Bug fixes");
    });

    it("says why a jig cannot be copied", async () => {
      refusal = { status: 500, body: { error: "The disk is full" } };
      const user = userEvent.setup();
      openSettings(settings);
      await user.click(await screen.findByRole("button", { name: "Duplicate Bug fix" }));

      expect(await screen.findByText("The disk is full")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Duplicate Bug fix" })).toBeEnabled();
    });
  },
);
