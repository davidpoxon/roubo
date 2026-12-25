// The Role matrix row's two menus (SB-FR-021, #1615): the model and the effort,
// saved together as one role change, with the pending badge naming both until
// the read-back.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DeliveryOutboxControl } from "@roubo/shared";

import { foldDelivery } from "@roubo/shared/delivery-reducer";
import { deliveryControl, fourUnitRecord } from "../../test/delivery-fixtures";
import { renderWithProviders } from "../../test/renderWithProviders";
import RoleMatrix from "./RoleMatrix";
import { server } from "../../test/fake-server";

const CHANGE_DELIVERY_ROLE = "PUT /projects/:projectId/benches/:benchId/delivery/roles";

const roleChange = (body: { tier: string; effort?: string }) =>
  deliveryControl("role-change", "unit-coder", body);

function renderMatrix(controls: DeliveryOutboxControl[] = []) {
  const record = fourUnitRecord();
  record.roles = {
    main: { tier: "balanced", effort: "medium" },
    "unit-coder": { tier: "fast" },
  };
  renderWithProviders(
    <RoleMatrix
      projectId="demo"
      benchId={3}
      snapshot={foldDelivery({ record, events: [], controls })}
    />,
  );
}

afterEach(() => {
  cleanup();
});

describe("RoleMatrix", () => {
  it("shows each role's effort beside its model, and a placeholder for a role the record names no effort for", () => {
    renderMatrix();
    expect(screen.getByRole("combobox", { name: "Effort of main" })).toHaveValue("medium");
    const coderEffort = screen.getByRole("combobox", { name: "Effort of unit-coder" });
    expect(coderEffort).toHaveValue("");
    expect(
      within(coderEffort)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["no effort", "low", "medium", "high", "xhigh", "max"]);
    expect(
      screen.getByRole("button", { name: "Save the model and effort of unit-coder" }),
    ).toBeDisabled();
  });

  it("saves a changed effort alone with the tier in effect, and a model change without an effort the record lacks", async () => {
    server.answer(CHANGE_DELIVERY_ROLE, roleChange({ tier: "balanced" }));
    const user = userEvent.setup();
    renderMatrix();

    await user.selectOptions(screen.getByRole("combobox", { name: "Effort of main" }), "max");
    await user.click(screen.getByRole("button", { name: "Save the model and effort of main" }));
    await waitFor(() =>
      expect(server.requests(CHANGE_DELIVERY_ROLE)).toEqual([
        {
          path: "/projects/demo/benches/3/delivery/roles",
          body: { role: "main", tier: "balanced", effort: "max" },
        },
      ]),
    );

    await user.selectOptions(
      screen.getByRole("combobox", { name: "Model of unit-coder" }),
      "large",
    );
    await user.click(
      screen.getByRole("button", { name: "Save the model and effort of unit-coder" }),
    );
    await waitFor(() =>
      expect(server.requests(CHANGE_DELIVERY_ROLE).at(-1)).toEqual({
        path: "/projects/demo/benches/3/delivery/roles",
        body: { role: "unit-coder", tier: "large" },
      }),
    );
  });

  it("names the pending model and effort in the badge, and only the model when the change names no effort", () => {
    renderMatrix([roleChange({ tier: "large", effort: "high" })]);
    expect(screen.getByTestId("role-pending-unit-coder")).toHaveTextContent(
      "pending · large · high · next boundary",
    );
    cleanup();
    renderMatrix([roleChange({ tier: "large" })]);
    expect(screen.getByTestId("role-pending-unit-coder")).toHaveTextContent(
      "pending · large · next boundary",
    );
  });
});
