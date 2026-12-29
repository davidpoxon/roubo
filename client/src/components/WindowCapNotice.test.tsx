import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showBenchWindow } from "../lib/window-mode";
import { passTime, useFakeClockUser } from "../test/fake-clock";
import WindowCapNotice from "./WindowCapNotice";

describe("WindowCapNotice", () => {
  const openBenchWindow = vi.fn();
  let changeWindows: () => void;
  let user: ReturnType<typeof useFakeClockUser>;

  /** The user pops out a bench, and the desktop app gives this answer. */
  async function popOut(status: RouboWindowOpened["status"], open: number) {
    openBenchWindow.mockResolvedValue({ status, open, cap: 8 });
    await act(() => showBenchWindow("shop", open));
  }
  const notice = () => screen.queryByRole("status");

  beforeEach(() => {
    user = useFakeClockUser();
    vi.stubGlobal("roubo", {
      openBenchWindow,
      onWindowsChanged: (callback: () => void) => {
        changeWindows = callback;
        return () => undefined;
      },
    });
    render(<WindowCapNotice />);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("MBI-TC-004 says that four windows are open, and names the cap when it refuses the ninth", async () => {
    await popOut("opened", 3);
    expect(notice()).not.toBeInTheDocument();
    await popOut("warned", 4);
    expect(notice()).toHaveTextContent("4 windows are open" + "Roubo allows up to 8.");
    await popOut("refused", 8);
    expect(notice()).toHaveTextContent(
      "The window did not open" + "Roubo allows up to 8 windows. Close one to open another.",
    );
  });

  it("goes by itself after 8 seconds, and a new answer starts the time again", async () => {
    await popOut("refused", 8);
    await passTime(7_000);
    await popOut("refused", 8);
    await passTime(7_000);
    expect(notice()).toBeInTheDocument();
    await passTime(1_000);
    expect(notice()).not.toBeInTheDocument();
  });

  it("goes when the user dismisses it", async () => {
    await popOut("refused", 8);
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(notice()).not.toBeInTheDocument();
  });

  it.each([
    ["before", false],
    ["after", true],
  ])("stays while the new window has the focus, which it took %s the answer", async (_, focus) => {
    vi.spyOn(document, "hasFocus").mockReturnValue(focus);
    await popOut("warned", 4);
    if (focus) act(() => void window.dispatchEvent(new Event("blur")));
    await passTime(60_000);
    expect(notice()).toBeInTheDocument();
    act(() => void window.dispatchEvent(new Event("focus")));
    await passTime(8_000);
    expect(notice()).not.toBeInTheDocument();
  });

  it("goes when a window opens or closes, because the number is then wrong", async () => {
    await popOut("warned", 4);
    act(() => changeWindows());
    expect(notice()).not.toBeInTheDocument();
  });
});
