// The helpers of the view (DCB-WU-004): the link of a PR of the record opens
// only a path on https://github.com/, the forge of the delivery core.
import { describe, expect, it } from "vitest";
import { prLinkUrl } from "./view";

describe("prLinkUrl", () => {
  it("keeps a PR URL on https://github.com/", () => {
    expect(prLinkUrl("https://github.com/demo/demo/pull/412")).toBe(
      "https://github.com/demo/demo/pull/412",
    );
    expect(prLinkUrl("https://github.com/demo/demo/pull/412#issuecomment-1")).toBe(
      "https://github.com/demo/demo/pull/412#issuecomment-1",
    );
  });

  it.each([
    "javascript:alert(1)",
    " javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "data:text/html,<p>x</p>",
    "vbscript:msgbox(1)",
    "https://example.com/demo/demo/pull/412",
    "https://github.com.example.com/demo/demo/pull/412",
    "https://github.com@example.com/x",
    "https://github.com//example.com/x",
    "https://github.com/\\example.com",
    "https://github.com/\t/example.com",
    "https://github.com/demo/demo/pull/412\n",
    "HTTPS://GITHUB.COM/demo/demo/pull/412",
    "http://github.com/demo/demo/pull/412",
    "https://github.com/",
    "//github.com/demo/demo/pull/412",
    "/pull/412",
    "",
  ])("refuses %j", (url) => {
    expect(prLinkUrl(url)).toBeNull();
  });
});
