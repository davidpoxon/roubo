import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showBenchWindow } from "../lib/window-mode";
import WindowCapNotice from "./WindowCapNotice";

describe("WindowCapNotice", () => {
  const openBenchWindow = vi.fn();
  let changeWindows: () => void;

  /** The user pops out a bench, and the desktop app gives this answer. */
  async function popOut(status: RouboWindowOpened["status"], open: number) {
    openBenchWindow.mockResolvedValue({ status, open, cap: 8 });
    await act(() => showBenchWindow("shop", open));
  }
  const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
  const notice = () => screen.queryByRole("status");

  beforeEach(() => {
    vi.useFakeTimers();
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
    wait(7_000);
    await popOut("refused", 8);
    wait(7_999);
    expect(notice()).toBeInTheDocument();
    wait(1);
    expect(notice()).not.toBeInTheDocument();
  });

  it("stays while another window covers its own", async () => {
    await popOut("warned", 4);
    act(() => void window.dispatchEvent(new Event("blur")));
    wait(60_000);
    expect(notice()).toBeInTheDocument();
    act(() => void window.dispatchEvent(new Event("focus")));
    wait(8_000);
    expect(notice()).not.toBeInTheDocument();
  });

  it("goes when a window opens or closes, because the number is then wrong", async () => {
    await popOut("warned", 4);
    act(() => changeWindows());
    expect(notice()).not.toBeInTheDocument();
  });
});
