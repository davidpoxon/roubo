import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";
import { useSidebarCollapsed } from "./useSidebarCollapsed";

const STORAGE_KEY = "roubo-sidebar-collapsed";

beforeEach(() => localStorage.clear());

it("keeps the sidebar of this page when another page of the browser changes its own", () => {
  const { result, rerender } = renderHook(() => useSidebarCollapsed());
  localStorage.setItem(STORAGE_KEY, "true");
  rerender();
  expect(result.current.collapsed).toBe(false);

  act(() => result.current.setCollapsed(true));
  localStorage.setItem(STORAGE_KEY, "false");
  rerender();
  expect(result.current.collapsed).toBe(true);
});
