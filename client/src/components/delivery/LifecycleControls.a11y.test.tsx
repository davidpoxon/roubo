// @vitest-environment jsdom
//
// The controls view of the Delivery tab, by keyboard and screen reader
// (SB-TC-055; SB-FR-021, SB-FR-022, SB-NFR-004): the lifecycle buttons of the
// title row, the role matrix and the wind-down dialog are reachable and named, the
// dialog traps the focus and returns it to Wind down on close, and axe finds
// no WCAG 2.1 AA violation in either theme.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "vitest-axe";
import type { Bench } from "@roubo/shared";
import { foldDelivery } from "@roubo/shared/delivery-reducer";
import { QueryClientProvider } from "@tanstack/react-query";
import { expectNoAxeFindings } from "../../test/axe";
import { fourUnitRecord } from "../../test/delivery-fixtures";
import { makeQueryClient, renderWithProviders } from "../../test/renderWithProviders";
import { THEMES, renderInTheme, resetTheme } from "../../test/themes";

vi.mock("../../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/api")>();
  const quiet = await import("../../test/delivery-fixtures");
  return {
    ...actual,
    changeDeliveryRole: vi.fn(),
    pauseDelivery: vi.fn(),
    windDownDelivery: vi.fn(),
    resumeDelivery: vi.fn(),
    approveDelivery: vi.fn(),
    // Not looked at here: each read answers as for a delivery where it has
    // nothing to show (#1840).
    fetchDeliveryTime: vi.fn(async () => quiet.noDeliveryTime()),
  };
});
import * as api from "../../lib/api";
import DeliveryCostView from "./DeliveryCostView";

const bench = {
  id: 3,
  projectId: "demo",
  status: "active",
  variant: "specbench",
  focusedSpecPath: "/repos/demo/.specifications/fixture-spec",
  deliveryBindMode: "launch",
} as unknown as Bench;

// Two roles, running, with a gating case unmet so Approve waits.
function snapshot() {
  const record = fourUnitRecord();
  record.roles = { main: { tier: "balanced" }, "unit-coder": { tier: "fast" } };
  return foldDelivery({ record, events: [] });
}

// The whole cost view (#1623), so axe reads its panels too.
function ControlsView() {
  return (
    <section aria-label="Cost, health and controls">
      <DeliveryCostView
        bench={bench}
        snapshot={snapshot()}
        title="Cost, health and controls"
        ended={false}
        attached={false}
        sessionStartBlocked={false}
        crossCheck={undefined}
        driftLedgerRef={() => undefined}
        onOpenUnit={() => undefined}
      />
    </section>
  );
}

afterEach(() => {
  cleanup();
  resetTheme();
});

describe("Controls view accessibility", () => {
  it("SB-TC-055 every control is reachable by Tab and named, the wind-down dialog traps the focus and returns it, and axe finds nothing", async () => {
    const user = userEvent.setup();
    const { container } = renderWithProviders(<ControlsView />);

    // Every control has a name.
    const controls = [...screen.getAllByRole("combobox"), ...screen.getAllByRole("button")];
    for (const control of controls) {
      expect(control).toHaveAccessibleName();
    }
    expect(screen.getByRole("list", { name: "Role matrix" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Lifecycle" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).toHaveAccessibleDescription(
      /gate-after-b/,
    );
    expectNoAxeFindings(await axe(container));

    // Step 1: Tab walks the enabled lifecycle buttons of the title row, then
    // the matrix (#1623). A Save waits for a change and Approve for the gating
    // cases, so neither takes the focus yet.
    const order = [
      screen.getByRole("button", { name: "Pause" }),
      screen.getByRole("button", { name: "Wind down" }),
      screen.getByRole("button", { name: "Resume" }),
      screen.getByRole("combobox", { name: "Model of main" }),
      screen.getByRole("combobox", { name: "Effort of main" }),
      screen.getByRole("combobox", { name: "Model of unit-coder" }),
      screen.getByRole("combobox", { name: "Effort of unit-coder" }),
    ];
    for (const control of order) {
      await user.tab();
      expect(control).toHaveFocus();
    }

    // A changed model makes its Save reachable, right after the row's two menus.
    const coder = screen.getByRole("combobox", { name: "Model of unit-coder" });
    await user.selectOptions(coder, "large");
    act(() => coder.focus());
    await user.tab();
    expect(screen.getByRole("combobox", { name: "Effort of unit-coder" })).toHaveFocus();
    await user.tab();
    expect(
      screen.getByRole("button", { name: "Save the model and effort of unit-coder" }),
    ).toHaveFocus();

    // The wind-down dialog opens from the keyboard and holds the focus.
    const windDown = screen.getByRole("button", { name: "Wind down" });
    act(() => windDown.focus());
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("alertdialog", { name: "Wind down the delivery?" });
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    const confirm = within(dialog).getByRole("button", { name: "Confirm wind down" });
    for (let step = 0; step < 4; step += 1) {
      await user.tab();
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    }
    await user.tab({ shift: true });
    expect([cancel, confirm]).toContain(document.activeElement);

    // Step 2: axe over the open dialog.
    expectNoAxeFindings(await axe(document.body));

    // Escape closes it, and the focus returns to Wind down.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    await waitFor(() => expect(windDown).toHaveFocus());

    // Cancel closes it the same way, and nothing was posted.
    await user.keyboard("{Enter}");
    const again = await screen.findByRole("alertdialog");
    await user.click(within(again).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    await waitFor(() => expect(windDown).toHaveFocus());
    expect(api.windDownDelivery).not.toHaveBeenCalled();
  });

  for (const theme of THEMES) {
    it(`SB-TC-055 has no axe findings in ${theme}`, async () => {
      const { container } = renderInTheme(
        <QueryClientProvider client={makeQueryClient()}>
          <ControlsView />
        </QueryClientProvider>,
        theme,
      );
      expect(screen.getByRole("list", { name: "Role matrix" })).toBeInTheDocument();
      expectNoAxeFindings(await axe(container));
    });
  }
});
