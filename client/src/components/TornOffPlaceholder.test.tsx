import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";
import { expectNoAxeFindings } from "../test/axe";
import { passTime, useFakeClockUser } from "../test/fake-clock";
import TornOffPlaceholder from "./TornOffPlaceholder";

afterEach(() => void vi.useRealTimers());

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

it("offers Return again when the window stays open, as with an unsaved form", async () => {
  const user = useFakeClockUser();
  const onReturn = vi.fn(async () => undefined);
  render(<TornOffPlaceholder label="Terminal 1" onReturn={onReturn} />);
  const button = screen.getByRole("button", { name: "Return" });
  await user.click(button);
  expect(button).toHaveAttribute("aria-disabled", "true");
  await passTime(3000);
  await user.click(button);
  expect(onReturn).toHaveBeenCalledTimes(2);
});
