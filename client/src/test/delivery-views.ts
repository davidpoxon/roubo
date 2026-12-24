import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// The Delivery tab shows one view at a time (#1620): the map, or a view with a
// breadcrumb back to it. These open a view the way the operator does, from the
// map's rail, and return from one through its breadcrumb.

interface Clicker {
  click: (element: Element) => Promise<void>;
}

// Opens Cost, health and controls from the rail's Burn and health panel.
export async function openCostView(user: Clicker = userEvent): Promise<void> {
  await user.click(await screen.findByRole("button", { name: "Cost, health and controls" }));
}

// Opens Decisions and steering from the rail's Decisions panel.
export async function openDecisionsView(user: Clicker = userEvent): Promise<void> {
  await user.click(await screen.findByRole("button", { name: "Open the decision pile" }));
}

// Opens Decisions and steering from the rail's Next boundary panel, with the
// focus on the steering note, and returns the link that opened it.
export async function openSteeringView(user: Clicker = userEvent): Promise<HTMLElement> {
  const link = await screen.findByRole("button", { name: "Write a steering note" });
  await user.click(link);
  return link;
}

// Opens the cases view from the header's cases met (#1655).
export async function openCasesView(user: Clicker = userEvent): Promise<void> {
  await user.click(await screen.findByTestId("delivery-header-progress"));
}

// Returns to the map through the Delivery crumb of the view that shows.
export async function returnToMap(user: Clicker = userEvent): Promise<void> {
  const breadcrumb = screen.getByRole("navigation", { name: "Breadcrumb" });
  await user.click(within(breadcrumb).getByRole("button", { name: "Delivery" }));
}

// The health chip of the rail.
export function healthChip(): HTMLElement {
  const rail = screen.getByRole("group", { name: "Delivery health" });
  return within(rail).getByRole("button", { name: /^Show health detail: / });
}

// The Next boundary panel of the rail.
export function boundaryPanel(): HTMLElement {
  return screen.getByRole("region", { name: "Next boundary" });
}

// The Approve button of the lifecycle controls.
export function approveButton(): HTMLElement {
  const controls = screen.getByRole("region", { name: "Lifecycle" });
  return within(controls).getByRole("button", { name: "Approve" });
}

// Chooses a case in the Cases list of a sitting and returns the Case panel that
// shows it.
export async function openCase(
  user: Clicker,
  list: HTMLElement,
  caseId: string,
): Promise<HTMLElement> {
  await user.click(within(list).getByRole("button", { name: new RegExp(`^${caseId} ·`) }));
  return screen.getByRole("region", { name: `Case ${caseId}` });
}
