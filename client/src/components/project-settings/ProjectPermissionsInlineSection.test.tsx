import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { renderWithProviders } from "../../test/renderWithProviders";
import { ProjectPermissionsInlineSection } from "./ProjectPermissionsInlineSection";
import { useProjectPermissions } from "../../hooks/useProjectPermissions";
import { permissionsResult } from "../../test/permissions";
import type { AgentPermissionsCapabilities } from "@roubo/shared";

vi.mock("../../hooks/useProjectPermissions", () => ({
  useProjectPermissions: vi.fn(),
}));

const mockedUseProjectPermissions = vi.mocked(useProjectPermissions);

function renderSection(projectId = "my-app") {
  return renderWithProviders(
    <MemoryRouter>
      <ProjectPermissionsInlineSection projectId={projectId} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedUseProjectPermissions.mockReturnValue(permissionsResult());
});

describe("ProjectPermissionsInlineSection", () => {
  it("shows empty state when there are no rules", () => {
    renderSection();
    expect(screen.getByText(/No permissions saved/)).toBeInTheDocument();
  });

  it("shows loading spinner while loading", () => {
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({ permissions: undefined, isLoading: true }),
    );
    renderSection();
    expect(screen.getByText(/Loading/)).toBeInTheDocument();
  });

  it("renders all allow rules", () => {
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({
        permissions: {
          allow: ["Bash(npm test:*)", "Bash(git push:*)"],
          deny: [],
          ask: [],
        },
      }),
    );
    renderSection();
    expect(screen.getByText("Bash(npm test:*)")).toBeInTheDocument();
    expect(screen.getByText("Bash(git push:*)")).toBeInTheDocument();
  });

  it("renders all deny rules alongside allow rules", () => {
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({
        permissions: {
          allow: ["Bash(npm test:*)"],
          deny: ["Bash(rm:*)"],
          ask: [],
        },
      }),
    );
    renderSection();
    expect(screen.getByText("Bash(npm test:*)")).toBeInTheDocument();
    expect(screen.getByText("Bash(rm:*)")).toBeInTheDocument();
  });

  it("renders ask rules", () => {
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({
        permissions: {
          allow: [],
          deny: [],
          ask: ["Edit(.env*)"],
        },
      }),
    );
    renderSection();
    expect(screen.getByText("Edit(.env*)")).toBeInTheDocument();
    expect(screen.getByText("ask")).toBeInTheDocument();
  });

  it("shows error message when fetch fails instead of empty state", () => {
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({
        permissions: undefined,
        isLoading: false,
        isError: true,
        error: new Error("Network error"),
      }),
    );
    renderSection();
    expect(screen.getByText("Could not load permissions.")).toBeInTheDocument();
    expect(screen.queryByText(/No permissions saved/)).not.toBeInTheDocument();
  });

  it("names the file when the stored permissions are not valid", () => {
    const message =
      "The permissions file /home/me/.roubo/permissions/my-app.json is not valid, so Roubo cannot apply its rules.";
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({ permissions: undefined, isError: true, error: new Error(message) }),
    );
    renderSection();
    expect(screen.getByText(message)).toBeInTheDocument();
  });

  it("shows deny chip when only deny rules exist", () => {
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({
        permissions: { allow: [], deny: ["Bash(rm:*)"], ask: [] },
      }),
    );
    renderSection();
    expect(screen.getByText("Bash(rm:*)")).toBeInTheDocument();
    expect(screen.queryByText(/No permissions saved/)).not.toBeInTheDocument();
  });

  it("does not show empty state when rules exist", () => {
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({
        permissions: { allow: ["Bash(npm test:*)"], deny: [], ask: [] },
      }),
    );
    renderSection();
    expect(screen.queryByText(/No permissions saved/)).not.toBeInTheDocument();
  });

  it("paginates when there are more than 10 rules", async () => {
    const allow = Array.from({ length: 11 }, (_, i) => `Bash(tool-${i}:*)`);
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({ permissions: { allow, deny: [], ask: [] } }),
    );
    renderSection();
    expect(screen.getByText("Bash(tool-0:*)")).toBeInTheDocument();
    expect(screen.queryByText("Bash(tool-10:*)")).not.toBeInTheDocument();
    const nextButton = screen.getByRole("button", { name: /next page/i });
    await userEvent.click(nextButton);
    expect(screen.getByText("Bash(tool-10:*)")).toBeInTheDocument();
    expect(screen.queryByText("Bash(tool-0:*)")).not.toBeInTheDocument();
  });

  it("shows type filter pills and filters by type", async () => {
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({
        permissions: {
          allow: ["Bash(npm test:*)"],
          deny: ["Bash(rm:*)"],
          ask: ["Edit(.env*)"],
        },
      }),
    );
    renderSection();
    expect(screen.getByRole("button", { name: /^All \(3\)/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^allow \(1\)/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^deny \(1\)/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^ask \(1\)/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^deny \(1\)/ }));
    expect(screen.queryByText("Bash(npm test:*)")).not.toBeInTheDocument();
    expect(screen.queryByText("Edit(.env*)")).not.toBeInTheDocument();
    expect(screen.getByText("Bash(rm:*)")).toBeInTheDocument();
  });

  it("shows rule count summary when rules exist", () => {
    mockedUseProjectPermissions.mockReturnValue(
      permissionsResult({
        permissions: {
          allow: ["Bash(npm test:*)"],
          deny: ["Bash(rm:*)"],
          ask: ["Edit(.env*)"],
        },
      }),
    );
    renderSection();
    expect(screen.getByText(/3 rules/)).toBeInTheDocument();
    expect(screen.getByText(/1 allow/)).toBeInTheDocument();
    expect(screen.getByText(/1 deny/)).toBeInTheDocument();
    expect(screen.getByText(/1 ask/)).toBeInTheDocument();
  });

  // #1345: the overview summary is read-only, but it still must not present a
  // rule the project's agent drops as though it applied.
  describe("rule tiers the agent does not carry", () => {
    const TWO_TIER: AgentPermissionsCapabilities = {
      agentPluginId: "two-tier",
      agentName: "Two Tier Agent",
      postures: ["guarded"],
      rules: true,
      ruleTiers: ["allow", "deny"],
      resync: true,
    };

    it("labels an un-carried tier in the summary and marks its row", () => {
      mockedUseProjectPermissions.mockReturnValue(
        permissionsResult({
          permissions: { allow: ["Read(src/**)"], deny: [], ask: ["Edit(.env*)"] },
          capabilities: TWO_TIER,
        }),
      );
      renderSection();
      expect(screen.getByText(/1 allow · 0 deny · 1 ask \(not applied\)/)).toBeInTheDocument();
      expect(screen.getByText("not applied")).toBeInTheDocument();
    });

    it("leaves an un-carried tier out of the summary when nothing is stored in it", () => {
      mockedUseProjectPermissions.mockReturnValue(
        permissionsResult({
          permissions: { allow: ["Read(src/**)"], deny: [], ask: [] },
          capabilities: TWO_TIER,
        }),
      );
      renderSection();
      expect(screen.getByText(/1 rule · 1 allow · 0 deny/)).toBeInTheDocument();
      expect(screen.queryByText(/ask/)).not.toBeInTheDocument();
    });

    it("keeps every tier in the summary when the agent declares none", () => {
      mockedUseProjectPermissions.mockReturnValue(
        permissionsResult({
          permissions: { allow: ["Read(src/**)"], deny: [], ask: [] },
        }),
      );
      renderSection();
      expect(screen.getByText(/1 allow · 0 deny · 0 ask/)).toBeInTheDocument();
    });
  });
});
