import { describe, it, expect, vi, beforeEach } from "vitest";
import { waitFor, act } from "@testing-library/react";
import { renderHookWithProviders } from "../test/renderWithProviders";
import { useSettings, useThemeSync } from "./useSettings";
import { resolvedTheme } from "../lib/theme";
import { refusal, server } from "../test/fake-server";

describe("useThemeSync", () => {
  beforeEach(() => {
    document.documentElement.classList.remove("dark");
    localStorage.clear();
  });

  it("applies dark theme class when theme is dark", async () => {
    server.answer("GET /settings", {
      theme: "dark",
      contextWindow: 200_000,
    });

    renderHookWithProviders(() => useThemeSync());
    await waitFor(() => expect(document.documentElement.classList.contains("dark")).toBe(true));

    expect(localStorage.getItem("roubo-theme")).toBe("dark");
  });

  it("removes dark class when theme is light", async () => {
    document.documentElement.classList.add("dark");
    server.answer("GET /settings", {
      theme: "light",
      contextWindow: 200_000,
    });

    renderHookWithProviders(() => useThemeSync());
    await waitFor(() => expect(document.documentElement.classList.contains("dark")).toBe(false));

    expect(localStorage.getItem("roubo-theme")).toBe("light");
  });

  it("registers and cleans up matchMedia listener when theme is system", async () => {
    const addEventListenerSpy = vi.fn();
    const removeEventListenerSpy = vi.fn();
    const mockMql = {
      matches: false,
      addEventListener: addEventListenerSpy,
      removeEventListener: removeEventListenerSpy,
    };
    vi.spyOn(window, "matchMedia").mockReturnValue(mockMql as unknown as MediaQueryList);

    server.answer("GET /settings", {
      theme: "system",
      contextWindow: 200_000,
    });

    const { unmount } = renderHookWithProviders(() => useThemeSync());
    await waitFor(() =>
      expect(addEventListenerSpy).toHaveBeenCalledWith("change", expect.any(Function)),
    );

    unmount();
    expect(removeEventListenerSpy).toHaveBeenCalledWith("change", expect.any(Function));
  });

  // #1383: the theme sent with a terminal launch is the one applyTheme resolved,
  // so a `system` preference reaches the host as the OS scheme.
  it.each([
    ["dark", false, "dark"],
    ["light", true, "light"],
    ["system", true, "dark"],
    ["system", false, "light"],
  ] as const)(
    "resolves theme %s (OS dark: %s) to %s for a launch",
    async (theme, osDark, expected) => {
      vi.spyOn(window, "matchMedia").mockReturnValue({
        matches: osDark,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      } as unknown as MediaQueryList);
      server.answer("GET /settings", { theme, contextWindow: 200_000 });

      renderHookWithProviders(() => useThemeSync());
      await waitFor(() => expect(localStorage.getItem("roubo-theme")).toBe(theme));

      expect(resolvedTheme()).toBe(expected);
    },
  );
});

describe("useSettings", () => {
  beforeEach(() => {
    document.documentElement.classList.remove("dark");
    localStorage.clear();
  });

  it("fetches settings", async () => {
    server.answer("GET /settings", {
      theme: "dark",
      contextWindow: 200_000,
    });

    const { result } = renderHookWithProviders(() => useSettings());
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.settings).toEqual({
      theme: "dark",
      contextWindow: 200_000,
    });
  });

  it("rolls back optimistic update and restores theme on error", async () => {
    server.answer("GET /settings", {
      theme: "dark",
      contextWindow: 200_000,
    });
    server.answer("PUT /settings", refusal(500, { error: "Internal Server Error" }));

    const { result } = renderHookWithProviders(() => useSettings());
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.updateSettings({ theme: "light" });
    });

    await waitFor(() => expect(document.documentElement.classList.contains("dark")).toBe(true));
  });

  it("calls updateSettings API and updates cache optimistically", async () => {
    server.answer("GET /settings", {
      theme: "dark",
      contextWindow: 200_000,
    });
    server.answer("PUT /settings", { theme: "light" });

    const { result } = renderHookWithProviders(() => useSettings());
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.updateSettings({ theme: "light" });
    });

    await waitFor(() =>
      expect(server.requests("PUT /settings")).toEqual([
        { path: "/settings", body: { theme: "light" } },
      ]),
    );
    await waitFor(() => expect(document.documentElement.classList.contains("dark")).toBe(false));
  });
});
