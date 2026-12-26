// The actual values of a complete delivery of contract 3.2.0 (DCP-WU-003).
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderWithProviders } from "../../test/renderWithProviders";
import { v3Tab } from "../../test/delivery-v3";
import { screenView } from "../../../../shared/test/delivery-v3";

describe("DCP-TC-025: the actual values beside the forecast on the complete screen", () => {
  it("shows each value, its forecast at two thirds, its range and where it is against the range", () => {
    renderWithProviders(v3Tab(screenView("complete")));
    const table = within(screen.getByRole("table", { name: "Actual values" }));
    expect(table.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "Actual",
      "Forecast at two thirds",
      "At the confirmation",
      "Against the range",
    ]);
    const cells = (name: string) =>
      within(table.getByRole("row", { name: new RegExp(`^${name}`) }))
        .getAllByRole("cell")
        .map((cell) => cell.textContent);
    expect(cells("Cost")).toEqual(["USD 47.20", "USD 41 to 57", "USD 31 to 68", "inside"]);
    expect(cells("Active run time")).toEqual([
      "6 h 8 min",
      "4 h 30 min to 6 h 30 min",
      "2 h 10 min to 6 h",
      "8 min over the range",
    ]);
    expect(cells("Wait for you")).toEqual([
      "9 h",
      "no forecast",
      "3 h to 2 d 4 hfrom the past deliveries",
      "inside",
    ]);
  });
});
