import { describe, expect, it } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { makeQueryClient, renderWithProviders } from "../test/renderWithProviders";
import MigrationBanner from "./MigrationBanner";
import { refusal, server } from "../test/fake-server";

const AT = "2026-05-01T00:00:00.000Z";

function renderBanner() {
  return renderWithProviders(
    <MemoryRouter>
      <MigrationBanner />
    </MemoryRouter>,
  );
}

describe("MigrationBanner (IP-FR-027)", () => {
  it("shows nothing when the server has no banner", async () => {
    server.answer("GET /migration/status", { banner: null });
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
    server.answer("GET /migration/status", { banner: { status: "success", at: AT } });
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
    server.answer("GET /migration/status", {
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
    server.answer("GET /migration/status", { banner: { status: "success", at: AT } });
    server.answer("POST /migration/banner/dismiss");
    renderBanner();

    await user.click(await screen.findByRole("button", { name: "Dismiss" }));

    await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
    expect(server.requests("POST /migration/banner/dismiss")).toEqual([
      { path: "/migration/banner/dismiss", body: { at: "2026-05-01T00:00:00.000Z" } },
    ]);
  });

  it("shows the banner of a later migration when the server refuses the dismissal", async () => {
    const user = userEvent.setup();
    const later = "2026-06-01T00:00:00.000Z";
    server.answer(
      "GET /migration/status",
      { banner: { status: "rolled-back", at: AT } },
      { banner: { status: "success", at: later } },
    );
    server.answer(
      "POST /migration/banner/dismiss",
      refusal(409, { error: "No migration banner with that key", code: "stale-banner" }),
    );
    renderBanner();

    await user.click(await screen.findByRole("button", { name: "Dismiss" }));

    expect(
      await screen.findByRole("status", { name: "GitHub integration moved to a plugin" }),
    ).toBeVisible();
  });
});
