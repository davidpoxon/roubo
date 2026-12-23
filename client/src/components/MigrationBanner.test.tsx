// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { makeQueryClient, renderWithProviders } from "../test/renderWithProviders";
import MigrationBanner from "./MigrationBanner";

vi.mock("../lib/api");
import * as api from "../lib/api";
import { ApiError } from "../lib/api";

const mockedApi = vi.mocked(api);

const AT = "2026-05-01T00:00:00.000Z";

function renderBanner() {
  return renderWithProviders(
    <MemoryRouter>
      <MigrationBanner />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("MigrationBanner (IP-FR-027)", () => {
  it("shows nothing when the server has no banner", async () => {
    mockedApi.fetchMigrationStatus.mockResolvedValue({ banner: null });
    const queryClient = makeQueryClient();
    const { container } = renderWithProviders(
      <MemoryRouter>
        <MigrationBanner />
      </MemoryRouter>,
      { queryClient },
    );

    // The component shows nothing while it loads too, so wait for the answer.
    await waitFor(() =>
      expect(queryClient.getQueryData(["migration-status"])).toEqual({ banner: null }),
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("explains the change after a successful migration, with a link to the docs", async () => {
    mockedApi.fetchMigrationStatus.mockResolvedValue({ banner: { status: "success", at: AT } });
    renderBanner();

    const banner = await screen.findByRole("status", {
      name: "GitHub integration moved to a plugin",
    });
    expect(banner).toHaveTextContent(
      "Roubo now manages GitHub integration through a plugin. Your projects have been migrated; you don't need to take any action.",
    );
    const link = screen.getByRole("link", { name: "Learn more" });
    expect(link).toHaveAttribute(
      "href",
      "https://github.com/davidpoxon/roubo/blob/main/docs/integrations.md#github",
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("says that nothing changed after a migration that rolled back, with a link to the Plugins page", async () => {
    mockedApi.fetchMigrationStatus.mockResolvedValue({
      banner: { status: "rolled-back", at: AT },
    });
    renderBanner();

    const banner = await screen.findByRole("status", {
      name: "GitHub configuration not migrated",
    });
    expect(banner).toHaveTextContent(
      "Roubo could not migrate your GitHub configuration automatically. Your existing setup is unchanged. Open the Plugins page for details.",
    );
    expect(screen.getByRole("link", { name: "Open Plugins page" })).toHaveAttribute(
      "href",
      "/settings#plugins",
    );
  });

  it("goes away when the user dismisses it, and tells the server which banner", async () => {
    const user = userEvent.setup();
    mockedApi.fetchMigrationStatus.mockResolvedValue({ banner: { status: "success", at: AT } });
    mockedApi.dismissMigrationBanner.mockResolvedValue(undefined);
    renderBanner();

    await user.click(await screen.findByRole("button", { name: "Dismiss" }));

    await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
    expect(mockedApi.dismissMigrationBanner).toHaveBeenCalledExactlyOnceWith(AT);
  });

  it("shows the banner of a later migration when the server refuses the dismissal", async () => {
    const user = userEvent.setup();
    const later = "2026-06-01T00:00:00.000Z";
    mockedApi.fetchMigrationStatus
      .mockResolvedValueOnce({ banner: { status: "rolled-back", at: AT } })
      .mockResolvedValue({ banner: { status: "success", at: later } });
    mockedApi.dismissMigrationBanner.mockRejectedValue(
      new ApiError("No migration banner with that key", 409, "stale-banner"),
    );
    renderBanner();

    await user.click(await screen.findByRole("button", { name: "Dismiss" }));

    expect(
      await screen.findByRole("status", { name: "GitHub integration moved to a plugin" }),
    ).toBeVisible();
  });
});
