import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { axe } from "vitest-axe";
import { expectNoAxeFindings } from "../test/axe";
import TornOffPlaceholder from "./TornOffPlaceholder";

it("asks one time for the return while the window closes, and again after that failed", async () => {
  let fail: (reason: Error) => void = () => undefined;
  const onReturn = vi.fn(() => new Promise((_resolve, reject) => (fail = reject)));
  const { container } = render(<TornOffPlaceholder label="Terminal 1" onReturn={onReturn} />);
  expectNoAxeFindings(await axe(container));
  const button = screen.getByRole("button", { name: "Return" });

  await userEvent.click(button);
  await userEvent.click(button);
  expect(button).toHaveAttribute("aria-disabled", "true");
  expect(onReturn).toHaveBeenCalledTimes(1);

  await act(async () => fail(new Error("Roubo quits")));
  await userEvent.click(button);
  expect(onReturn).toHaveBeenCalledTimes(2);
});
