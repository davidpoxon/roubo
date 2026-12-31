import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { server } from "../../test/fake-server";
import {
  installUpdater,
  LATER_BUILD,
  READY,
  renderUpdatesPage,
  UP_TO_DATE,
} from "../../test/updates";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("PU-TC-021 the user checks and applies an update by hand", async () => {
  server.answer("GET /running-sessions", []);
  const { push, check, applyNow } = installUpdater(UP_TO_DATE);
  renderUpdatesPage();
  const status = within(await screen.findByRole("status"));
  const checkNow = screen.getByRole("button", { name: "Check now" });
  expect(status.getByText("up to date")).toBeInTheDocument();
  expect(checkNow).not.toHaveAttribute("aria-disabled");

  await userEvent.click(checkNow);
  expect(check).toHaveBeenCalledTimes(1);

  push({ ...UP_TO_DATE, phase: "checking" });
  expect(status.getByText("checking")).toBeInTheDocument();
  expect(checkNow).toHaveAttribute("aria-disabled", "true");

  push({ ...UP_TO_DATE, phase: "downloading", offered: LATER_BUILD, wanted: LATER_BUILD });
  expect(status.getByText("downloading")).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("0.6.2");

  push(READY);
  expect(screen.getByRole("status")).toHaveTextContent(
    /^ready 0\.6\.2 is downloaded\. It applies at Apply now or when you quit\.$/,
  );

  await userEvent.click(screen.getByRole("button", { name: "Apply now" }));
  const dialog = await screen.findByRole("dialog", { name: "Restart Roubo to apply 0.6.2?" });
  const restart = await within(dialog).findByRole("button", { name: "Restart now" });
  expect(applyNow).not.toHaveBeenCalled();

  await within(dialog).findByText(/^No agent session and no terminal runs\./);
  await userEvent.click(restart);
  expect(applyNow).toHaveBeenCalledTimes(1);
});
