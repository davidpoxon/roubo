// CPHMTP-FR-001 / CPHMTP-US-001, verified by CPHMTP-TC-001 and CPHMTP-TC-004
// (#976): the Marketplaces settings section lists the built-in first-party
// source alongside every registered third-party source, and offers add and
// per-row remove entry points.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FIRST_PARTY_SOURCE_ID } from "@roubo/shared";
import type { MarketplaceSourceSummary } from "@roubo/shared";
import { axe } from "vitest-axe";
import { expectNoAxeFindings } from "../../../test/axe";

vi.mock("../../../hooks/useMarketplaceSources");

import { useMarketplaceSources as _useSources } from "../../../hooks/useMarketplaceSources";
import MarketplacesTab from "./MarketplacesTab";

const mockedSources = vi.mocked(_useSources);

const FIRST_PARTY: MarketplaceSourceSummary = {
  id: FIRST_PARTY_SOURCE_ID,
  url: "https://davidpoxon.github.io/roubo-plugins/catalog.json",
  hasCredential: false,
  registeredAt: "1970-01-01T00:00:00.000Z",
};

const ACME: MarketplaceSourceSummary = {
  id: "marketplace-acme-example-1a2b3c4d",
  url: "https://marketplace.acme.example/catalog.json",
  hasCredential: true,
  registeredAt: "2026-07-15T09:30:00.000Z",
};

function setSources(sources: MarketplaceSourceSummary[]) {
  mockedSources.mockReturnValue({
    data: { sources },
    isLoading: false,
    error: null,
  } as unknown as ReturnType<typeof _useSources>);
}

beforeEach(() => {
  vi.clearAllMocks();
  setSources([FIRST_PARTY, ACME]);
});

describe("MarketplacesTab (TC-001, TC-004)", () => {
  it("renders the 'Marketplaces' heading and a 'Registered marketplaces' list", () => {
    render(<MarketplacesTab />);
    expect(screen.getByRole("heading", { name: "Marketplaces" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Registered marketplaces" })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Registered marketplaces" })).toBeInTheDocument();
  });

  it("lists the first-party row and every registered third-party row", () => {
    render(<MarketplacesTab />);
    const rows = screen.getAllByTestId("marketplace-source-row");
    expect(rows).toHaveLength(2);
    expect(rows[0].getAttribute("data-source-id")).toBe(FIRST_PARTY_SOURCE_ID);
    expect(rows[1].getAttribute("data-source-id")).toBe(ACME.id);
  });

  it("gives the first-party row no Remove control and the third-party row one", () => {
    render(<MarketplacesTab />);
    const [firstParty, thirdParty] = screen.getAllByTestId("marketplace-source-row");

    expect(within(firstParty).queryByRole("button", { name: /remove/i })).not.toBeInTheDocument();
    expect(within(firstParty).getByTestId("marketplace-source-pill")).toHaveTextContent(
      "Verified, first-party",
    );

    expect(within(thirdParty).getByRole("button", { name: /remove/i })).toBeInTheDocument();
    expect(within(thirdParty).getByTestId("marketplace-source-pill")).toHaveTextContent(
      "Unverified source",
    );
    expect(within(thirdParty).getByTestId("marketplace-source-url")).toHaveTextContent(ACME.url);
  });

  it("offers an 'Add marketplace…' entry point that fires onAddSource", async () => {
    const user = userEvent.setup();
    const onAddSource = vi.fn();
    render(<MarketplacesTab onAddSource={onAddSource} />);

    const add = screen.getByRole("button", { name: "Add marketplace…" });
    await user.click(add);
    expect(onAddSource).toHaveBeenCalledTimes(1);
  });

  it("fires onRemoveSource with the row's source when Remove… is pressed", async () => {
    const user = userEvent.setup();
    const onRemoveSource = vi.fn();
    render(<MarketplacesTab onRemoveSource={onRemoveSource} />);

    await user.click(screen.getByRole("button", { name: "Remove marketplace.acme.example…" }));
    expect(onRemoveSource).toHaveBeenCalledWith(ACME);
  });

  it("stays operable when no dialog callbacks are wired (the seams are optional)", async () => {
    const user = userEvent.setup();
    render(<MarketplacesTab />);

    await user.click(screen.getByRole("button", { name: "Add marketplace…" }));
    await user.click(screen.getByRole("button", { name: "Remove marketplace.acme.example…" }));
    expect(screen.getAllByTestId("marketplace-source-row")).toHaveLength(2);
  });

  it("shows a loader while the source list is in flight", () => {
    mockedSources.mockReturnValue({
      data: undefined,
      isLoading: true,
      error: null,
    } as unknown as ReturnType<typeof _useSources>);

    render(<MarketplacesTab />);
    expect(screen.getByText("Loading marketplaces...")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Registered marketplaces" })).not.toBeInTheDocument();
  });

  it("surfaces a fetch error", () => {
    mockedSources.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new Error("offline"),
    } as unknown as ReturnType<typeof _useSources>);

    render(<MarketplacesTab />);
    expect(screen.getByRole("alert")).toHaveTextContent("Failed to load marketplaces: offline");
  });

  it("shows an empty-state message when the list is empty", () => {
    setSources([]);
    render(<MarketplacesTab />);
    expect(screen.getByText("No marketplaces registered.")).toBeInTheDocument();
    expect(screen.queryByTestId("marketplace-source-row")).not.toBeInTheDocument();
  });
});

// CPHMTP-NFR-008 (WCAG 2.1 AA), verified by CPHMTP-TC-023 (#976): the
// Marketplaces settings section must pass an axe-core scan, be keyboard
// operable in a logical focus order, and announce each source row with its
// name, URL, and provenance status.
describe("MarketplacesTab: accessibility", () => {
  const GHE: MarketplaceSourceSummary = {
    id: "marketplace-ghe-acme-internal-9f8e7d6c",
    url: "https://ghe.acme.internal/pages/dev-tools/roubo-marketplace/catalog.json",
    hasCredential: false,
    registeredAt: "2026-07-16T11:00:00.000Z",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setSources([FIRST_PARTY, ACME, GHE]);
  });

  describe("MarketplacesTab: axe-core (WCAG 2.1 AA, CPHMTP-NFR-008 / TC-023 S003)", () => {
    it("has no axe findings in the populated source list", async () => {
      const { baseElement } = render(<MarketplacesTab />);
      const results = await axe(baseElement);
      expectNoAxeFindings(results);
    });

    it("has no axe findings with only the non-removable first-party row", async () => {
      setSources([FIRST_PARTY]);
      const { baseElement } = render(<MarketplacesTab />);
      const results = await axe(baseElement);
      expectNoAxeFindings(results);
    });

    it("has no axe findings in the error state", async () => {
      mockedSources.mockReturnValue({
        data: undefined,
        isLoading: false,
        error: new Error("offline"),
      } as unknown as ReturnType<typeof _useSources>);
      const { baseElement } = render(<MarketplacesTab />);
      const results = await axe(baseElement);
      expectNoAxeFindings(results);
    });
  });

  describe("MarketplacesTab: keyboard operability (TC-023 S001)", () => {
    it("reaches the Add control and every Remove control in a logical focus order", async () => {
      const user = userEvent.setup();
      render(<MarketplacesTab />);

      const add = screen.getByRole("button", { name: "Add marketplace…" });
      // React Aria buttons update focus state on focus, so drive it through act():
      // an unwrapped focus() would warn on stderr.
      act(() => add.focus());
      expect(document.activeElement).toBe(add);

      // The Add entry point comes first, then one Remove per third-party row in
      // list order. The first-party row contributes no tab stop: it has no control.
      await user.tab();
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Remove marketplace.acme.example…" }),
      );

      await user.tab();
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Remove ghe.acme.internal…" }),
      );
    });

    it("activates the Add control with the keyboard", async () => {
      const user = userEvent.setup();
      const onAddSource = vi.fn();
      render(<MarketplacesTab onAddSource={onAddSource} />);

      const add = screen.getByRole("button", { name: "Add marketplace…" });
      act(() => add.focus());
      await user.keyboard("{Enter}");
      expect(onAddSource).toHaveBeenCalledTimes(1);
    });
  });

  describe("MarketplacesTab: screen-reader labelling (TC-023 S002)", () => {
    it("names the section and the source list", () => {
      render(<MarketplacesTab />);
      expect(screen.getByRole("region", { name: "Marketplaces" })).toBeInTheDocument();
      expect(screen.getByRole("list", { name: "Registered marketplaces" })).toBeInTheDocument();
    });

    it("announces each row with its name, URL, and provenance status", () => {
      render(<MarketplacesTab />);
      const rows = screen.getAllByRole("listitem");
      expect(rows).toHaveLength(3);

      expect(rows[0].textContent).toContain("Roubo first-party");
      expect(rows[0].textContent).toContain(FIRST_PARTY.url);
      expect(rows[0].textContent).toContain("Verified, first-party");

      expect(rows[1].textContent).toContain("marketplace.acme.example");
      expect(rows[1].textContent).toContain(ACME.url);
      expect(rows[1].textContent).toContain("Unverified source");
    });

    it("gives the Add control an accessible name", () => {
      render(<MarketplacesTab />);
      expect(screen.getByRole("button", { name: "Add marketplace…" })).toBeInTheDocument();
    });

    it("distinguishes each Remove control by the source it removes", () => {
      render(<MarketplacesTab />);
      const removes = screen.getAllByTestId("marketplace-source-remove");
      const names = removes.map((r) => r.getAttribute("aria-label"));
      expect(names).toEqual(["Remove marketplace.acme.example…", "Remove ghe.acme.internal…"]);
      // Every Remove control keeps its visible "Remove…" text inside the
      // accessible name (WCAG 2.5.3 label in name).
      for (const remove of removes) {
        expect(remove).toHaveTextContent("Remove…");
        expect(remove.getAttribute("aria-label")).toContain("Remove");
      }
    });

    it("keeps same-host sources' Remove controls distinguishable by their raw URL", () => {
      // The registry keys a source on its full normalised URL, so one host can
      // serve several distinct sources. The display name is only the host, so the
      // two Remove controls share an aria-label: each is described by its own row's
      // raw URL, which is what keeps them tellable apart.
      const teamA: MarketplaceSourceSummary = {
        id: "marketplace-ghe-acme-internal-aaaa1111",
        url: "https://ghe.acme.internal/team-a/catalog.json",
        hasCredential: false,
        registeredAt: "2026-07-16T11:00:00.000Z",
      };
      const teamB: MarketplaceSourceSummary = {
        id: "marketplace-ghe-acme-internal-bbbb2222",
        url: "https://ghe.acme.internal/team-b/catalog.json",
        hasCredential: false,
        registeredAt: "2026-07-16T12:00:00.000Z",
      };
      setSources([FIRST_PARTY, teamA, teamB]);
      render(<MarketplacesTab />);

      const removes = screen.getAllByTestId("marketplace-source-remove");
      expect(removes).toHaveLength(2);
      // The host-derived names alone are identical, so they cannot disambiguate.
      expect(removes.map((r) => r.getAttribute("aria-label"))).toEqual([
        "Remove ghe.acme.internal…",
        "Remove ghe.acme.internal…",
      ]);

      // Each control's description resolves to its own row's raw URL.
      const describedUrls = removes.map((remove) => {
        const id = remove.getAttribute("aria-describedby");
        expect(id).toBeTruthy();
        return document.getElementById(id as string)?.textContent;
      });
      expect(describedUrls).toEqual([teamA.url, teamB.url]);
      expect(new Set(describedUrls).size).toBe(2);
    });
  });
});
