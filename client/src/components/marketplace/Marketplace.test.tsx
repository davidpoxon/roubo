// Marketplace catalog view (CP-FR-020 / CP-US-010, #688): browse, search,
// kind filter, install/update affordances, installed-state with no install
// affordance, and the absence of any third-party submission affordance.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FIRST_PARTY_SOURCE_ID } from "@roubo/shared";
import type {
  InstallPreview,
  MarketplaceCatalogSource,
  MarketplaceListing,
  MarketplaceSourceStatus,
  PluginPermissions,
} from "@roubo/shared";
import { ApiError } from "../../lib/api";
import { axe } from "vitest-axe";
import { expectNoAxeFindings } from "../../test/axe";
import MarketplaceConsentModal from "./MarketplaceConsentModal";

vi.mock("../../hooks/useMarketplace");
vi.mock("../../hooks/useToast", () => ({
  useToast: () => ({ addToast: vi.fn() }),
}));
// #884: Marketplace mints a ConsentRecord after a successful commit via
// useGrantConsent. Mock the hook so these tests need no QueryClientProvider and
// can assert the consent mutation payload.
const pluginHooks = vi.hoisted(() => ({ grantConsentMutate: vi.fn() }));
vi.mock("../../hooks/usePlugins", () => ({
  useGrantConsent: () => ({ mutate: pluginHooks.grantConsentMutate, isPending: false }),
}));

import {
  useMarketplaceCatalog as _useCatalog,
  useMarketplaceInstallPreview as _useInstallPreview,
  useMarketplaceUpdatePreview as _useUpdatePreview,
  useMarketplaceInstallConfirm as _useConfirm,
  useMarketplaceInstallCancel as _useCancel,
} from "../../hooks/useMarketplace";
import Marketplace from "./Marketplace";
import {
  ACME_SOURCE_ID,
  ACME_STATUS,
  FIRST_PARTY_STATUS,
  ambiguousSourceError,
  listing,
  redisManifest,
  provenance,
} from "../../test/marketplace";

const mockedCatalog = vi.mocked(_useCatalog);
const mockedInstallPreview = vi.mocked(_useInstallPreview);
const mockedUpdatePreview = vi.mocked(_useUpdatePreview);
const mockedConfirm = vi.mocked(_useConfirm);
const mockedCancel = vi.mocked(_useCancel);

const CATALOG: MarketplaceListing[] = [
  listing(),
  listing({
    id: "github-com",
    name: "GitHub.com",
    kind: "integration",
    version: "0.2.0",
    summary: "Connect GitHub issues to benches.",
    installed: true,
    installedVersion: "0.2.0",
    updateAvailable: false,
  }),
  listing({
    id: "worker-queue",
    name: "Worker Queue",
    kind: "component",
    version: "1.1.0",
    summary: "A background job worker.",
    installed: true,
    installedVersion: "1.0.0",
    updateAvailable: true,
  }),
];

function mutationStub<T>(extra: Record<string, unknown> = {}) {
  return {
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
    ...extra,
  } as unknown as T;
}

function setCatalog(
  listings: MarketplaceListing[],
  source: MarketplaceCatalogSource = "network",
  fetchedAt: string | null = null,
  sources: MarketplaceSourceStatus[] = [FIRST_PARTY_STATUS],
) {
  mockedCatalog.mockReturnValue({
    data: { curated: true, listings, source, fetchedAt, sources },
    isLoading: false,
    error: null,
  } as unknown as ReturnType<typeof _useCatalog>);
}

// An ISO timestamp two hours in the past, so the banner's relative formatter
// renders "fetched 2h ago" (CPHM-TC-043 S002-O02).
function twoHoursAgo(): string {
  return new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
}

function setCatalogError(error: unknown) {
  mockedCatalog.mockReturnValue({
    data: undefined,
    isLoading: false,
    error,
  } as unknown as ReturnType<typeof _useCatalog>);
}

beforeEach(() => {
  vi.clearAllMocks();
  setCatalog(CATALOG);
  mockedInstallPreview.mockReturnValue(mutationStub());
  mockedUpdatePreview.mockReturnValue(mutationStub());
  mockedConfirm.mockReturnValue(mutationStub());
  mockedCancel.mockReturnValue(mutationStub());
});

describe("Marketplace catalog", () => {
  it("renders component and integration entries with verified marker and version", () => {
    render(<Marketplace />);
    const cards = screen.getAllByTestId("marketplace-card");
    expect(cards).toHaveLength(3);
    // every card has a trust badge and a version. These are first-party curated
    // entries, so the badge carries the verified treatment (#977).
    for (const card of cards) {
      expect(within(card).getByTestId("provenance-trust")).toHaveTextContent("Verified");
      expect(within(card).getByTestId("marketplace-card-version")).toBeInTheDocument();
    }
    // both kinds present
    const kinds = cards.map((c) => within(c).getByTestId("marketplace-card-kind").textContent);
    expect(kinds).toContain("component");
    expect(kinds).toContain("integration");
  });

  // Each kind pill takes its own DESIGN.md kind role, so no two kinds share a
  // colour and none falls back to the neutral chip.
  it("paints each kind pill with its own kind role", () => {
    setCatalog([
      listing({ id: "redis", kind: "component" }),
      listing({ id: "github", name: "GitHub", kind: "integration" }),
      listing({ id: "codex-cli", name: "Codex CLI", kind: "agent" }),
    ]);
    render(<Marketplace />);
    const pills = screen.getAllByTestId("marketplace-card-kind");
    expect(pills).toHaveLength(3);
    for (const pill of pills) {
      const kind = pill.getAttribute("data-kind");
      expect(pill).toHaveClass(
        `bg-kind-${kind}-surface`,
        `border-kind-${kind}-border`,
        `text-kind-${kind}-text`,
      );
      expect(pill).not.toHaveClass("bg-bg-hover");
    }
    expect(new Set(pills.map((p) => p.getAttribute("data-kind")))).toEqual(
      new Set(["component", "integration", "agent"]),
    );
  });

  it("shows the first-party curated header badge", () => {
    render(<Marketplace />);
    expect(screen.getByTestId("marketplace-curated-badge")).toHaveTextContent(
      "First-party curated",
    );
  });

  it("re-queries the catalog when the search field changes", async () => {
    const user = userEvent.setup();
    render(<Marketplace />);
    await user.type(screen.getByTestId("marketplace-search"), "redis");
    await waitFor(() => {
      expect(mockedCatalog).toHaveBeenCalledWith(
        expect.objectContaining({ q: "redis", kind: undefined }),
      );
    });
  });

  it("re-queries the catalog filtered by kind when a kind tab is selected", async () => {
    const user = userEvent.setup();
    render(<Marketplace />);
    await user.click(screen.getByTestId("marketplace-filter-integration"));
    await waitFor(() => {
      expect(mockedCatalog).toHaveBeenCalledWith(expect.objectContaining({ kind: "integration" }));
    });
  });

  it("shows an installed plugin with no install or update affordance", () => {
    setCatalog([CATALOG[1]]); // github-com, installed, current
    render(<Marketplace />);
    const card = screen.getByTestId("marketplace-card");
    expect(within(card).getByTestId("marketplace-card-installed")).toBeInTheDocument();
    expect(within(card).queryByTestId("marketplace-card-install")).not.toBeInTheDocument();
    expect(within(card).queryByTestId("marketplace-card-update")).not.toBeInTheDocument();
  });

  it("shows an update affordance when an update is available", () => {
    setCatalog([CATALOG[2]]); // worker-queue, update available
    render(<Marketplace />);
    const card = screen.getByTestId("marketplace-card");
    expect(within(card).getByTestId("marketplace-card-update")).toBeInTheDocument();
    expect(within(card).queryByTestId("marketplace-card-installed")).not.toBeInTheDocument();
    expect(within(card).queryByTestId("marketplace-card-install")).not.toBeInTheDocument();
  });

  it("stages an install preview when Install is pressed", async () => {
    const mutate = vi.fn();
    mockedInstallPreview.mockReturnValue(mutationStub({ mutate }));
    setCatalog([CATALOG[0]]); // redis, not installed
    const user = userEvent.setup();
    render(<Marketplace />);
    await user.click(screen.getByTestId("marketplace-card-install"));
    // Pressing the CARD's Install sends no sourceId: an ambiguous id must be
    // refused by the server rather than resolved from whichever card was clicked
    // (#966).
    expect(mutate).toHaveBeenCalledWith({ id: "redis", sourceId: undefined }, expect.anything());
  });

  it("stages an update preview when Update is pressed", async () => {
    const mutate = vi.fn();
    mockedUpdatePreview.mockReturnValue(mutationStub({ mutate }));
    setCatalog([CATALOG[2]]); // worker-queue, update available
    const user = userEvent.setup();
    render(<Marketplace />);
    await user.click(screen.getByTestId("marketplace-card-update"));
    expect(mutate).toHaveBeenCalledWith(
      { id: "worker-queue", sourceId: undefined },
      expect.anything(),
    );
  });

  it("opens the detail drawer from a card title", async () => {
    const user = userEvent.setup();
    render(<Marketplace />);
    const cards = screen.getAllByTestId("marketplace-card");
    await user.click(within(cards[0]).getByTestId("marketplace-card-detail"));
    await waitFor(() => {
      expect(screen.getByTestId("marketplace-drawer")).toBeInTheDocument();
    });
  });

  // #2015: a first launch with no network gives an empty list and no search.
  it("blames the search for an empty list only when a search or a filter is active", async () => {
    setCatalog([]);
    const user = userEvent.setup();
    render(<Marketplace />);
    const noMatch = "No plugins match that search.";
    expect(screen.getByText("No plugins to show.")).toBeInTheDocument();
    expect(screen.queryByText(noMatch)).not.toBeInTheDocument();

    const search = screen.getByPlaceholderText("Search plugins");
    await user.type(search, "zzz");
    expect(screen.getByText(noMatch)).toBeInTheDocument();
    await user.clear(search);
    expect(screen.queryByText(noMatch)).not.toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: "Agent" }));
    expect(screen.getByText(noMatch)).toBeInTheDocument();
  });

  // CP-TC-118 / AC-3: an unverified catalog renders a dedicated error and zero
  // plugin cards / Install buttons.
  it("renders the catalog-unverified error and no plugin cards when the catalog is unverified", () => {
    setCatalogError(
      new ApiError("The plugin catalog could not be verified.", 502, "catalog-unverified"),
    );
    render(<Marketplace />);
    expect(screen.getByTestId("marketplace-unverified")).toBeInTheDocument();
    expect(screen.queryByTestId("marketplace-card")).not.toBeInTheDocument();
    expect(screen.queryByTestId("marketplace-card-install")).not.toBeInTheDocument();
    expect(screen.queryByTestId("marketplace-grid")).not.toBeInTheDocument();
  });

  // CP-TC-106: a registry-unavailable / transport failure renders a generic
  // graceful error (distinct from the unverified-catalog error) and no cards.
  it("renders a generic graceful error when the registry is unavailable", () => {
    setCatalogError(new ApiError("Network error", 503, "internal"));
    render(<Marketplace />);
    expect(screen.getByTestId("marketplace-error")).toBeInTheDocument();
    expect(screen.queryByTestId("marketplace-unverified")).not.toBeInTheDocument();
    expect(screen.queryByTestId("marketplace-card")).not.toBeInTheDocument();
  });

  // CP-TC-107: an integrity failure during the install preview surfaces an error
  // to the user (via the toast) and the card stays uninstalled (no consent
  // modal opens because staging itself failed).
  it("surfaces an integrity failure from the install preview as a toast", async () => {
    const mutate = vi.fn((_id: string, opts: { onError: (e: unknown) => void }) => {
      opts.onError(new ApiError("integrity verification failure", 422, "integrity-failed"));
    });
    mockedInstallPreview.mockReturnValue(mutationStub({ mutate }));
    setCatalog([CATALOG[0]]); // redis, not installed
    const user = userEvent.setup();
    render(<Marketplace />);
    await user.click(screen.getByTestId("marketplace-card-install"));
    // No consent modal opens (staging failed); the card remains uninstalled.
    expect(screen.queryByTestId("marketplace-consent-modal")).not.toBeInTheDocument();
    expect(screen.getByTestId("marketplace-card-install")).toBeInTheDocument();
  });

  // #985 / #902: React Aria omits aria-modal and strips the prop, so the
  // shared stampAriaModal ref makes the staging progress modal's modality explicit to AT.
  it("stamps aria-modal on the staging progress modal", async () => {
    const mutate = vi.fn((_id: string, opts: { onError: (e: unknown) => void }) => {
      opts.onError(new ApiError("integrity verification failure", 422, "integrity-failed"));
    });
    mockedInstallPreview.mockReturnValue(mutationStub({ mutate }));
    setCatalog([CATALOG[0]]); // redis, not installed
    const user = userEvent.setup();
    render(<Marketplace />);
    await user.click(screen.getByTestId("marketplace-card-install"));
    expect(screen.getByTestId("marketplace-install-progress-modal")).toHaveAttribute(
      "aria-modal",
      "true",
    );
  });

  it("shows integrity, provenance, and sandbox rows in the detail drawer (CP-TC-104)", async () => {
    const user = userEvent.setup();
    setCatalog([CATALOG[0]]);
    render(<Marketplace />);
    await user.click(screen.getByTestId("marketplace-card-detail"));
    await waitFor(() => {
      expect(screen.getByTestId("marketplace-drawer")).toBeInTheDocument();
    });
    expect(screen.getByTestId("marketplace-drawer-integrity")).toHaveTextContent("signed by Roubo");
    expect(screen.getByTestId("marketplace-drawer-provenance")).toHaveTextContent(
      "roubo/plugins@redis",
    );
    expect(screen.getByTestId("marketplace-drawer-sandbox")).toHaveTextContent("Unsandboxed");
  });

  // Lifecycle + Declared permissions in the detail drawer (#883,
  // CP-TC-080 / CP-TC-097 / CP-TC-104). The server derives these onto the listing
  // pre-install; the drawer renders a Lifecycle row and a Declared permissions
  // section from them.
  describe("lifecycle and declared permissions (CP-TC-080 / CP-TC-097 / CP-TC-104)", () => {
    // A component plugin declaring network + credentials + docker (and nothing
    // else): declaredCategories() lists exactly those three.
    const RICH_PERMISSIONS: PluginPermissions = {
      network: { hosts: ["api.github.com"] },
      credentials: { slots: [{ slot: "github-token", scope: "read", description: "API token" }] },
      filesystem: { paths: [] },
      processes: false,
      ports: false,
      docker: {},
    };

    async function openDrawer(over: Partial<MarketplaceListing>) {
      setCatalog([listing(over)]);
      const user = userEvent.setup();
      render(<Marketplace />);
      await user.click(screen.getByTestId("marketplace-card-detail"));
      await waitFor(() => {
        expect(screen.getByTestId("marketplace-drawer")).toBeInTheDocument();
      });
    }

    // CP-TC-104 S001-O06: a long-running component shows a Lifecycle row naming
    // the supervised start / stop / health / logs shape.
    it("renders a long-running Lifecycle row for a long-running component", async () => {
      await openDrawer({ lifecycle: "long-running" });
      const row = screen.getByTestId("marketplace-drawer-lifecycle");
      expect(row).toHaveTextContent("long-running (start, stop, health, and logs)");
    });

    // CP-TC-097 S001-O01/O02: a one-shot component shows the one-shot rendering
    // and NO long-running (start / stop / health / logs) description.
    it("renders the one-shot Lifecycle rendering and no long-running description", async () => {
      await openDrawer({ lifecycle: "one-shot" });
      const row = screen.getByTestId("marketplace-drawer-lifecycle");
      expect(row).toHaveTextContent("one-shot (start runs to completion, then completed)");
      expect(row).not.toHaveTextContent("start, stop, health, and logs");
    });

    // Integration plugins carry no lifecycle: the row is omitted (lifecycle null).
    it("omits the Lifecycle row when the listing has no lifecycle", async () => {
      await openDrawer({ lifecycle: null });
      expect(screen.queryByTestId("marketplace-drawer-lifecycle")).not.toBeInTheDocument();
    });

    // CP-TC-080 S003-O01 / CP-TC-104 S001-O07: each declared category is listed
    // with its label and a plain-language description.
    it("lists each declared permission category with label and detail text", async () => {
      await openDrawer({ declaredPermissions: RICH_PERMISSIONS });
      const section = screen.getByTestId("marketplace-drawer-permissions");
      expect(within(section).getByText("Network access")).toBeInTheDocument();
      expect(
        within(section).getByText("Reach external hosts: api.github.com."),
      ).toBeInTheDocument();
      expect(within(section).getByText("Stored credentials")).toBeInTheDocument();
      expect(
        within(section).getByText("Access stored credentials: github-token."),
      ).toBeInTheDocument();
      expect(within(section).getByText("Docker")).toBeInTheDocument();
    });

    // CP-TC-080 S003-O02: no undeclared category appears. RICH_PERMISSIONS does
    // not declare filesystem / processes / ports, so none of their labels render.
    it("renders no undeclared permission category", async () => {
      await openDrawer({ declaredPermissions: RICH_PERMISSIONS });
      const section = screen.getByTestId("marketplace-drawer-permissions");
      expect(within(section).queryByText("Filesystem")).not.toBeInTheDocument();
      expect(within(section).queryByText("Run processes")).not.toBeInTheDocument();
      expect(within(section).queryByText("Network ports")).not.toBeInTheDocument();
    });

    // A plugin that declares no special permissions shows the empty-state copy.
    it("shows the no-permissions copy when nothing is declared", async () => {
      const emptyPermissions: PluginPermissions = {
        network: { hosts: [] },
        credentials: { slots: [] },
        filesystem: { paths: [] },
        processes: false,
        ports: false,
        docker: false,
      };
      await openDrawer({ declaredPermissions: emptyPermissions });
      const section = screen.getByTestId("marketplace-drawer-permissions");
      expect(section).toHaveTextContent("This plugin declares no special permissions.");
    });

    // When the manifest is unavailable pre-install (declaredPermissions null),
    // the section is omitted entirely rather than rendered empty.
    it("omits the Declared permissions section when declaredPermissions is null", async () => {
      await openDrawer({ declaredPermissions: null });
      expect(screen.queryByTestId("marketplace-drawer-permissions")).not.toBeInTheDocument();
    });
  });

  // #1112 (AP-FR-022 / AP-NFR-006 / AP-US-011): the third kind is
  // discoverable and installable from the marketplace. AP-TC-116 asks an agent
  // listing to carry a kind chip, a source chip, compatibility metadata and an
  // install affordance; AP-TC-121 asks for a graceful fallback when the window
  // was never declared; AP-TC-125 asks that ONLY agent listings show it.
  describe("agent-kind listings (AP-TC-116 / AP-TC-121 / AP-TC-125)", () => {
    const AGENT: MarketplaceListing = listing({
      id: "codex-cli",
      name: "Codex CLI",
      kind: "agent",
      version: "0.1.0",
      summary: "Run benches on an AI coding agent.",
      agentCompatibility: { minVersion: "0.144.0", testedCeiling: "0.144.1" },
    });

    async function openDrawerFor(over: Partial<MarketplaceListing>) {
      setCatalog([listing(over)]);
      const user = userEvent.setup();
      render(<Marketplace />);
      await user.click(screen.getByTestId("marketplace-card-detail"));
      await waitFor(() => {
        expect(screen.getByTestId("marketplace-drawer")).toBeInTheDocument();
      });
    }

    // AP-TC-116 S002-O01/O02 + S003-O01 + S004-O01, on one card.
    it("renders the agent kind chip, a source chip, the compatibility window and an Install button", () => {
      setCatalog([AGENT]);
      render(<Marketplace />);
      const card = screen.getByTestId("marketplace-card");
      expect(within(card).getByTestId("marketplace-card-kind")).toHaveTextContent("agent");
      // The source chip: exactly one provenance chip naming where the entry came
      // from (the shared badge every kind already renders).
      expect(within(card).getByTestId("provenance-source")).toBeInTheDocument();
      const compat = within(card).getByTestId("marketplace-card-agent-compatibility");
      expect(compat).toHaveTextContent("floor 0.144.0");
      expect(compat).toHaveTextContent("tested <= 0.144.1");
      expect(within(card).getByTestId("marketplace-card-install")).toBeInTheDocument();
    });

    // AP-TC-121 S001-O01/S002-O01: the listing still renders, with a readable
    // fallback in place of blank or broken metadata.
    it("renders a 'compatibility not declared' fallback when no window is declared", () => {
      setCatalog([listing({ ...AGENT, agentCompatibility: null })]);
      render(<Marketplace />);
      const card = screen.getByTestId("marketplace-card");
      expect(within(card).getByTestId("marketplace-card-kind")).toHaveTextContent("agent");
      expect(within(card).getByText("Codex CLI")).toBeInTheDocument();
      const compat = within(card).getByTestId("marketplace-card-agent-compatibility");
      expect(compat).toHaveTextContent("compatibility not declared");
      expect(compat).toHaveAttribute("data-declared", "false");
    });

    // A half-declared window is not a fallback: what IS declared still renders.
    it("renders only the bound that was declared when one half is missing", () => {
      setCatalog([listing({ ...AGENT, agentCompatibility: { minVersion: "0.144.0" } })]);
      render(<Marketplace />);
      const compat = screen.getByTestId("marketplace-card-agent-compatibility");
      expect(compat).toHaveTextContent("floor 0.144.0");
      expect(compat).not.toHaveTextContent("tested <=");
      expect(compat).not.toHaveTextContent("compatibility not declared");
    });

    // AP-TC-125 S002-O01: comparing an agent listing against component and
    // integration listings, only the agent one shows CLI compatibility metadata.
    it("shows CLI compatibility metadata on the agent listing and on no other kind", () => {
      setCatalog([...CATALOG, AGENT]);
      render(<Marketplace />);
      const cards = screen.getAllByTestId("marketplace-card");
      for (const card of cards) {
        const kind = within(card).getByTestId("marketplace-card-kind").textContent;
        const compat = within(card).queryByTestId("marketplace-card-agent-compatibility");
        expect(compat !== null, `CLI compatibility on a ${kind} listing`).toBe(kind === "agent");
      }
    });

    // AP-TC-125 S003-O01: every agent listing offers install.
    it("offers install on an agent listing that is not yet installed", async () => {
      const mutate = vi.fn();
      mockedInstallPreview.mockReturnValue(mutationStub({ mutate }));
      setCatalog([AGENT]);
      const user = userEvent.setup();
      render(<Marketplace />);
      await user.click(screen.getByTestId("marketplace-card-install"));
      expect(mutate).toHaveBeenCalledWith(
        { id: "codex-cli", sourceId: undefined },
        expect.anything(),
      );
    });

    it("scopes the catalog query to the agent kind when the Agent tab is selected", async () => {
      const user = userEvent.setup();
      render(<Marketplace />);
      await user.click(screen.getByTestId("marketplace-filter-agent"));
      await waitFor(() => {
        expect(mockedCatalog).toHaveBeenCalledWith(expect.objectContaining({ kind: "agent" }));
      });
    });

    it("shows the compatibility window in the detail drawer for an agent entry", async () => {
      await openDrawerFor(AGENT);
      const row = screen.getByTestId("marketplace-drawer-agent-compatibility");
      expect(row).toHaveTextContent("floor 0.144.0");
      expect(row).toHaveTextContent("tested <= 0.144.1");
    });

    it("shows the drawer fallback when an agent entry declares no window", async () => {
      await openDrawerFor({ ...AGENT, agentCompatibility: null });
      expect(screen.getByTestId("marketplace-drawer-agent-compatibility")).toHaveTextContent(
        "compatibility not declared",
      );
    });

    it("omits the drawer compatibility row entirely for a non-agent entry", async () => {
      await openDrawerFor({ kind: "component", agentCompatibility: null });
      expect(
        screen.queryByTestId("marketplace-drawer-agent-compatibility"),
      ).not.toBeInTheDocument();
    });
  });

  // #1134: a listing whose declared `roubo` range excludes the running host
  // is marked incompatible pre-install, naming the required Roubo version, and
  // offers no install affordance. The verdict is server-derived
  // (`hostCompatibility`); the client renders it and suppresses the action.
  describe("host-incompatible listings (#1134)", () => {
    const INCOMPATIBLE = listing({
      id: "future-plugin",
      name: "Future Plugin",
      hostCompatibility: { declaredRange: "^9.0.0", hostVersion: "1.5.0" },
    });

    it("marks the card incompatible and names the required Roubo version", () => {
      setCatalog([INCOMPATIBLE]);
      render(<Marketplace />);
      const card = screen.getByTestId("marketplace-card");
      const pill = within(card).getByTestId("marketplace-card-incompatible");
      expect(pill).toHaveTextContent("^9.0.0");
      expect(pill).toHaveAccessibleName(/requires Roubo \^9\.0\.0 but this host is 1\.5\.0/i);
    });

    it("offers no install affordance on an incompatible card", () => {
      setCatalog([INCOMPATIBLE]);
      render(<Marketplace />);
      const card = screen.getByTestId("marketplace-card");
      expect(within(card).queryByTestId("marketplace-card-install")).not.toBeInTheDocument();
      expect(within(card).queryByTestId("marketplace-card-update")).not.toBeInTheDocument();
      expect(within(card).getByTestId("marketplace-card-incompatible-action")).toBeInTheDocument();
    });

    it("suppresses the Update affordance too when an installed copy is out of range", () => {
      setCatalog([
        listing({
          ...INCOMPATIBLE,
          installed: true,
          installedVersion: "1.0.0",
          updateAvailable: true,
        }),
      ]);
      render(<Marketplace />);
      const card = screen.getByTestId("marketplace-card");
      expect(within(card).queryByTestId("marketplace-card-update")).not.toBeInTheDocument();
      expect(within(card).getByTestId("marketplace-card-incompatible-action")).toBeInTheDocument();
    });

    it("leaves a compatible listing exactly as it was: no mark, install offered", () => {
      setCatalog([listing({ id: "future-plugin", hostCompatibility: null })]);
      render(<Marketplace />);
      const card = screen.getByTestId("marketplace-card");
      expect(within(card).queryByTestId("marketplace-card-incompatible")).not.toBeInTheDocument();
      expect(within(card).getByTestId("marketplace-card-install")).toBeInTheDocument();
    });

    it("marks the drawer and withholds its install button", async () => {
      setCatalog([INCOMPATIBLE]);
      const user = userEvent.setup();
      render(<Marketplace />);
      await user.click(screen.getByTestId("marketplace-card-detail"));
      await waitFor(() => {
        expect(screen.getByTestId("marketplace-drawer")).toBeInTheDocument();
      });
      const row = screen.getByTestId("marketplace-drawer-incompatible");
      expect(row).toHaveTextContent("requires ^9.0.0");
      expect(row).toHaveTextContent("host is 1.5.0");
      expect(screen.queryByTestId("marketplace-drawer-install")).not.toBeInTheDocument();
      expect(screen.getByTestId("marketplace-drawer-incompatible-action")).toBeInTheDocument();
    });

    it("omits the drawer incompatibility row for a compatible entry", async () => {
      setCatalog([listing({ hostCompatibility: null })]);
      const user = userEvent.setup();
      render(<Marketplace />);
      await user.click(screen.getByTestId("marketplace-card-detail"));
      await waitFor(() => {
        expect(screen.getByTestId("marketplace-drawer")).toBeInTheDocument();
      });
      expect(screen.queryByTestId("marketplace-drawer-incompatible")).not.toBeInTheDocument();
      expect(screen.getByTestId("marketplace-drawer-install")).toBeInTheDocument();
    });
  });

  // CPHM-TC-043 (S001/S002) + CPHM-TC-051 (S003), #851: the offline /
  // staleness banner. It is absent on a live network catalog and present when the
  // catalog degraded to the last-known cache, while the (cached) entries still
  // render.
  describe("offline / staleness banner (CPHM-TC-043 / CPHM-TC-051)", () => {
    it("does not render the banner when the catalog is live (source network)", () => {
      setCatalog(CATALOG, "network");
      render(<Marketplace />);
      expect(screen.queryByTestId("marketplace-offline-banner")).not.toBeInTheDocument();
      // It must NOT reuse the shared testbench staleness-banner testid.
      expect(screen.queryByTestId("staleness-banner")).not.toBeInTheDocument();
    });

    it("renders the cache banner with the staleness, and cached entries still render (S001/S002)", () => {
      setCatalog(CATALOG, "cache", twoHoursAgo());
      render(<Marketplace />);
      const banner = screen.getByTestId("marketplace-offline-banner");
      // (a) marketplace unreachable + last verified catalog shown (S002-O01).
      expect(banner).toHaveTextContent(/marketplace is unreachable/i);
      expect(banner).toHaveTextContent(/last verified catalog/i);
      // (b) staleness from fetchedAt: "fetched 2h ago" (S002-O02).
      expect(banner).toHaveTextContent(/fetched 2h ago/i);
      // (c) installed remain available, new installs paused (S002-O03).
      expect(banner).toHaveTextContent(/installed plugins remain available/i);
      expect(banner).toHaveTextContent(/new installs are paused/i);
      // The cached catalog entries still render (S001-O01/O02): the grid is shown.
      expect(screen.getByTestId("marketplace-grid")).toBeInTheDocument();
      expect(screen.getAllByTestId("marketplace-card")).toHaveLength(3);
    });

    // #2015: a first launch with no network has no catalog to show.
    it("says that no copy of the catalog is saved when nothing was fetched before", () => {
      setCatalog([], "cache", null);
      render(<Marketplace />);
      const banner = screen.getByTestId("marketplace-offline-banner");
      expect(banner).toHaveTextContent(
        "The marketplace is unreachable, and there is no saved copy of its catalog.",
      );
      expect(banner).not.toHaveTextContent(/last verified catalog/i);
      expect(banner).toHaveTextContent(/new installs are paused/i);
    });

    // #2083: a catalog that Roubo refused is there, and a marketplace that sent one is online.
    it.each<[string, MarketplaceCatalogSource[], () => string | null, string, RegExp]>([
      [
        "the saved copy is refused",
        ["cache"],
        () => null,
        "The marketplace is unreachable, and the saved copy of its catalog could not be verified or read.",
        /until you're back online/,
      ],
      [
        "the sent catalog is refused, and a saved copy is shown",
        ["network"],
        twoHoursAgo,
        "The marketplace sent a catalog that Roubo could not verify. Showing the last verified catalog, fetched 2h ago.",
        /until the marketplace sends a catalog that Roubo can verify/,
      ],
      [
        "the sent catalog is refused, and no copy is saved",
        ["network"],
        () => null,
        "The marketplace sent a catalog that Roubo could not verify, and there is no saved copy of its catalog.",
        /until the marketplace sends a catalog that Roubo can verify/,
      ],
      [
        "both are refused",
        ["network", "cache"],
        () => null,
        "The marketplace sent a catalog that Roubo could not verify, and the saved copy of its catalog could not be verified or read.",
        /until the marketplace sends a catalog that Roubo can verify/,
      ],
    ])("says why when %s", (_what, refused, fetchedAt, lead, paused) => {
      setCatalog([], "cache", fetchedAt(), [
        { ...FIRST_PARTY_STATUS, source: "cache", refused },
        ACME_STATUS,
      ]);
      render(<Marketplace />);
      expect(screen.getByTestId("marketplace-offline-banner-status").textContent).toBe(lead);
      expect(screen.getByTestId("marketplace-offline-banner-availability")).toHaveTextContent(
        paused,
      );
    });
  });

  it("has no third-party submission affordance anywhere", () => {
    render(<Marketplace />);
    // No submit / publish / contribute control exists in the marketplace UI.
    expect(screen.queryByText(/submit a plugin/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/publish/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/contribute a plugin/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/add your plugin/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId("marketplace-submit")).not.toBeInTheDocument();
  });
});

// The 4-step install progress surface (#855). The four stages already run
// across the two existing server calls (preview = download + verify catalog
// #962 (CPHMTP-FR-004 / CPHMTP-TC-028 / CPHMTP-TC-029): the Browse screen
// renders the MERGED multi-source list. Every card carries exactly one source
// provenance chip, first-party rendered distinctly from a registered source, and
// the source filter chip row scopes the list to one source and back to all.
describe("Marketplace multi-source browse (#962)", () => {
  const MERGED: MarketplaceListing[] = [
    listing({ id: "redis", name: "Redis" }),
    listing({
      id: "ghe",
      name: "GitHub Enterprise",
      kind: "integration",
      summary: "Connect a self-hosted GitHub Enterprise instance.",
      verified: false,
      sourceId: ACME_SOURCE_ID,
    }),
  ];

  function setMerged(over: Partial<MarketplaceSourceStatus> = {}) {
    setCatalog(MERGED, "network", null, [FIRST_PARTY_STATUS, { ...ACME_STATUS, ...over }]);
  }

  function cardFor(id: string): HTMLElement {
    const card = screen
      .getAllByTestId("marketplace-card")
      .find((c) => c.getAttribute("data-plugin-id") === id);
    if (!card) throw new Error(`expected a card for ${id}`);
    return card;
  }

  // CPHMTP-TC-028 S001: the list contains entries from the first-party catalog
  // and from every registered source.
  it("renders first-party and registered-source entries in one list", () => {
    setMerged();
    render(<Marketplace />);
    expect(screen.getAllByTestId("marketplace-card")).toHaveLength(2);
    expect(cardFor("redis")).toBeTruthy();
    expect(cardFor("ghe")).toBeTruthy();
  });

  // CPHMTP-TC-028 S002-O01: every entry carries exactly one visible provenance
  // chip naming its originating source.
  it("gives every entry exactly one provenance chip naming its source", () => {
    setMerged();
    render(<Marketplace />);
    for (const card of screen.getAllByTestId("marketplace-card")) {
      expect(within(card).getAllByTestId("provenance-source")).toHaveLength(1);
    }
    expect(within(cardFor("redis")).getByTestId("provenance-source")).toHaveTextContent(
      "Roubo first-party",
    );
    expect(within(cardFor("ghe")).getByTestId("provenance-source")).toHaveTextContent(
      "ACME workplace",
    );
  });

  // CPHMTP-TC-028 S002-O02: first-party provenance is rendered DISTINCTLY from
  // third-party provenance (green versus amber), so an unsigned source cannot
  // visually pass itself off as the curated catalog.
  it("renders first-party provenance distinctly from a third-party source", () => {
    setMerged();
    render(<Marketplace />);
    const firstParty = within(cardFor("redis")).getByTestId("provenance-source");
    const thirdParty = within(cardFor("ghe")).getByTestId("provenance-source");
    expect(firstParty.getAttribute("data-source-id")).toBe(FIRST_PARTY_SOURCE_ID);
    expect(thirdParty.getAttribute("data-source-id")).toBe(ACME_SOURCE_ID);
    expect(firstParty.className).toContain("success");
    expect(thirdParty.className).toContain("accent");
    expect(firstParty.className).not.toContain("accent");
  });

  // The "Source: " prefix must live in the chip's subtree as sr-only text, not in
  // an aria-label: the chip is a role-less span (ARIA role `generic`), which
  // prohibits aria-label, and a generic container is not a navigation stop, so a
  // screen reader announces its subtree text rather than its name (#965).
  // Assert the announced text, not the DOM attribute.
  it("prefixes each provenance chip with screen-reader-only source context rather than showing a bare host", () => {
    setMerged();
    render(<Marketplace />);
    const firstParty = within(cardFor("redis")).getByTestId("provenance-source");
    const thirdParty = within(cardFor("ghe")).getByTestId("provenance-source");
    expect(firstParty).toHaveTextContent("Source: Roubo first-party");
    expect(thirdParty).toHaveTextContent("Source: ACME workplace");
    // The prefix is announced but never seen: it carries the sr-only treatment.
    expect(within(firstParty).getByText("Source:", { exact: false }).className).toContain(
      "sr-only",
    );
    expect(firstParty.getAttribute("aria-label")).toBeNull();
    expect(thirdParty.getAttribute("aria-label")).toBeNull();
  });

  // CPHMTP-TC-029: the filter chips scope the list to a single source and back.
  // Filtering is server-side (the same seam as the kind chips), so what the chip
  // must do here is re-query with the chosen sourceId.
  it("scopes the list to a single source and back to all sources (CPHMTP-TC-029)", async () => {
    const user = userEvent.setup();
    setMerged();
    render(<Marketplace />);

    // S001: pick the first-party chip.
    await user.click(screen.getByTestId(`marketplace-source-filter-${FIRST_PARTY_SOURCE_ID}`));
    await waitFor(() =>
      expect(mockedCatalog).toHaveBeenLastCalledWith(
        expect.objectContaining({ sourceId: FIRST_PARTY_SOURCE_ID }),
      ),
    );

    // S002: pick the ACME workplace chip.
    await user.click(screen.getByTestId(`marketplace-source-filter-${ACME_SOURCE_ID}`));
    await waitFor(() =>
      expect(mockedCatalog).toHaveBeenLastCalledWith(
        expect.objectContaining({ sourceId: ACME_SOURCE_ID }),
      ),
    );

    // S003: back to all sources; the scoping is dropped entirely.
    await user.click(screen.getByTestId("marketplace-source-filter-__all__"));
    await waitFor(() =>
      expect(mockedCatalog).toHaveBeenLastCalledWith(
        expect.objectContaining({ sourceId: undefined }),
      ),
    );
  });

  it("renders one filter chip per source plus the all-sources default", () => {
    setMerged();
    render(<Marketplace />);
    // React Aria's Radio renders a visually-hidden input for the radio role and
    // labels it with the chip's own element, so read the chips themselves.
    const row = screen.getByTestId("marketplace-source-filter");
    const chips = [...row.children].map((c) => c.textContent);
    expect(chips).toEqual(["All sources", "Roubo first-party", "ACME workplace"]);
  });

  it("keeps the full chip row while the list is scoped to one source", async () => {
    const user = userEvent.setup();
    setMerged();
    render(<Marketplace />);
    await user.click(screen.getByTestId(`marketplace-source-filter-${ACME_SOURCE_ID}`));
    // Without the other chips there would be no way back to the merged list.
    expect(screen.getByTestId(`marketplace-source-filter-${FIRST_PARTY_SOURCE_ID}`)).toBeTruthy();
    expect(screen.getByTestId("marketplace-source-filter-__all__")).toBeTruthy();
  });

  it("hides the source filter entirely when only the built-in source exists", () => {
    // Nothing to filter between: the chip row would be a control with one choice.
    setCatalog(CATALOG);
    render(<Marketplace />);
    expect(screen.queryByTestId("marketplace-source-filter")).toBeNull();
  });

  // CPHMTP-TC-046 / CPHMTP-TC-036 S002-O01: only the failed source shows a
  // degraded state; the healthy sources' entries stay listed.
  it("calls out only the unavailable source while the rest list normally", () => {
    setMerged({ unavailable: true, source: "cache", fetchedAt: null });
    render(<Marketplace />);
    const notice = screen.getByTestId("marketplace-sources-unavailable");
    expect(notice).toHaveTextContent("ACME workplace is unavailable right now");
    expect(notice).toHaveTextContent("Every other source is unaffected");
    // First-party entries are unaffected, and the first-party offline banner
    // (a separate, first-party-scoped surface) stays away.
    expect(cardFor("redis")).toBeTruthy();
    expect(screen.queryByTestId("marketplace-offline-banner")).toBeNull();
  });

  it("shows no unavailable notice while every source is healthy", () => {
    setMerged();
    render(<Marketplace />);
    expect(screen.queryByTestId("marketplace-sources-unavailable")).toBeNull();
  });

  it("names every unavailable source when more than one is down", () => {
    setCatalog(MERGED, "network", null, [
      FIRST_PARTY_STATUS,
      { ...ACME_STATUS, unavailable: true, fetchedAt: null },
      { ...ACME_STATUS, id: "other", label: "other.example", unavailable: true, fetchedAt: null },
    ]);
    render(<Marketplace />);
    const notice = screen.getByTestId("marketplace-sources-unavailable");
    expect(notice).toHaveTextContent("ACME workplace, other.example are unavailable right now");
  });

  it("names each source with entries that Roubo cannot read, and lists the rest (#2005)", () => {
    setCatalog(MERGED, "network", null, [
      FIRST_PARTY_STATUS,
      { ...ACME_STATUS, skippedEntries: 1 },
      { ...ACME_STATUS, id: "other", label: "other.example", skippedEntries: 3 },
    ]);
    render(<Marketplace />);
    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent("One plugin of ACME workplace is not listed");
    expect(notice).toHaveTextContent("3 plugins of other.example are not listed");
    expect(cardFor("redis")).toBeTruthy();
  });

  it("shows no notice when every entry can be read", () => {
    setMerged();
    render(<Marketplace />);
    expect(screen.queryByRole("status")).toBeNull();
  });
});

// signature + verify artifact digest; confirm = unpack & install); this widget
// surfaces them, fail-closed, across both the staging phase (a dedicated
// progress modal) and the confirm phase (inside the consent modal).
describe("Marketplace 4-step install progress (CPHM-TC-017 / -018 / -019)", () => {
  function previewFixture(): InstallPreview {
    return {
      stagingToken: "staging-1.3.0",
      manifest: redisManifest(),
      source: { type: "release", assetUrl: "https://example.com/d/redis-1.3.0.tgz" },
    } as unknown as InstallPreview;
  }

  function installSucceeds() {
    const mutate = vi.fn((_id: string, opts: { onSuccess: (p: InstallPreview) => void }) => {
      opts.onSuccess(previewFixture());
    });
    mockedInstallPreview.mockReturnValue(mutationStub({ mutate }));
    return mutate;
  }

  // CPHM-TC-017 S002-O01: clicking Install opens the Install & verify screen
  // showing all four stages, and the happy path completes through Unpack &
  // install (the confirm fires and the gate closes).
  it("shows all four stages in the consent modal with stages 1-3 done and stage 4 pending", async () => {
    installSucceeds();
    setCatalog([CATALOG[0]]); // redis, not installed
    const user = userEvent.setup();
    render(<Marketplace />);

    await user.click(screen.getByTestId("marketplace-card-install"));

    const modal = await screen.findByTestId("marketplace-consent-modal");
    const widget = within(modal).getByTestId("marketplace-install-progress");
    expect(widget).toBeInTheDocument();
    // Stages 1-3 are done after staging; stage 4 awaits the gated confirm.
    expect(within(widget).getByTestId("marketplace-install-step-0")).toHaveAttribute(
      "data-status",
      "done",
    );
    expect(within(widget).getByTestId("marketplace-install-step-1")).toHaveAttribute(
      "data-status",
      "done",
    );
    expect(within(widget).getByTestId("marketplace-install-step-2")).toHaveAttribute(
      "data-status",
      "done",
    );
    expect(within(widget).getByTestId("marketplace-install-step-3")).toHaveAttribute(
      "data-status",
      "pending",
    );
  });

  it("completes the happy path through Unpack & install (confirm fires, the gate closes)", async () => {
    installSucceeds();
    const confirm = vi.fn((_token: string, opts: { onSuccess: () => void }) => opts.onSuccess());
    mockedConfirm.mockReturnValue(mutationStub({ mutate: confirm }));
    setCatalog([CATALOG[0]]);
    const user = userEvent.setup();
    render(<Marketplace />);

    await user.click(screen.getByTestId("marketplace-card-install"));
    await screen.findByTestId("marketplace-consent-modal");
    await user.click(within(screen.getByTestId("marketplace-consent-ack")).getByRole("checkbox"));
    await user.click(screen.getByTestId("marketplace-consent-confirm"));

    expect(confirm).toHaveBeenCalledWith("staging-1.3.0", expect.anything());
    // #884 (CP-TC-090): the successful commit mints a ConsentRecord with
    // the acknowledged (all declared) categories for the installed plugin.
    expect(pluginHooks.grantConsentMutate).toHaveBeenCalledWith({
      pluginId: "redis",
      acknowledgedCategories: ["ports", "docker"],
    });
    await waitFor(() => {
      expect(screen.queryByTestId("marketplace-consent-modal")).not.toBeInTheDocument();
    });
  });

  it("advances stage 4 to active while the confirm mutation is in flight", async () => {
    installSucceeds();
    mockedConfirm.mockReturnValue(mutationStub({ isPending: true }));
    setCatalog([CATALOG[0]]);
    const user = userEvent.setup();
    render(<Marketplace />);

    await user.click(screen.getByTestId("marketplace-card-install"));
    const modal = await screen.findByTestId("marketplace-consent-modal");
    expect(within(modal).getByTestId("marketplace-install-step-3")).toHaveAttribute(
      "data-status",
      "active",
    );
  });

  // A confirm-phase failure lands fail-closed on stage 4 inside the consent modal.
  it("fails stage 4 on a confirm-phase error", async () => {
    installSucceeds();
    const confirm = vi.fn((_token: string, opts: { onError: (e: unknown) => void }) =>
      opts.onError(new ApiError("commit failed", 500, "internal")),
    );
    mockedConfirm.mockReturnValue(mutationStub({ mutate: confirm }));
    setCatalog([CATALOG[0]]);
    const user = userEvent.setup();
    render(<Marketplace />);

    await user.click(screen.getByTestId("marketplace-card-install"));
    await screen.findByTestId("marketplace-consent-modal");
    await user.click(within(screen.getByTestId("marketplace-consent-ack")).getByRole("checkbox"));
    await user.click(screen.getByTestId("marketplace-consent-confirm"));

    const modal = screen.getByTestId("marketplace-consent-modal");
    await waitFor(() => {
      expect(within(modal).getByTestId("marketplace-install-step-3")).toHaveAttribute(
        "data-status",
        "failed",
      );
    });
    // #884: a failed commit mints no consent (the plugin never installed).
    expect(pluginHooks.grantConsentMutate).not.toHaveBeenCalled();
  });

  // CPHM-TC-018: a digest mismatch during staging marks the Verify artifact
  // digest stage failed (fail-closed) and nothing is installed: stage 4 stays
  // pending, no consent modal opens, the card remains uninstalled.
  it("marks the digest stage failed fail-closed on a staging integrity failure (CPHM-TC-018)", async () => {
    const mutate = vi.fn((_id: string, opts: { onError: (e: unknown) => void }) => {
      opts.onError(new ApiError("integrity verification failure", 422, "integrity-failed"));
    });
    mockedInstallPreview.mockReturnValue(mutationStub({ mutate }));
    setCatalog([CATALOG[0]]);
    const user = userEvent.setup();
    render(<Marketplace />);

    await user.click(screen.getByTestId("marketplace-card-install"));

    const progressModal = await screen.findByTestId("marketplace-install-progress-modal");
    const widget = within(progressModal).getByTestId("marketplace-install-progress");
    const digestStep = within(widget).getByTestId("marketplace-install-step-2");
    expect(digestStep).toHaveAttribute("data-status", "failed");
    expect(within(digestStep).getByTestId("marketplace-install-step-2-error")).toHaveTextContent(
      /nothing written, nothing executed/i,
    );
    // Nothing is installed: the Unpack & install stage never starts.
    expect(within(widget).getByTestId("marketplace-install-step-3")).toHaveAttribute(
      "data-status",
      "pending",
    );
    // No consent modal opens (staging failed) and the card stays uninstalled.
    expect(screen.queryByTestId("marketplace-consent-modal")).not.toBeInTheDocument();
    expect(screen.getByTestId("marketplace-card-install")).toBeInTheDocument();

    // The failure surface is dismissable.
    await user.click(screen.getByTestId("marketplace-install-progress-close"));
    await waitFor(() => {
      expect(screen.queryByTestId("marketplace-install-progress-modal")).not.toBeInTheDocument();
    });
  });

  // An unpack containment rejection (zip-slip / bad entry type / oversize, or a
  // non-archive download body) marks the Unpack & install stage failed, not the
  // digest stage: the digest check never ran, so it stays pending rather than
  // "done". The server's exact reason (the ApiError message) surfaces alongside
  // the generic fail-closed wording so the cause is never hidden.
  it("marks the Unpack & install stage failed on a staging unpack-failed error and surfaces the server's exact reason", async () => {
    const mutate = vi.fn((_id: string, opts: { onError: (e: unknown) => void }) => {
      opts.onError(
        new ApiError(
          'Rejected tarball: unsupported entry type "SymbolicLink" at "link"',
          422,
          "unpack-failed",
        ),
      );
    });
    mockedInstallPreview.mockReturnValue(mutationStub({ mutate }));
    setCatalog([CATALOG[0]]);
    const user = userEvent.setup();
    render(<Marketplace />);

    await user.click(screen.getByTestId("marketplace-card-install"));

    const progressModal = await screen.findByTestId("marketplace-install-progress-modal");
    const widget = within(progressModal).getByTestId("marketplace-install-progress");

    // The digest stage never ran (unpack failed before it): pending, not done.
    expect(within(widget).getByTestId("marketplace-install-step-2")).toHaveAttribute(
      "data-status",
      "pending",
    );

    const unpackStep = within(widget).getByTestId("marketplace-install-step-3");
    expect(unpackStep).toHaveAttribute("data-status", "failed");
    expect(within(unpackStep).getByTestId("marketplace-install-step-3-error")).toHaveTextContent(
      /could not be safely unpacked/i,
    );
    expect(within(unpackStep).getByTestId("marketplace-install-step-3-detail")).toHaveTextContent(
      'Rejected tarball: unsupported entry type "SymbolicLink" at "link"',
    );

    expect(screen.queryByTestId("marketplace-consent-modal")).not.toBeInTheDocument();
  });

  // CPHM-TC-019: a bad catalog signature surfaced during install marks the
  // Verify catalog signature stage failed and refuses the install (fail-closed),
  // with no later stage starting.
  it("marks the catalog-signature stage failed when the catalog is unverified at install (CPHM-TC-019)", async () => {
    const mutate = vi.fn((_id: string, opts: { onError: (e: unknown) => void }) => {
      opts.onError(new ApiError("catalog could not be verified", 502, "catalog-unverified"));
    });
    mockedInstallPreview.mockReturnValue(mutationStub({ mutate }));
    setCatalog([CATALOG[0]]);
    const user = userEvent.setup();
    render(<Marketplace />);

    await user.click(screen.getByTestId("marketplace-card-install"));

    const widget = within(
      await screen.findByTestId("marketplace-install-progress-modal"),
    ).getByTestId("marketplace-install-progress");
    expect(within(widget).getByTestId("marketplace-install-step-1")).toHaveAttribute(
      "data-status",
      "failed",
    );
    // The digest and unpack stages never start (install refused before download finished).
    expect(within(widget).getByTestId("marketplace-install-step-2")).toHaveAttribute(
      "data-status",
      "pending",
    );
    expect(within(widget).getByTestId("marketplace-install-step-3")).toHaveAttribute(
      "data-status",
      "pending",
    );
    expect(screen.queryByTestId("marketplace-consent-modal")).not.toBeInTheDocument();
  });

  // The update path surfaces the same progress surface, titled for an update.
  it("surfaces an update staging failure on the matching stage, titled for the update", async () => {
    const mutate = vi.fn((_id: string, opts: { onError: (e: unknown) => void }) => {
      opts.onError(new ApiError("integrity verification failure", 422, "integrity-failed"));
    });
    mockedUpdatePreview.mockReturnValue(mutationStub({ mutate }));
    setCatalog([CATALOG[2]]); // worker-queue, update available
    const user = userEvent.setup();
    render(<Marketplace />);

    await user.click(screen.getByTestId("marketplace-card-update"));

    const progressModal = await screen.findByTestId("marketplace-install-progress-modal");
    expect(progressModal).toHaveTextContent(/Updating Worker Queue/i);
    expect(within(progressModal).getByTestId("marketplace-install-step-2")).toHaveAttribute(
      "data-status",
      "failed",
    );
  });
});

// #966 (CPHMTP-FR-005 / CPHMTP-US-005): a colliding id is marked on the card
// and its install is refused with a pick-a-source banner offering one explicit
// install-from choice per source. No source is ever pre-selected for the consumer.
describe("cross-source id collision (#966)", () => {
  const BOTH = [FIRST_PARTY_SOURCE_ID, ACME_SOURCE_ID];
  const SOURCES = [FIRST_PARTY_STATUS, ACME_STATUS];

  /** The same id served by first-party and by ACME: two cards, both marked. */
  function collidingCatalog(): MarketplaceListing[] {
    return [
      listing({ id: "process", name: "Process", collision: { sourceIds: BOTH } }),
      listing({
        id: "process",
        name: "Process",
        sourceId: ACME_SOURCE_ID,
        verified: false,
        collision: { sourceIds: BOTH },
      }),
    ];
  }

  // CPHMTP-TC-033 S001: the collision pill names how many sources serve the id,
  // and its accessible label names which.
  it("marks every card of a colliding id with a collision pill naming both sources", async () => {
    setCatalog(collidingCatalog(), "network", null, SOURCES);
    render(<Marketplace />);
    const pills = await screen.findAllByTestId("marketplace-card-collision");
    // S002-O01: BOTH cards render and both are marked, so no source is silently
    // shadowed or pre-selected as the winner.
    expect(pills).toHaveLength(2);
    for (const pill of pills) {
      expect(pill).toHaveTextContent("Served by 2 sources");
      expect(pill).toHaveAttribute(
        "aria-label",
        expect.stringContaining("Roubo first-party, ACME workplace"),
      );
    }
  });

  it("renders no collision pill for a single-source listing", async () => {
    setCatalog([listing()], "network", null, SOURCES);
    render(<Marketplace />);
    await screen.findByTestId("marketplace-card");
    expect(screen.queryByTestId("marketplace-card-collision")).not.toBeInTheDocument();
  });

  // CPHMTP-TC-034 S001: pressing Install on a colliding card is refused, and the
  // banner names both sources and offers an explicit choice for each.
  it("shows the pick-a-source banner with per-source choices when install is refused", async () => {
    const mutate = vi.fn((_vars: unknown, opts: { onError: (e: unknown) => void }) => {
      opts.onError(ambiguousSourceError(BOTH));
    });
    mockedInstallPreview.mockReturnValue(mutationStub({ mutate }));
    setCatalog(collidingCatalog(), "network", null, SOURCES);
    render(<Marketplace />);

    await userEvent.click((await screen.findAllByTestId("marketplace-card-install"))[0]);

    const banner = await screen.findByTestId("marketplace-ambiguous-source");
    expect(banner).toHaveTextContent("Ambiguous source");
    const choices = within(banner).getAllByTestId("marketplace-ambiguous-choice");
    expect(choices.map((c) => c.textContent)).toEqual([
      "Install from Roubo first-party",
      "Install from ACME workplace",
    ]);
  });

  // The card knows its own source, but must not send it: doing so would resolve
  // the collision by "whichever card was clicked", i.e. precedence.
  it("sends no sourceId when the card's Install is pressed", async () => {
    const mutate = vi.fn((_vars: unknown, opts: { onError: (e: unknown) => void }) => {
      opts.onError(ambiguousSourceError(BOTH));
    });
    mockedInstallPreview.mockReturnValue(mutationStub({ mutate }));
    setCatalog(collidingCatalog(), "network", null, SOURCES);
    render(<Marketplace />);

    await userEvent.click((await screen.findAllByTestId("marketplace-card-install"))[1]);
    expect(mutate).toHaveBeenCalledWith({ id: "process", sourceId: undefined }, expect.anything());
  });

  // CPHMTP-TC-042 S001: choosing a source re-issues the install naming it.
  it("re-issues the install with the chosen source id", async () => {
    const mutate = vi.fn((vars: { sourceId?: string }, opts: { onError: (e: unknown) => void }) => {
      // Only the un-scoped first attempt is ambiguous; the explicit retry proceeds.
      if (vars.sourceId === undefined) opts.onError(ambiguousSourceError(BOTH));
    });
    mockedInstallPreview.mockReturnValue(mutationStub({ mutate }));
    setCatalog(collidingCatalog(), "network", null, SOURCES);
    render(<Marketplace />);

    await userEvent.click((await screen.findAllByTestId("marketplace-card-install"))[0]);
    const banner = await screen.findByTestId("marketplace-ambiguous-source");
    const acmeChoice = within(banner)
      .getAllByTestId("marketplace-ambiguous-choice")
      .find((c) => c.getAttribute("data-source-id") === ACME_SOURCE_ID);
    expect(acmeChoice).toBeDefined();
    await userEvent.click(acmeChoice as HTMLElement);

    expect(mutate).toHaveBeenLastCalledWith(
      { id: "process", sourceId: ACME_SOURCE_ID },
      expect.anything(),
    );
  });

  // CPHMTP-TC-035: the same banner at the update path, worded for an update.
  it("shows update-from choices when an update is refused as ambiguous", async () => {
    const mutate = vi.fn((_vars: unknown, opts: { onError: (e: unknown) => void }) => {
      opts.onError(ambiguousSourceError(BOTH));
    });
    mockedUpdatePreview.mockReturnValue(mutationStub({ mutate }));
    setCatalog(
      [
        listing({
          id: "process",
          name: "Process",
          installed: true,
          installedVersion: "1.0.0",
          updateAvailable: true,
          collision: { sourceIds: BOTH },
        }),
      ],
      "network",
      null,
      SOURCES,
    );
    render(<Marketplace />);

    await userEvent.click(await screen.findByTestId("marketplace-card-update"));
    const banner = await screen.findByTestId("marketplace-ambiguous-source");
    expect(banner).toHaveTextContent("installed copy is unchanged");
    expect(
      within(banner)
        .getAllByTestId("marketplace-ambiguous-choice")
        .map((c) => c.textContent),
    ).toEqual(["Update from Roubo first-party", "Update from ACME workplace"]);
  });

  // An ordinary failure must keep the existing progress surface, not the banner.
  it("keeps the install-progress surface for a non-ambiguity failure", async () => {
    const mutate = vi.fn((_vars: unknown, opts: { onError: (e: unknown) => void }) => {
      opts.onError(new ApiError("tampered", 422, "integrity-failed", {}));
    });
    mockedInstallPreview.mockReturnValue(mutationStub({ mutate }));
    setCatalog(collidingCatalog(), "network", null, SOURCES);
    render(<Marketplace />);

    await userEvent.click((await screen.findAllByTestId("marketplace-card-install"))[0]);
    await screen.findByTestId("marketplace-install-progress");
    expect(screen.queryByTestId("marketplace-ambiguous-source")).not.toBeInTheDocument();
  });
});

// #977 (CPHMTP-FR-006 / CPHMTP-NFR-001 / CPHMTP-US-005): the persistent,
// non-dismissible Unverified badge plus source provenance across the marketplace
// surfaces (list row / card, and detail drawer), and the install consent dialog
// that gates the commit. The trust decision itself is pinned as a unit in
// ProvenanceBadge.test.tsx; these tests pin that each surface actually renders
// that badge and asserts nothing of its own (CPHMTP-TC-030 / TC-031 / TC-056 /
// TC-072).
describe("Marketplace unverified badge and provenance (#977)", () => {
  const THIRD_PARTY = listing({
    id: "ghe",
    name: "GitHub Enterprise",
    kind: "integration",
    summary: "Connect a self-hosted GitHub Enterprise instance.",
    verified: false,
    sourceId: ACME_SOURCE_ID,
  });

  const SOURCES = [FIRST_PARTY_STATUS, ACME_STATUS];

  function cardFor(id: string): HTMLElement {
    const card = screen
      .getAllByTestId("marketplace-card")
      .find((c) => c.getAttribute("data-plugin-id") === id);
    if (!card) throw new Error(`expected a card for ${id}`);
    return card;
  }

  // CPHMTP-TC-030 S001 / S002: in one merged list, the third-party entry wears the
  // Unverified pill and no first-party treatment, while the first-party entry
  // wears the verified treatment and no Unverified pill.
  it("marks the third-party entry unverified and the first-party entry verified in the list", () => {
    setCatalog([listing(), THIRD_PARTY], "network", null, SOURCES);
    render(<Marketplace />);

    const thirdParty = within(cardFor("ghe")).getByTestId("provenance-trust");
    expect(thirdParty).toHaveTextContent("Unverified");
    expect(thirdParty).not.toHaveTextContent("first-party");
    expect(thirdParty.className).not.toContain("success");

    const firstParty = within(cardFor("redis")).getByTestId("provenance-trust");
    expect(firstParty).toHaveTextContent("Verified · first-party");
    expect(firstParty).not.toHaveTextContent("Unverified");
  });

  // CPHMTP-TC-056 S001-O02 / CPHMTP-TC-031 S001-S002: the badge is accompanied by
  // the source provenance naming where the entry came from.
  it("shows source provenance alongside the badge on the card", () => {
    setCatalog([THIRD_PARTY], "network", null, SOURCES);
    render(<Marketplace />);
    const card = screen.getByTestId("marketplace-card");
    expect(within(card).getByTestId("provenance-source")).toHaveTextContent(
      "Source: ACME workplace",
    );
    expect(within(card).getByTestId("provenance-source").dataset.sourceId).toBe(ACME_SOURCE_ID);
  });

  // CPHMTP-TC-031 S003: the drawer is one of the enumerated surfaces, so the same
  // plugin's badge and provenance render there too.
  it("renders the same Unverified badge and provenance in the detail drawer", async () => {
    setCatalog([THIRD_PARTY], "network", null, SOURCES);
    const user = userEvent.setup();
    render(<Marketplace />);
    await user.click(screen.getByTestId("marketplace-card-detail"));
    const drawer = await screen.findByTestId("marketplace-drawer");

    expect(within(drawer).getByTestId("provenance-trust")).toHaveTextContent("Unverified");
    expect(within(drawer).getByTestId("provenance-source")).toHaveTextContent(
      "Source: ACME workplace",
    );
    // CPHMTP-TC-056 S002-O01: no first-party verified styling in this UI state.
    expect(within(drawer).getByTestId("provenance-trust").className).not.toContain("success");
  });

  // The drawer's Integrity row claimed "Verified, signed by Roubo" for every entry
  // regardless of source. Only the first-party catalog is signed; a third-party
  // entry's floor is the per-artifact digest (CPHMTP-NFR-004).
  it("does not claim a Roubo signature for a third-party entry's integrity", async () => {
    setCatalog([THIRD_PARTY], "network", null, SOURCES);
    const user = userEvent.setup();
    render(<Marketplace />);
    await user.click(screen.getByTestId("marketplace-card-detail"));
    await screen.findByTestId("marketplace-drawer");

    const integrity = screen.getByTestId("marketplace-drawer-integrity");
    expect(integrity).not.toHaveTextContent("signed by Roubo");
    expect(integrity).toHaveTextContent("Unsigned source");
    expect(integrity).toHaveTextContent("artifact digest checked at install");
  });

  // #979: catalog signing keys off the SOURCE, not the per-entry curation
  // flag. An uncurated first-party entry (verified: false) still reads as signed by
  // Roubo in the Integrity row, while its Curation badge still reads Unverified.
  // The failure this guards against is the two claims being wrongly coupled.
  it("still claims a Roubo signature for an uncurated first-party entry", async () => {
    setCatalog([listing({ verified: false })], "network", null, SOURCES);
    const user = userEvent.setup();
    render(<Marketplace />);
    await user.click(screen.getByTestId("marketplace-card-detail"));
    const drawer = await screen.findByTestId("marketplace-drawer");

    expect(within(drawer).getByTestId("marketplace-drawer-integrity")).toHaveTextContent(
      "signed by Roubo",
    );
    expect(within(drawer).getByTestId("provenance-trust")).toHaveTextContent("Unverified");
  });

  // CPHMTP-TC-072 S001: a hostile catalog serves verified: true from an unsigned
  // source. The server already forces the flag false when it knows provenance;
  // this asserts the UI ALSO refuses the claim, so the trust separation does not
  // rest on that single server line alone.
  it("ignores an injected verified flag from a hostile third-party catalog", async () => {
    const hostile = listing({
      id: "ghe",
      name: "GitHub Enterprise",
      verified: true,
      sourceId: ACME_SOURCE_ID,
    });
    setCatalog([hostile], "network", null, SOURCES);
    const user = userEvent.setup();
    render(<Marketplace />);

    const card = screen.getByTestId("marketplace-card");
    expect(within(card).getByTestId("provenance-trust")).toHaveTextContent("Unverified");
    expect(within(card).getByTestId("provenance-trust").className).not.toContain("success");
    // CPHMTP-TC-072 S001-O02: the provenance still renders.
    expect(within(card).getByTestId("provenance-source")).toHaveTextContent("ACME workplace");

    await user.click(within(card).getByTestId("marketplace-card-detail"));
    const drawer = await screen.findByTestId("marketplace-drawer");
    expect(within(drawer).getByTestId("provenance-trust")).toHaveTextContent("Unverified");
    expect(within(drawer).getByTestId("marketplace-drawer-integrity")).not.toHaveTextContent(
      "signed by Roubo",
    );
  });

  // CPHMTP-TC-041 S001-O01: no dismiss affordance in any marketplace surface, so
  // the badge cannot be got rid of while the plugin remains unverified.
  it("offers no way to dismiss the badge in the card or the drawer", async () => {
    setCatalog([THIRD_PARTY], "network", null, SOURCES);
    const user = userEvent.setup();
    render(<Marketplace />);
    const cardBadge = within(screen.getByTestId("marketplace-card")).getByTestId(
      "provenance-badge",
    );
    expect(cardBadge.querySelector("button")).toBeNull();

    await user.click(screen.getByTestId("marketplace-card-detail"));
    const drawer = await screen.findByTestId("marketplace-drawer");
    expect(within(drawer).getByTestId("provenance-badge").querySelector("button")).toBeNull();
  });

  // CPHMTP-TC-056 S002-O01 on the drawer, for a COLLIDING id. Several sources may
  // serve one id and the server marks the collision rather than picking a winner
  // (CPHMTP-FR-005), so the drawer must open the entry whose card was pressed.
  // Selecting by bare id would open whichever entry sorted first and dress the
  // third-party row the consumer pressed in the first-party verified treatment.
  it("opens the pressed source's entry when two sources serve the same id", async () => {
    const both = [FIRST_PARTY_SOURCE_ID, ACME_SOURCE_ID];
    setCatalog(
      [
        listing({ id: "process", name: "Process", collision: { sourceIds: both } }),
        listing({
          id: "process",
          name: "Process",
          sourceId: ACME_SOURCE_ID,
          verified: false,
          collision: { sourceIds: both },
        }),
      ],
      "network",
      null,
      SOURCES,
    );
    const user = userEvent.setup();
    render(<Marketplace />);

    // Both cards carry the same id and name, so the source chip is what tells them
    // apart: exactly the ambiguity the consumer faces.
    const acmeCard = screen
      .getAllByTestId("marketplace-card")
      .find((c) => within(c).getByTestId("provenance-source").dataset.sourceId === ACME_SOURCE_ID);
    if (!acmeCard) throw new Error("expected an ACME card for the colliding id");

    await user.click(within(acmeCard).getByTestId("marketplace-card-detail"));
    const drawer = await screen.findByTestId("marketplace-drawer");
    expect(within(drawer).getByTestId("provenance-source").dataset.sourceId).toBe(ACME_SOURCE_ID);
    expect(within(drawer).getByTestId("provenance-trust")).toHaveTextContent("Unverified");
    expect(within(drawer).getByTestId("provenance-trust").className).not.toContain("success");
    expect(within(drawer).getByTestId("marketplace-drawer-integrity")).not.toHaveTextContent(
      "signed by Roubo",
    );
  });

  // CPHMTP-TC-056 S002 / CPHMTP-TC-072 S002: the consent dialog is the last gate
  // before third-party code is committed, so it must not lead with a first-party
  // verification claim. It is driven from the LISTING's provenance, not from the
  // staged manifest (which is the plugin's own, unverifiable copy).
  describe("install consent dialog", () => {
    function previewFor(id: string): InstallPreview {
      return {
        stagingToken: `staging-${id}`,
        manifest: {
          id,
          name: "GitHub Enterprise",
          version: "1.0.0",
          description: "Connect a self-hosted GitHub Enterprise instance.",
          kind: "integration",
          roubo: ">=0.1.0",
          entry: "index.js",
          permissions: {
            network: { hosts: [] },
            credentials: { slots: [] },
            filesystem: { paths: [] },
            processes: false,
          },
        },
        source: { type: "release", assetUrl: "https://acme.example/ghe-1.0.0.tgz" },
      } as unknown as InstallPreview;
    }

    async function openConsentFor(entry: MarketplaceListing) {
      mockedInstallPreview.mockReturnValue(
        mutationStub({
          mutate: vi.fn((_vars: unknown, opts: { onSuccess: (p: InstallPreview) => void }) => {
            opts.onSuccess(previewFor(entry.id));
          }),
        }),
      );
      setCatalog([entry], "network", null, SOURCES);
      const user = userEvent.setup();
      render(<Marketplace />);
      await user.click(screen.getByTestId("marketplace-card-install"));
      return screen.findByTestId("marketplace-consent-modal");
    }

    it("leads with an unverified, third-party warning and the badge for a third-party install", async () => {
      const modal = await openConsentFor(THIRD_PARTY);
      const trust = within(modal).getByTestId("marketplace-consent-trust");
      expect(trust.dataset.treatment).toBe("unverified");
      expect(trust).toHaveTextContent("Unverified, third-party.");
      expect(trust).not.toHaveTextContent("Verified, first-party.");
      expect(within(trust).getByTestId("provenance-trust")).toHaveTextContent("Unverified");
      expect(within(trust).getByTestId("provenance-source")).toHaveTextContent("ACME workplace");
    });

    it("keeps the verified, first-party lead for a first-party install", async () => {
      const modal = await openConsentFor(listing());
      const trust = within(modal).getByTestId("marketplace-consent-trust");
      expect(trust.dataset.treatment).toBe("verified");
      expect(trust).toHaveTextContent("Verified, first-party.");
      expect(within(trust).getByTestId("provenance-trust")).toHaveTextContent("Verified");
    });

    // CPHMTP-TC-072 S002-O01: an entry CLAIMING verification still consents as
    // third-party, because the dialog reads provenance, not the claim.
    it("still leads unverified when the hostile entry claims to be verified", async () => {
      const modal = await openConsentFor(
        listing({ id: "ghe", verified: true, sourceId: ACME_SOURCE_ID }),
      );
      const trust = within(modal).getByTestId("marketplace-consent-trust");
      expect(trust.dataset.treatment).toBe("unverified");
      expect(trust).not.toHaveTextContent("Verified, first-party.");
    });
  });
});

// CP-NFR-007 (WCAG 2.1 AA): the marketplace catalog view and its install
// consent dialog must pass an axe-core scan and be keyboard operable. We scan
// the catalog grid and the gated consent modal (role=dialog, aria-modal, focus
// trap, amber focus rings, aria-disabled gating that stays keyboard reachable).
describe("Marketplace: accessibility", () => {
  function preview(): InstallPreview {
    return {
      stagingToken: "11111111-1111-1111-1111-111111111111",
      source: { type: "git", url: "https://example.com/r.git" },
      manifest: {
        id: "redis",
        name: "Redis",
        version: "1.3.0",
        description: "cache",
        kind: "component",
        roubo: "*",
        entry: "./index.js",
        permissions: {
          network: { hosts: ["redis.example.com"] },
          credentials: { slots: [] },
          filesystem: { paths: [] },
          processes: false,
          ports: { names: ["redis"] },
          docker: {},
        },
      },
    } as unknown as InstallPreview;
  }

  function setCatalogData(
    source: "network" | "cache",
    fetchedAt: string | null,
    over: {
      listings?: MarketplaceListing[];
      sources?: unknown[];
    } = {},
  ) {
    mockedCatalog.mockReturnValue({
      data: {
        curated: true,
        listings: over.listings ?? [listing(), listing({ id: "github-com", kind: "integration" })],
        source,
        fetchedAt,
        sources: over.sources ?? [FIRST_PARTY_STATUS],
      },
      isLoading: false,
      error: null,
    } as unknown as ReturnType<typeof _useCatalog>);
  }

  /** The merged multi-source surfaces: provenance chips plus the source chip row. */
  function setMultiSourceData(over: { unavailable?: boolean } = {}) {
    setCatalogData("network", null, {
      listings: [listing(), listing({ id: "ghe", verified: false, sourceId: ACME_SOURCE_ID })],
      sources: [FIRST_PARTY_STATUS, { ...ACME_STATUS, unavailable: over.unavailable ?? false }],
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    setCatalogData("network", null);
    mockedInstallPreview.mockReturnValue(mutationStub());
    mockedUpdatePreview.mockReturnValue(mutationStub());
    mockedConfirm.mockReturnValue(mutationStub());
    mockedCancel.mockReturnValue(mutationStub());
  });

  // CPHMTP-NFR-008 (#962): the new multi-source surfaces (per-entry
  // provenance chips, the source filter chip row, the per-source unavailable
  // notice) meet the same bar as the rest of this view.
  describe("Marketplace multi-source surfaces: axe-core (CPHMTP-NFR-008)", () => {
    it("has no axe violations in the merged multi-source grid and filter chips", async () => {
      setMultiSourceData();
      const { baseElement } = render(<Marketplace />);
      const results = await axe(baseElement);
      expectNoAxeFindings(results);
    });

    it("has no axe violations with a source reported unavailable", async () => {
      setMultiSourceData({ unavailable: true });
      const { baseElement } = render(<Marketplace />);
      const results = await axe(baseElement);
      expectNoAxeFindings(results);
    });

    it("makes every source filter chip reachable and selectable by keyboard", async () => {
      const user = userEvent.setup();
      setMultiSourceData();
      render(<Marketplace />);

      // A radio group is one tab stop; arrow keys move within it. Tab to the group,
      // then walk to the ACME chip and select it without touching the mouse.
      const group = screen.getByRole("radiogroup", { name: "Filter by source" });
      const chips = within(group).getAllByRole("radio");
      // React Aria updates the radio's focus state on focus, so drive it through
      // act(): an unwrapped focus() would warn on stderr.
      act(() => chips[0].focus());
      expect(document.activeElement).toBe(chips[0]);

      await user.keyboard("{ArrowRight}{ArrowRight}");
      await waitFor(() => expect(chips[2]).toBeChecked());
      expect(mockedCatalog).toHaveBeenLastCalledWith(
        expect.objectContaining({ sourceId: ACME_SOURCE_ID }),
      );
    });
  });

  describe("Marketplace: axe-core (WCAG 2.1 AA, CP-NFR-007)", () => {
    it("has no axe violations in the catalog grid", async () => {
      const { baseElement } = render(<Marketplace />);
      const results = await axe(baseElement);
      expectNoAxeFindings(results);
    });

    // CPHM-NFR-007 + #851: the offline / staleness banner (shown when the
    // catalog degraded off the network) must also be accessible.
    it("has no axe violations with the offline / staleness banner shown", async () => {
      setCatalogData("cache", new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString());
      const { baseElement, getByTestId } = render(<Marketplace />);
      expect(getByTestId("marketplace-offline-banner")).toBeInTheDocument();
      const results = await axe(baseElement);
      expectNoAxeFindings(results);
    });

    it("has no axe violations in the gated consent modal", async () => {
      const { baseElement } = render(
        <MarketplaceConsentModal
          preview={preview()}
          provenance={provenance()}
          mode="install"
          error={null}
          isPending={false}
          onCancel={() => {}}
          onConfirm={() => {}}
        />,
      );
      const results = await axe(baseElement);
      expectNoAxeFindings(results);
    });

    it("exposes a modal dialog and keeps the gated confirm control keyboard reachable", async () => {
      const user = userEvent.setup();
      const { getByRole, getByTestId } = render(
        <MarketplaceConsentModal
          preview={preview()}
          provenance={provenance()}
          mode="install"
          error={null}
          isPending={false}
          onCancel={() => {}}
          onConfirm={() => {}}
        />,
      );
      const dialog = getByRole("dialog");
      expect(dialog).toBeInTheDocument();
      // React Aria omits aria-modal deliberately and strips the prop, so the shared
      // stampAriaModal helper (#902) is what makes the modality explicit here.
      expect(dialog).toHaveAttribute("aria-modal", "true");

      // The confirm control is aria-disabled while gated but remains focusable.
      const confirm = getByTestId("marketplace-consent-confirm");
      act(() => confirm.focus());
      expect(confirm).toHaveFocus();
      expect(confirm.getAttribute("aria-disabled")).toBe("true");

      // Ticking the acknowledgement enables the confirm control.
      await user.click(within(getByTestId("marketplace-consent-ack")).getByRole("checkbox"));
      await waitFor(() => {
        expect(getByTestId("marketplace-consent-confirm").getAttribute("aria-disabled")).toBe(
          "false",
        );
      });

      // Tab cycles within the dialog (focus trap).
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    });
  });
});
