// The helpers of the view (DCB-WU-004): only an http or https URL of the
// record opens as a link.
import { describe, expect, it } from "vitest";
import { safeLinkUrl } from "./view";

describe("safeLinkUrl", () => {
  it("keeps an http or https URL as it is", () => {
    expect(safeLinkUrl("https://github.com/demo/demo/pull/412")).toBe(
      "https://github.com/demo/demo/pull/412",
    );
    expect(safeLinkUrl("http://localhost:3333/x")).toBe("http://localhost:3333/x");
  });

  it.each([
    "javascript:alert(1)",
    " javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "data:text/html,<p>x</p>",
    "vbscript:msgbox(1)",
    "https:example.com",
    "//example.com/x",
    "/pull/412",
    "",
  ])("refuses %j", (url) => {
    expect(safeLinkUrl(url)).toBeNull();
  });
});
