// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import type { ProjectIntegrationState } from "@roubo/shared";
import { renderWithProviders } from "../test/renderWithProviders";
import IssueSourceTile from "./IssueSourceTile";
import {
  useProjectIntegration,
  usePromoteProjectIntegration,
} from "../hooks/useProjectIntegration";
import { useInstalledPlugins } from "../hooks/useInstalledPlugins";

const mockPromoteMutate = vi.fn();

// A real hook that this file does not replace calls this endpoint. It is not
// under test here, so the query stays loading (#1840).
vi.mock("../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/api")>()),
  fetchIntegrationFields: vi.fn(() => new Promise(() => undefined)),
}));
vi.mock("../hooks/useProjectIntegration", () => ({
  useProjectIntegration: vi.fn(),
  useSwitchProjectIntegration: vi.fn(() => ({
    mutateAsync: vi.fn(),
    isPending: false,
  })),
  usePromoteProjectIntegration: vi.fn(() => ({
    mutate: mockPromoteMutate,
    mutateAsync: vi.fn(),
    isPending: false,
    isError: false,
    error: null,
  })),
  useTestIntegrationConnection: vi.fn(() => ({
    mutateAsync: vi.fn(),
    isPending: false,
  })),
  useSaveIntegrationConfig: vi.fn(() => ({
    mutateAsync: vi.fn(),
    isPending: false,
  })),
  useSourceCandidates: vi.fn(() => ({ data: undefined, isLoading: false })),
  useStatusCategories: vi.fn(() => ({ data: undefined, isLoading: false })),
  useSaveIntegrationSources: vi.fn(() => ({
    mutateAsync: vi.fn(),
    isPending: false,
  })),
}));

vi.mock("../hooks/useInstalledPlugins", () => ({
  useInstalledPlugins: vi.fn(() => ({ data: [], isLoading: false })),
}));

// WU-050: PluginConfigureDialog renders useOpportunisticRecheckOnMount, which
// would otherwise issue a real fetch when the dialog mounts in this jsdom
// suite (no MSW; api.ts uses relative URLs with no base). Mock the hook so
// the dialog stays inert here. #227 wires `useConnectionStatus` into
// the tile itself; mock that one too to keep this suite hermetic.
vi.mock("../hooks/usePlugins", async () => {
  const actual = await vi.importActual<typeof import("../hooks/usePlugins")>("../hooks/usePlugins");
  return {
    ...actual,
    useOpportunisticRecheckOnMount: vi.fn(),
    useConnectionStatus: vi.fn(() => ({ data: undefined, isFetching: false })),
  };
});

const mockedUseProjectIntegration = vi.mocked(useProjectIntegration);
const mockedUseInstalledPlugins = vi.mocked(useInstalledPlugins);

function withData(data: ProjectIntegrationState) {
  mockedUseProjectIntegration.mockReturnValue({
    data,
    isLoading: false,
    isError: false,
    error: null,
  } as unknown as ReturnType<typeof useProjectIntegration>);
}

function renderTile() {
  return renderWithProviders(
    <MemoryRouter>
      <IssueSourceTile projectId="demo" />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedUseInstalledPlugins.mockReturnValue({
    data: [],
    isLoading: false,
  } as unknown as ReturnType<typeof useInstalledPlugins>);
});

function renderTileWithTitle(title: string) {
  return renderWithProviders(
    <MemoryRouter>
      <IssueSourceTile projectId="demo" title={title} />
    </MemoryRouter>,
  );
}

describe("IssueSourceTile", () => {
  it("renders the unconfigured variant when no plugin is set", () => {
    withData({
      effective: {},
      committed: null,
      override: null,
      plugin: null,
      captionKey: "none",
    });

    renderTile();

    expect(screen.getByText(/No issue source configured/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Choose integration/i })).toBeInTheDocument();
    // TC-164: the unconfigured CTA exposes a stable testid so the Playwright
    // spec can disambiguate it from the SwitchIntegrationDialog's submit
    // button, which carries the same accessible name.
    expect(screen.getByTestId("issue-source-choose-integration")).toBeInTheDocument();
  });

  it('defaults the tile title to "Source" when no title prop is supplied (FR-069 fallback)', () => {
    withData({
      effective: {},
      committed: null,
      override: null,
      plugin: null,
      captionKey: "none",
    });

    renderTile();

    expect(screen.getByRole("region", { name: "Source" })).toBeInTheDocument();
  });

  it("renders the supplied title prop as the tile heading (plugin display name)", () => {
    withData({
      effective: { plugin: "github-com" },
      committed: { plugin: "github-com" },
      override: null,
      plugin: {
        id: "github-com",
        installed: true,
        status: "enabled",
        manifest: { name: "GitHub.com" },
      },
      captionKey: "yaml-only",
    });

    renderTileWithTitle("GitHub.com");

    expect(screen.getByRole("region", { name: "GitHub.com" })).toBeInTheDocument();
  });

  it("renders the missing-plugin variant when the plugin is not installed", () => {
    withData({
      effective: { plugin: "jira-self-hosted" },
      committed: { plugin: "jira-self-hosted" },
      override: null,
      plugin: { id: "jira-self-hosted", installed: false, status: null, manifest: null },
      captionKey: "yaml-only",
    });

    renderTile();

    expect(screen.getByText(/jira-self-hosted/)).toBeInTheDocument();
    const installLink = screen.getByRole("link", { name: /Install plugin/i });
    expect(installLink).toHaveAttribute("href", "/settings/plugins");
  });

  it("renders the configured variant with title-cased source groups", () => {
    withData({
      effective: {
        plugin: "github-com",
        instance: "https://github.com",
        sources: { repos: ["org/a", "org/b"], projects: [42] },
      },
      committed: { plugin: "github-com" },
      override: null,
      plugin: {
        id: "github-com",
        installed: true,
        status: "enabled",
        manifest: { name: "GitHub.com" },
      },
      captionKey: "yaml-only",
    });

    renderTile();

    expect(screen.getByText("GitHub.com")).toBeInTheDocument();
    expect(screen.getByText("https://github.com")).toBeInTheDocument();
    expect(screen.getByText("Repos")).toBeInTheDocument();
    expect(screen.getByText("Projects")).toBeInTheDocument();
    expect(screen.getByText("org/a")).toBeInTheDocument();
    expect(screen.getByText("org/b")).toBeInTheDocument();
    expect(screen.getByText("42")).toBeInTheDocument();
  });

  it("renders object-form source entries by their externalId (not [object Object])", () => {
    // Since #278/#281 the server derives github-com sources as object-form
    // entries carrying alert toggles. The tile must render each entry's
    // externalId rather than coercing the whole object to "[object Object]".
    withData({
      effective: {
        plugin: "github-com",
        instance: "https://github.com",
        sources: {
          Repository: [{ externalId: "owner/repo", includeCodeQLAlerts: true }],
          Project: [{ externalId: 123 }],
        },
      },
      committed: { plugin: "github-com" },
      override: null,
      plugin: {
        id: "github-com",
        installed: true,
        status: "enabled",
        manifest: { name: "GitHub.com" },
      },
      captionKey: "yaml-only",
    });

    renderTile();

    expect(screen.getByText("owner/repo")).toBeInTheDocument();
    expect(screen.getByText("123")).toBeInTheDocument();
    expect(screen.queryByText("[object Object]")).not.toBeInTheDocument();
  });

  it("renders the display label captured at pick time, with the code as the secondary line", () => {
    // Jira self-hosted persists label/sublabel on the entry so the tile shows
    // the human name (not the raw key like PLNRPTGOOG / board:13085) on reload.
    withData({
      effective: {
        plugin: "jira-self-hosted",
        instance: "https://jira2.workday.com",
        sources: {
          project: [
            { externalId: "PLNRPTGOOG", label: "PLN Reports / Google", sublabel: "PLNRPTGOOG" },
          ],
          board: [
            {
              externalId: "board:13085",
              label: "PLN - Reports Core and Google",
              sublabel: "PLNRPTGOOG · board #13085 · scrum",
              project: "PLNRPTGOOG",
            },
          ],
        },
      },
      committed: { plugin: "jira-self-hosted" },
      override: null,
      plugin: {
        id: "jira-self-hosted",
        installed: true,
        status: "enabled",
        manifest: { name: "Self-hosted Jira" },
      },
      captionKey: "override-only",
    });

    renderTile();

    expect(screen.getByText("PLN Reports / Google")).toBeInTheDocument();
    expect(screen.getByText("PLN - Reports Core and Google")).toBeInTheDocument();
    expect(screen.getByText("PLNRPTGOOG · board #13085 · scrum")).toBeInTheDocument();
    // The raw board id is never shown on its own once a label exists.
    expect(screen.queryByText("board:13085")).not.toBeInTheDocument();
  });

  it("renders the override-only caption exactly as TC-056 mandates", () => {
    withData({
      effective: { plugin: "jira-self-hosted" },
      committed: null,
      override: { plugin: "jira-self-hosted" },
      plugin: {
        id: "jira-self-hosted",
        installed: true,
        status: "enabled",
        manifest: { name: "Jira" },
      },
      captionKey: "override-only",
    });

    renderTile();

    expect(
      screen.getByText("Configuration from your override; roubo.yaml has no integration block"),
    ).toBeInTheDocument();
  });

  it("renders the yaml-only caption", () => {
    withData({
      effective: { plugin: "github-com" },
      committed: { plugin: "github-com" },
      override: null,
      plugin: {
        id: "github-com",
        installed: true,
        status: "enabled",
        manifest: { name: "GitHub.com" },
      },
      captionKey: "yaml-only",
    });

    renderTile();

    expect(screen.getByText("Configuration from roubo.yaml")).toBeInTheDocument();
  });

  it("renders the yaml-and-override caption", () => {
    withData({
      effective: { plugin: "jira-self-hosted" },
      committed: { plugin: "github-com" },
      override: { plugin: "jira-self-hosted" },
      plugin: {
        id: "jira-self-hosted",
        installed: true,
        status: "enabled",
        manifest: { name: "Jira" },
      },
      captionKey: "yaml-and-override",
    });

    renderTile();

    expect(
      screen.getByText("Configuration merged from roubo.yaml and your override"),
    ).toBeInTheDocument();
  });

  it("shows the integration-mismatch banner and promotes on click when the plugin differs", async () => {
    const user = userEvent.setup();
    withData({
      effective: { plugin: "ghe", instance: "https://ghe.megaleo.com" },
      committed: { plugin: "github-com" },
      override: { plugin: "ghe" },
      plugin: {
        id: "ghe",
        installed: true,
        status: "enabled",
        manifest: { name: "GitHub Enterprise" },
      },
      captionKey: "yaml-and-override",
      integrationMismatch: {
        committedPlugin: "github-com",
        effectivePlugin: "ghe",
        committedInstance: null,
        effectiveInstance: "https://ghe.megaleo.com",
      },
    });

    renderTile();

    const banner = screen.getByTestId("issue-source-integration-mismatch");
    expect(banner).toBeInTheDocument();
    // Plugin-axis copy names both plugin ids.
    expect(banner).toHaveTextContent("github-com");
    expect(banner).toHaveTextContent("ghe");
    await user.click(screen.getByTestId("issue-source-promote"));
    expect(mockPromoteMutate).toHaveBeenCalledTimes(1);
  });

  it("surfaces an instance drift in the banner when the plugin agrees but the host differs", () => {
    withData({
      effective: { plugin: "ghe", instance: "https://ghe.new.example" },
      committed: { plugin: "ghe", instance: "https://ghe.old.example" },
      override: { plugin: "ghe", instance: "https://ghe.new.example" },
      plugin: {
        id: "ghe",
        installed: true,
        status: "enabled",
        manifest: { name: "GitHub Enterprise" },
      },
      captionKey: "yaml-and-override",
      integrationMismatch: {
        committedPlugin: "ghe",
        effectivePlugin: "ghe",
        committedInstance: "https://ghe.old.example",
        effectiveInstance: "https://ghe.new.example",
      },
    });

    renderTile();

    const banner = screen.getByTestId("issue-source-integration-mismatch");
    expect(banner).toBeInTheDocument();
    // Instance-axis copy names both hosts, not the (identical) plugin id.
    expect(banner).toHaveTextContent("https://ghe.old.example");
    expect(banner).toHaveTextContent("https://ghe.new.example");
    expect(banner).toHaveTextContent("connect to");
  });

  it("shows the promote error inline when promotion fails", () => {
    vi.mocked(usePromoteProjectIntegration).mockReturnValueOnce({
      mutate: mockPromoteMutate,
      mutateAsync: vi.fn(),
      isPending: false,
      isError: true,
      error: new Error("roubo.yaml is read-only"),
    } as unknown as ReturnType<typeof usePromoteProjectIntegration>);
    withData({
      effective: { plugin: "ghe", instance: "https://ghe.megaleo.com" },
      committed: { plugin: "github-com" },
      override: { plugin: "ghe" },
      plugin: {
        id: "ghe",
        installed: true,
        status: "enabled",
        manifest: { name: "GitHub Enterprise" },
      },
      captionKey: "yaml-and-override",
      integrationMismatch: {
        committedPlugin: "github-com",
        effectivePlugin: "ghe",
        committedInstance: null,
        effectiveInstance: "https://ghe.megaleo.com",
      },
    });

    renderTile();

    expect(screen.getByRole("alert")).toHaveTextContent("roubo.yaml is read-only");
  });

  it("does not render the integration-mismatch banner when integrationMismatch is absent", () => {
    withData({
      effective: { plugin: "github-com" },
      committed: { plugin: "github-com" },
      override: null,
      plugin: {
        id: "github-com",
        installed: true,
        status: "enabled",
        manifest: { name: "GitHub.com" },
      },
      captionKey: "yaml-only",
    });

    renderTile();

    expect(screen.queryByTestId("issue-source-integration-mismatch")).not.toBeInTheDocument();
  });

  it('shows "Connect" as the primary action when the plugin has no credentials yet (FR-072, TC-133)', () => {
    withData({
      // Plugin selected, but no capturedUserId and no instance: derives to
      // disconnected and the single primary button reads "Connect".
      effective: { plugin: "github-com" },
      committed: { plugin: "github-com" },
      override: null,
      plugin: {
        id: "github-com",
        installed: true,
        status: "enabled",
        manifest: { name: "GitHub.com" },
      },
      captionKey: "yaml-only",
    });

    renderTile();

    expect(screen.getByRole("button", { name: /^Connect$/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Configure$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Choose sources$/ })).not.toBeInTheDocument();
  });

  it('flips the primary action to "Configure" once credentials are captured and opens the same modal (FR-072, TC-133)', async () => {
    const user = userEvent.setup();
    withData({
      effective: {
        plugin: "github-com",
        capturedUserId: { externalId: "42", displayName: "Octocat" },
      },
      committed: { plugin: "github-com" },
      override: null,
      plugin: {
        id: "github-com",
        installed: true,
        status: "enabled",
        manifest: {
          name: "GitHub.com",
          configSchema: { type: "object", properties: { instance: { type: "string" } } },
          permissions: {
            network: { hosts: [] },
            credentials: { slots: [] },
            filesystem: { paths: [] },
            processes: false,
          },
        },
      },
      captionKey: "yaml-only",
    });

    renderTile();

    const configure = screen.getByRole("button", { name: /^Configure$/ });
    expect(configure).not.toBeDisabled();
    expect(screen.queryByRole("button", { name: /^Choose sources$/ })).not.toBeInTheDocument();
    await user.click(configure);

    expect(screen.getByRole("dialog", { name: /Configure GitHub\.com/ })).toBeInTheDocument();
  });

  it("renders the connection-status chip in the configured variant header (IP-WU-064, IP-TC-168)", () => {
    withData({
      effective: {
        plugin: "github-com",
        capturedUserId: { externalId: "42", displayName: "Octocat" },
        sources: { repos: ["org/a"] },
      },
      committed: { plugin: "github-com" },
      override: null,
      plugin: {
        id: "github-com",
        installed: true,
        status: "enabled",
        manifest: { name: "GitHub.com" },
      },
      captionKey: "yaml-only",
    });

    renderTile();

    const pill = screen.getByTestId("connection-status-pill");
    expect(pill).toBeInTheDocument();
    // capturedUserId present → derive-from-config falls to "connected" until
    // the live query resolves. The mock returns `data: undefined` so the
    // derive path is what gets rendered.
    expect(pill).toHaveAttribute("data-state", "connected");
  });

  it("does not render the connection-status chip in the unconfigured variant", () => {
    withData({
      effective: {},
      committed: null,
      override: null,
      plugin: null,
      captionKey: "none",
    });

    renderTile();

    expect(screen.queryByTestId("connection-status-pill")).not.toBeInTheDocument();
  });

  it("GHE plugin renders the same single context-aware button behaviour (IP-FR-073, IP-TC-133)", () => {
    withData({
      // GHE: instance saved counts as "connected" via the helper's optimistic
      // instance-presence heuristic, mirroring github.com's connected branch.
      effective: { plugin: "ghe", instance: "https://ghe.example" },
      committed: { plugin: "ghe" },
      override: null,
      plugin: {
        id: "ghe",
        installed: true,
        status: "enabled",
        manifest: { name: "GitHub Enterprise" },
      },
      captionKey: "yaml-only",
    });

    renderTile();

    expect(screen.getByRole("button", { name: /^Configure$/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Choose sources$/ })).not.toBeInTheDocument();
  });
});
