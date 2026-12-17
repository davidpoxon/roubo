// The check of the URL that the button "Merge on GitHub" opens (DCB-WU-029,
// DCB-TC-123): only <forge origin>/<owner>/<name>/pull/<number>, where the
// forge origin comes from project.repo (https://github.com by default), and
// the button opens a URL built from the origin and the checked parts.
import { describe, expect, it } from "vitest";
import { mergeUrlOf, parsePrUrl } from "./pr-url";

describe("DCB-TC-123 the check of the URL of a pull request", () => {
  it.each([
    "https://github.com/demo/roubo/pull/412",
    "https://github.com/team-a/my.repo_name/pull/9999",
  ])("test_dcb_tc_123_passes_%s", (url) => {
    expect(mergeUrlOf(url)).toBe(url);
  });

  it("test_dcb_tc_123_opens_the_fixed_origin_for_a_host_in_capitals", () => {
    expect(mergeUrlOf("HTTPS://GitHub.COM/demo/roubo/pull/412")).toBe(
      "https://github.com/demo/roubo/pull/412",
    );
  });

  it.each<[string, unknown]>([
    ["a javascript URL", "javascript:alert(1)"],
    ["an http URL", "http://github.com/demo/roubo/pull/412"],
    ["an issue", "https://github.com/demo/roubo/issues/412"],
    ["a number with a letter", "https://github.com/demo/roubo/pull/41x"],
    ["an empty text", ""],
    ["no URL", null],
    ["a number that is not a text", 412],
    ["a query", "https://github.com/demo/roubo/pull/412?x=1"],
    ["a fragment", "https://github.com/demo/roubo/pull/412#top"],
    ["a path after the number", "https://github.com/demo/roubo/pull/412/files"],
    ["a user", "https://evil@github.com/demo/roubo/pull/412"],
    ["a name of dots", "https://github.com/demo/../pull/412"],
    ["an owner of dots", "https://github.com/./roubo/pull/412"],
    ["no owner", "https://github.com/roubo/pull/412"],
    ["a number of zero", "https://github.com/demo/roubo/pull/0"],
    ["a leading space", " https://github.com/demo/roubo/pull/412"],
    ["a line break", "https://github.com/demo/roubo/pull/412\n"],
    ["a backslash", "https://github.com\\demo/roubo/pull/412"],
    ["a data URL", "data:text/html,https://github.com/demo/roubo/pull/412"],
    ["a vbscript URL", "vbscript:msgbox(1)"],
    ["a URL with no scheme", "//github.com/demo/roubo/pull/412"],
    ["a path with no host", "/pull/412"],
    ["a double slash after the host", "https://github.com//example.com/roubo/pull/412"],
    ["a tab", "https://github.com/\t/roubo/pull/412"],
    ["another host", "https://example.com/demo/roubo/pull/412"],
    ["a host that ends in github.com", "https://evilgithub.com/demo/roubo/pull/412"],
    ["a host that starts with github.com", "https://github.com.example.com/demo/roubo/pull/412"],
    ["a port", "https://github.com:8443/demo/roubo/pull/412"],
    ["a host of an enterprise forge", "https://github.example.com/demo/roubo/pull/1"],
  ])("test_dcb_tc_123_refuses_%s", (_name, url) => {
    expect(mergeUrlOf(url)).toBeNull();
  });

  it("gives the parts of a valid URL", () => {
    expect(parsePrUrl("https://GitHub.com/demo/roubo/pull/412")).toEqual({
      url: "https://github.com/demo/roubo/pull/412",
      owner: "demo",
      name: "roubo",
      number: 412,
    });
  });

  it("test_dcb_tc_123_the_owner_and_name_of_an_issue_never_reach_the_url", () => {
    expect(parsePrUrl("https://github.com/demo/roubo/issues/412")).toBeNull();
  });
});

describe("DCB-TC-123 the check against the forge origin of the project", () => {
  const GHE = "https://ghe.example.com";

  it("test_dcb_tc_123_passes_a_url_of_the_forge_origin_of_the_project", () => {
    expect(mergeUrlOf("https://ghe.example.com/acme/app/pull/7", GHE)).toBe(
      "https://ghe.example.com/acme/app/pull/7",
    );
    expect(mergeUrlOf("https://GHE.example.com/acme/app/pull/7", GHE)).toBe(
      "https://ghe.example.com/acme/app/pull/7",
    );
    expect(
      mergeUrlOf("https://ghe.example.com:8443/acme/app/pull/7", "https://ghe.example.com:8443"),
    ).toBe("https://ghe.example.com:8443/acme/app/pull/7");
  });

  it.each([
    ["github.com", "https://github.com/acme/app/pull/7"],
    ["another host", "https://evil.example.com/acme/app/pull/7"],
    ["a host that starts with the forge host", "https://ghe.example.com.evil.test/acme/app/pull/7"],
    ["a user before the forge host", "https://ghe.example.com@evil.test/acme/app/pull/7"],
    ["another port", "https://ghe.example.com:8443/acme/app/pull/7"],
    ["http", "http://ghe.example.com/acme/app/pull/7"],
    ["a query", "https://ghe.example.com/acme/app/pull/7?x=1"],
  ])("test_dcb_tc_123_refuses_%s_for_a_forge_of_another_host", (_name, url) => {
    expect(mergeUrlOf(url, GHE)).toBeNull();
  });

  it.each([
    "javascript:alert(1)",
    "http://ghe.example.com",
    "https://ghe.example.com/",
    "https://ghe.example.com/acme",
    "https://user@ghe.example.com",
    "",
  ])("test_dcb_tc_123_an_origin_that_is_not_https_host_gives_no_url_%s", (origin) => {
    expect(mergeUrlOf("https://github.com/demo/roubo/pull/412", origin)).toBeNull();
  });
});
