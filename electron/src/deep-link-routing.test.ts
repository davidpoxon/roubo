import { describe, expect, it } from "vitest";
import { deepLinkWindow } from "./deep-link-routing.js";
import type { WindowKey } from "./window-registry.js";

describe("deepLinkWindow", () => {
  const open: WindowKey[] = ["bench:my.shop:7", "facet:shop:8:s1"];
  const windowOf = (url: string) => deepLinkWindow(url, (key) => open.includes(key));

  it("gives a link of a bench to the window of that bench", () => {
    expect(windowOf("roubo://project/my.shop/bench/7")).toBe("bench:my.shop:7");
  });

  it.each([
    ["a bench with no window", "roubo://project/my.shop/bench/8"],
    ["a bench of which only one terminal has a window", "roubo://project/shop/bench/8"],
    ["a bench whose number is not written as one", "roubo://project/my.shop/bench/07"],
    ["another page of the bench", "roubo://project/my.shop/bench/7/diff"],
    ["a project", "roubo://project/my.shop"],
  ])("gives the main window a link of %s", (_name, url) => {
    expect(windowOf(url)).toBe("main");
  });

  it.each(["https://project/my.shop/bench/7", "roubo://oauth/github/callback?code=a", "not a url"])(
    "gives no window for %s",
    (url) => {
      expect(windowOf(url)).toBeNull();
    },
  );
});
