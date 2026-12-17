// The check of the URL that the button "Merge on GitHub" opens (DCB-WU-029,
// DCB-TC-123): only https://<host>/<owner>/<name>/pull/<number>.
import { describe, expect, it } from "vitest";
import { mergeUrlOf, parsePrUrl } from "./pr-url";

describe("DCB-TC-123 the check of the URL of a pull request", () => {
  it.each([
    "https://github.com/demo/roubo/pull/412",
    "https://github.example.com/demo/roubo/pull/1",
    "https://ghe.internal:8443/team-a/my.repo_name/pull/9999",
  ])("test_dcb_tc_123_passes_%s", (url) => {
    expect(mergeUrlOf(url)).toBe(url);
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
    ["a port out of range", "https://github.com:70000/demo/roubo/pull/412"],
    ["a vbscript URL", "vbscript:msgbox(1)"],
    ["a URL with no scheme", "//github.com/demo/roubo/pull/412"],
    ["a path with no host", "/pull/412"],
    ["a double slash after the host", "https://github.com//example.com/roubo/pull/412"],
    ["a tab", "https://github.com/\t/roubo/pull/412"],
  ])("test_dcb_tc_123_refuses_%s", (_name, url) => {
    expect(mergeUrlOf(url)).toBeNull();
  });

  it("gives the parts of a valid URL", () => {
    expect(parsePrUrl("https://GitHub.com/demo/roubo/pull/412")).toEqual({
      url: "https://GitHub.com/demo/roubo/pull/412",
      host: "github.com",
      owner: "demo",
      name: "roubo",
      number: 412,
    });
  });
});
