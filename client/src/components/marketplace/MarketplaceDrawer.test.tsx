import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import MarketplaceDrawer from "./MarketplaceDrawer";
import { listing } from "../../test/marketplace";

describe("MarketplaceDrawer", () => {
  it("renders the entry detail in a dialog", () => {
    render(
      <MarketplaceDrawer
        listing={listing()}
        sourceLabel="Roubo first-party"
        onClose={vi.fn()}
        onInstall={vi.fn()}
        onUpdate={vi.fn()}
      />,
    );
    expect(screen.getByRole("heading", { name: /plugin detail/i })).toBeInTheDocument();
    expect(screen.getByText("Redis")).toBeInTheDocument();
  });

  // #985 / #902: React Aria omits aria-modal and strips the prop, so the
  // shared stampAriaModal ref is what makes the modality explicit to AT.
  it("stamps aria-modal on the dialog", () => {
    render(
      <MarketplaceDrawer
        listing={listing()}
        sourceLabel="Roubo first-party"
        onClose={vi.fn()}
        onInstall={vi.fn()}
        onUpdate={vi.fn()}
      />,
    );
    expect(screen.getByRole("dialog")).toHaveAttribute("aria-modal", "true");
  });

  // #1134: the drawer carries the same host-range mark as the card and
  // withholds the same install affordance, so the two surfaces cannot disagree
  // about whether a listing is installable.
  it("marks a host-incompatible entry and offers no install button", () => {
    render(
      <MarketplaceDrawer
        listing={listing({ hostCompatibility: { declaredRange: "^9.0.0", hostVersion: "1.5.0" } })}
        sourceLabel="Roubo first-party"
        onClose={vi.fn()}
        onInstall={vi.fn()}
        onUpdate={vi.fn()}
      />,
    );
    expect(screen.getByTestId("marketplace-drawer-incompatible")).toHaveTextContent(
      "requires ^9.0.0 · host is 1.5.0",
    );
    expect(screen.queryByTestId("marketplace-drawer-install")).not.toBeInTheDocument();
  });

  it("renders the install button unchanged for a compatible entry", () => {
    render(
      <MarketplaceDrawer
        listing={listing()}
        sourceLabel="Roubo first-party"
        onClose={vi.fn()}
        onInstall={vi.fn()}
        onUpdate={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("marketplace-drawer-incompatible")).not.toBeInTheDocument();
    expect(screen.getByTestId("marketplace-drawer-install")).toBeInTheDocument();
  });
});
