import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Routes, Route } from "react-router";
import { renderWithProviders } from "../../test/renderWithProviders";
import { ProjectPermissionsEditorPage } from "./ProjectPermissionsEditorPage";
import { useProjectPermissions } from "../../hooks/useProjectPermissions";
import { useToast } from "../../hooks/useToast";
import { useProjects } from "../../hooks/useProjects";
import { permissionsResult } from "../../test/permissions";
import { LocationCapture } from "../../test/location";
import type { AgentPermissionsCapabilities } from "@roubo/shared";
import { server } from "../../test/fake-server";

vi.mock("../../hooks/useProjectPermissions", () => ({
  useProjectPermissions: vi.fn(),
}));

vi.mock("../../hooks/useProjects", () => ({
  useProjects: vi.fn(() => ({ data: [] })),
}));

vi.mock("../../hooks/useToast", () => ({
  useToast: vi.fn(() => ({ addToast: vi.fn() })),
}));

const mockedUseProjectPermissions = vi.mocked(useProjectPermissions);
const mockedUseToast = vi.mocked(useToast);
const mockedUseProjects = vi.mocked(useProjects);

/** A resolved agent that honours both axes and all three tiers. */
const FULL_CAPABILITIES: AgentPermissionsCapabilities = {
  agentPluginId: "claude-code",
  agentName: "Claude Code",
  postures: ["read-only", "guarded", "auto-edit", "full-auto"],
  rules: true,
  ruleTiers: ["allow", "ask", "deny"],
  resync: true,
};

/** An agent whose own rules format carries no `ask` tier (#1345, APCC-TC-043). */
const TWO_TIER_CAPABILITIES: AgentPermissionsCapabilities = {
  ...FULL_CAPABILITIES,
  agentPluginId: "two-tier",
  agentName: "Two Tier Agent",
  ruleTiers: ["allow", "deny"],
};

function renderEditor(projectId = "my-app") {
  let capturedPath = "";
  const page = () => (
    <MemoryRouter initialEntries={[`/projects/${projectId}/settings/permissions`]}>
      <Routes>
        <Route
          path="/projects/:projectId/settings/permissions"
          element={<ProjectPermissionsEditorPage projectId={projectId} />}
        />
        <Route
          path="/projects/:projectId/settings"
          element={
            <LocationCapture
              onChange={(p) => {
                capturedPath = p;
              }}
            />
          }
        />
      </Routes>
    </MemoryRouter>
  );
  const result = renderWithProviders(page());
  return {
    ...result,
    rerenderPage: () => result.rerender(page()),
    getCapturedPath: () => capturedPath,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedUseProjectPermissions.mockReturnValue(permissionsResult());
});

describe("ProjectPermissionsEditorPage", () => {
  it("renders the page heading", () => {
    renderEditor();
    expect(screen.getByRole("heading", { name: "Agent permissions" })).toBeInTheDocument();
  });

  it("renders the Add rule container", () => {
    renderEditor();
    expect(screen.getByText("Add rule")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Bash(pytest:*)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^add$/i })).toBeInTheDocument();
  });

  it("renders template chips", () => {
    renderEditor();
    expect(screen.getByRole("button", { name: "Bash(*)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Read(./**)" })).toBeInTheDocument();
  });

  it("renders allow rules in the table", () => {
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({
        permissions: { allow: ["Bash(npm test:*)"], deny: [], ask: [] },
      }),
    );
    renderEditor();
    expect(screen.getByText("Bash(npm test:*)")).toBeInTheDocument();
    expect(screen.getAllByText("allow").length).toBeGreaterThan(0);
  });

  it("renders deny rules in the table", () => {
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({
        permissions: { allow: [], deny: ["Bash(rm:*)"], ask: [] },
      }),
    );
    renderEditor();
    expect(screen.getByText("Bash(rm:*)")).toBeInTheDocument();
    // badge "deny" may appear in option elements too: at least one should be in a span
    expect(screen.getAllByText("deny").length).toBeGreaterThan(0);
  });

  it("renders ask rules in the table", () => {
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({
        permissions: { allow: [], deny: [], ask: ["Edit(.env*)"] },
      }),
    );
    renderEditor();
    expect(screen.getByText("Edit(.env*)")).toBeInTheDocument();
    expect(screen.getAllByText("ask").length).toBeGreaterThan(0);
  });

  it("adding a rule calls updatePermissions with correct payload", async () => {
    const updatePermissions = vi.fn();
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({
        permissions: { allow: ["Bash(npm test:*)"], deny: ["Bash(rm:*)"], ask: [] },
        updatePermissions,
      }),
    );
    const user = userEvent.setup();
    renderEditor();

    const input = screen.getByPlaceholderText("Bash(pytest:*)");
    await user.type(input, "Read(src/**)");
    await user.click(screen.getByRole("button", { name: /^add$/i }));

    expect(updatePermissions).toHaveBeenCalledWith({
      allow: ["Bash(npm test:*)", "Read(src/**)"],
      deny: ["Bash(rm:*)"],
      ask: [],
    });
  });

  it("clicking a template chip populates the input", async () => {
    const user = userEvent.setup();
    renderEditor();
    await user.click(screen.getByRole("button", { name: "Bash(*)" }));
    expect(screen.getByPlaceholderText("Bash(pytest:*)")).toHaveValue("Bash(*)");
  });

  it("shows duplicate error and does not call updatePermissions for existing rule", async () => {
    const updatePermissions = vi.fn();
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({
        permissions: { allow: ["Bash(npm test:*)"], deny: [], ask: [] },
        updatePermissions,
      }),
    );
    const user = userEvent.setup();
    renderEditor();
    const input = screen.getByPlaceholderText("Bash(pytest:*)");
    await user.type(input, "Bash(npm test:*)");
    await user.click(screen.getByRole("button", { name: /^add$/i }));
    expect(updatePermissions).not.toHaveBeenCalled();
    expect(screen.getByText("Rule already exists")).toBeInTheDocument();
  });

  it("shows error message when update or fetch fails", () => {
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({ isError: true, error: new Error("Server error") }),
    );
    renderEditor();
    expect(
      screen.getByText("Failed to load or save permissions. Please try again."),
    ).toBeInTheDocument();
  });

  // Each save replaces the whole set, so an edit after a failed load would
  // write over the stored rules.
  it.each([
    ["the first load", undefined],
    ["a later load", { allow: ["Bash(npm test:*)"], deny: [], ask: [] }],
  ])("names the file and offers no edit when %s finds a broken file", (_case, permissions) => {
    const message =
      "The permissions file /home/me/.roubo/permissions/my-app.json cannot be used: it is not valid JSON.";
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({
        permissions,
        isError: true,
        loadFailed: true,
        error: new Error(message),
        capabilities: FULL_CAPABILITIES,
      }),
    );
    renderEditor();
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.queryByText("Add rule")).not.toBeInTheDocument();
    expect(screen.queryByText("Posture")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Import from project" })).not.toBeInTheDocument();
  });

  it("closes the import when a later load finds a broken file", async () => {
    const user = userEvent.setup();
    const { rerenderPage } = renderEditor();
    await user.click(screen.getByRole("button", { name: "Import from project" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({ isError: true, loadFailed: true, error: new Error("broken") }),
    );
    rerenderPage();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("back link navigates to settings overview", async () => {
    const user = userEvent.setup();
    const { getCapturedPath } = renderEditor("my-app");
    await user.click(screen.getByRole("link", { name: /settings/i }));
    expect(getCapturedPath()).toBe("/projects/my-app/settings");
  });

  it("shows loading state", () => {
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({ permissions: undefined, isLoading: true }),
    );
    renderEditor();
    expect(screen.getByText(/Loading/)).toBeInTheDocument();
  });

  it("renders Import from project and Export JSON buttons", () => {
    renderEditor();
    expect(screen.getByRole("button", { name: /import from project/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /export json/i })).toBeInTheDocument();
  });

  it("renders Re-sync benches button", () => {
    renderEditor();
    expect(screen.getByRole("button", { name: /re-sync benches/i })).toBeInTheDocument();
  });

  it("shows success toast after successful resync", async () => {
    const addToast = vi.fn();
    mockedUseToast.mockReturnValue({ addToast, removeToast: vi.fn() });
    const resyncBenches = vi.fn().mockImplementation(
      (
        _data: unknown,
        {
          onSuccess,
        }: {
          onSuccess: (r: {
            resynced: number;
            skipped: number;
            errors: { benchId: number; message: string }[];
          }) => void;
        },
      ) => {
        onSuccess({ resynced: 2, skipped: 0, errors: [] });
      },
    );
    mockedUseProjectPermissions.mockReturnValue(permissionsResult({ resyncBenches }));

    const user = userEvent.setup();
    renderEditor();
    await user.click(screen.getByRole("button", { name: /re-sync benches/i }));

    expect(addToast).toHaveBeenCalledWith("Re-synced 2 benches");
  });

  it("shows error toast when resync fails", async () => {
    const addToast = vi.fn();
    mockedUseToast.mockReturnValue({ addToast, removeToast: vi.fn() });
    const resyncBenches = vi
      .fn()
      .mockImplementation((_data: unknown, { onError }: { onError: (e: Error) => void }) => {
        onError(new Error("Connection refused"));
      });
    mockedUseProjectPermissions.mockReturnValue(permissionsResult({ resyncBenches }));

    const user = userEvent.setup();
    renderEditor();
    await user.click(screen.getByRole("button", { name: /re-sync benches/i }));

    expect(addToast).toHaveBeenCalledWith("Connection refused", { duration: 8000 });
  });
});

describe("agent-generic permissions surface (AP-FR-016, AP-TC-081, AP-TC-101)", () => {
  it("shows the posture control for an agent that binds postures", () => {
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({ capabilities: FULL_CAPABILITIES }),
    );
    renderEditor();
    expect(screen.getByText("Posture")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /agent default/i })).toBeInTheDocument();
  });

  it("hides the posture control for an agent that binds none", () => {
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({ capabilities: { ...FULL_CAPABILITIES, postures: [] } }),
    );
    renderEditor();
    expect(screen.queryByText("Posture")).not.toBeInTheDocument();
  });

  it("hides the rules editor and re-sync for an agent that declares no rules capability", () => {
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({
        capabilities: {
          agentPluginId: "codex",
          agentName: "Codex",
          postures: ["guarded"],
          rules: false,
          ruleTiers: ["allow", "ask", "deny"],
          resync: false,
        },
      }),
    );
    renderEditor();
    expect(screen.queryByText("Add rule")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /re-sync benches/i })).not.toBeInTheDocument();
    expect(screen.getByText(/does not support fine-grained permission rules/i)).toBeInTheDocument();
  });

  // An agent whose descriptor declares no permissions capability at all reports
  // both axes off, so the copy must not point at a posture control that is not
  // on screen.
  it("names neither axis for an agent that declares no permissions capability", () => {
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({
        capabilities: {
          agentPluginId: "plain-agent",
          agentName: "Plain Agent",
          postures: [],
          rules: false,
          ruleTiers: ["allow", "ask", "deny"],
          resync: false,
        },
      }),
    );
    renderEditor();
    expect(screen.queryByText("Posture")).not.toBeInTheDocument();
    expect(screen.queryByText("Add rule")).not.toBeInTheDocument();
    expect(
      screen.queryByText(/does not support fine-grained permission rules/i),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/does not expose any permission settings Roubo can manage/i),
    ).toBeInTheDocument();
  });

  it("keeps the rules editor when an agent carries rules but cannot re-sync", () => {
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({ capabilities: { ...FULL_CAPABILITIES, resync: false } }),
    );
    renderEditor();
    expect(screen.getByText("Add rule")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /re-sync benches/i })).not.toBeInTheDocument();
  });

  it("surfaces a rejected path-escaping rule verbatim (AP-TC-081)", () => {
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({
        isError: true,
        error: new Error(
          'Permission rule "Read(../../../../etc/**)" in "allow" was rejected because it contains a ".." path segment, which can reach outside the bench workspace.',
        ),
      }),
    );
    renderEditor();
    expect(screen.getByText(/was rejected because/)).toBeInTheDocument();
  });

  // The error banner reports `mutation.isError || query.isError`, neither of
  // which is tied to the rules axis, so it has to survive an agent that hides
  // the rules editor but still offers a posture to change.
  it("surfaces a rejected posture change for an agent that declares no rules capability", () => {
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({
        capabilities: {
          agentPluginId: "codex",
          agentName: "Codex",
          postures: ["guarded"],
          rules: false,
          ruleTiers: ["allow", "ask", "deny"],
          resync: false,
        },
        isError: true,
        error: new Error(
          'Posture "guarded" was rejected because Codex does not bind that posture.',
        ),
      }),
    );
    renderEditor();
    expect(screen.queryByText("Add rule")).not.toBeInTheDocument();
    expect(
      screen.getByText('Posture "guarded" was rejected because Codex does not bind that posture.'),
    ).toBeInTheDocument();
  });

  it("surfaces a failed permissions load for an agent that declares no rules capability", () => {
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({
        capabilities: {
          agentPluginId: "codex",
          agentName: "Codex",
          postures: ["guarded"],
          rules: false,
          ruleTiers: ["allow", "ask", "deny"],
          resync: false,
        },
        permissions: undefined,
        isError: true,
        error: new Error("Failed to fetch"),
      }),
    );
    renderEditor();
    expect(
      screen.getByText("Failed to load or save permissions. Please try again."),
    ).toBeInTheDocument();
  });

  // APCC-TC-043 / APCC-FR-016. The rules axis carries three tiers, but an agent
  // whose own rules format has only two drops the third on the way to the bench.
  // The screen offers no way to create one, and says what happens to any already
  // saved, rather than letting the user believe it was written.
  describe("rule tiers the agent does not carry (#1345, APCC-TC-043)", () => {
    const openAddRuleTypePicker = async (user: ReturnType<typeof userEvent.setup>) =>
      user.click(screen.getByRole("button", { name: /Rule type/i }));

    it("offers both axes and only the honoured tiers", async () => {
      mockedUseProjectPermissions.mockReturnValue(
        permissionsResult({ capabilities: TWO_TIER_CAPABILITIES }),
      );
      const user = userEvent.setup();
      renderEditor();

      // S001-O01 and S001-O02: both controls Cursor can honour are offered.
      expect(screen.getByText("Posture")).toBeInTheDocument();
      expect(screen.getByText("Add rule")).toBeInTheDocument();

      // S001-O03: nothing is offered for the tier the agent cannot carry.
      await openAddRuleTypePicker(user);
      expect(await screen.findByRole("option", { name: "allow" })).toBeInTheDocument();
      expect(screen.getByRole("option", { name: "deny" })).toBeInTheDocument();
      expect(screen.queryByRole("option", { name: "ask" })).not.toBeInTheDocument();
    });

    it("offers every tier for an agent that declares none", async () => {
      mockedUseProjectPermissions.mockReturnValue(
        permissionsResult({ capabilities: FULL_CAPABILITIES }),
      );
      const user = userEvent.setup();
      renderEditor();

      await openAddRuleTypePicker(user);
      expect(await screen.findByRole("option", { name: "ask" })).toBeInTheDocument();
    });

    it("states that a rule marked ask is not written", () => {
      mockedUseProjectPermissions.mockReturnValue(
        permissionsResult({ capabilities: TWO_TIER_CAPABILITIES }),
      );
      renderEditor();
      expect(
        screen.getByText(/Two Tier Agent has no ask tier, so a rule marked ask is never written/i),
      ).toBeInTheDocument();
    });

    // An agent may carry only one tier: the schema allows any non-empty subset.
    // The notice then names two, so the copy has to read correctly in the plural
    // and as alternatives, since a rule carries one tier at a time.
    it("names every dropped tier, reading correctly in the plural", () => {
      mockedUseProjectPermissions.mockReturnValue(
        permissionsResult({
          capabilities: { ...TWO_TIER_CAPABILITIES, ruleTiers: ["allow"] },
        }),
      );
      renderEditor();
      expect(
        screen.getByText(
          /Two Tier Agent has no deny or ask tiers, so a rule marked deny or ask is never written/i,
        ),
      ).toBeInTheDocument();
    });

    it("says nothing when the agent carries every tier", () => {
      mockedUseProjectPermissions.mockReturnValue(
        permissionsResult({ capabilities: FULL_CAPABILITIES }),
      );
      renderEditor();
      expect(screen.queryByText(/is never written for this project/i)).not.toBeInTheDocument();
    });

    // A project that switched agents keeps rules the new one cannot carry. They
    // stay visible and removable, marked, rather than vanishing from a screen
    // that is the only place to delete them.
    it("keeps an already saved rule of an un-honoured tier listed and removable", async () => {
      const updatePermissions = vi.fn();
      mockedUseProjectPermissions.mockReturnValue(
        permissionsResult({
          permissions: { allow: [], deny: [], ask: ["Bash(git push:*)"] },
          capabilities: TWO_TIER_CAPABILITIES,
          updatePermissions,
        }),
      );
      const user = userEvent.setup();
      renderEditor();

      expect(screen.getByText("Bash(git push:*)")).toBeInTheDocument();
      expect(screen.getByText("not applied")).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: /remove/i }));
      expect(updatePermissions).toHaveBeenCalledWith({ allow: [], deny: [], ask: [] });
    });

    // The page passes its tier list into the import dialog. Nothing else renders
    // this page, so without this the wiring could be deleted and the suite would
    // stay green while the dialog went back to offering an un-carried tier as
    // though importing it would do something.
    it("carries the tier list into the import dialog", async () => {
      mockedUseProjects.mockReturnValue({
        data: [
          { id: "my-app", repoPath: "/home/user/my-app" },
          { id: "other", repoPath: "/home/user/other" },
        ],
      } as unknown as ReturnType<typeof useProjects>);
      server.answer("GET /projects/:projectId/permissions", {
        allow: [],
        deny: [],
        ask: ["Bash(git push:*)"],
      });
      mockedUseProjectPermissions.mockReturnValue(
        permissionsResult({ capabilities: TWO_TIER_CAPABILITIES }),
      );
      const user = userEvent.setup();
      renderEditor();

      await user.click(screen.getByRole("button", { name: /import from project/i }));
      await user.click(await screen.findByRole("button", { name: /choose a project/i }));
      await user.click(await screen.findByRole("option", { name: "other" }));

      expect(await screen.findByText("Bash(git push:*)")).toBeInTheDocument();
      expect(screen.getAllByText("not applied").length).toBeGreaterThan(0);
    });

    it("labels an un-honoured tier in the rule count", () => {
      mockedUseProjectPermissions.mockReturnValue(
        permissionsResult({
          permissions: { allow: ["Read(src/**)"], deny: [], ask: ["Bash(git push:*)"] },
          capabilities: TWO_TIER_CAPABILITIES,
        }),
      );
      renderEditor();
      expect(screen.getByText(/1 ask \(not applied\)/)).toBeInTheDocument();
    });

    it("leaves an un-honoured tier out of the count when nothing is stored in it", () => {
      mockedUseProjectPermissions.mockReturnValue(
        permissionsResult({
          permissions: { allow: ["Read(src/**)"], deny: [], ask: [] },
          capabilities: TWO_TIER_CAPABILITIES,
        }),
      );
      renderEditor();
      expect(screen.getByText("1 rule · 1 allow · 0 deny")).toBeInTheDocument();
    });

    it("adds into an honoured tier when the composer's default is not carried", async () => {
      const updatePermissions = vi.fn();
      mockedUseProjectPermissions.mockReturnValue(
        permissionsResult({
          capabilities: { ...TWO_TIER_CAPABILITIES, ruleTiers: ["deny"] },
          updatePermissions,
        }),
      );
      const user = userEvent.setup();
      renderEditor();

      await user.type(screen.getByPlaceholderText("Bash(pytest:*)"), "Bash(rm:*)");
      await user.click(screen.getByRole("button", { name: /^add$/i }));

      expect(updatePermissions).toHaveBeenCalledWith({
        allow: [],
        deny: ["Bash(rm:*)"],
        ask: [],
      });
    });
  });

  it("preserves the stored posture when a rule is added", async () => {
    const updatePermissions = vi.fn();
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({
        permissions: { allow: [], deny: [], ask: [], posture: "auto-edit" },
        capabilities: FULL_CAPABILITIES,
        updatePermissions,
      }),
    );
    const user = userEvent.setup();
    renderEditor();
    await user.type(screen.getByPlaceholderText("Bash(pytest:*)"), "Read(src/**)");
    await user.click(screen.getByRole("button", { name: /^add$/i }));

    expect(updatePermissions).toHaveBeenCalledWith({
      allow: ["Read(src/**)"],
      deny: [],
      ask: [],
      posture: "auto-edit",
    });
  });
});
