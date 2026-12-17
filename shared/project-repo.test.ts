// The two forms of project.repo (DCB-WU-029): owner/name on github.com, or the
// full URL https://<host>/<owner>/<name> of another forge host.
import { describe, expect, it } from "vitest";
import {
  DEFAULT_FORGE_ORIGIN,
  forgeHostOf,
  forgeOriginOf,
  parseProjectRepo,
  projectRepoProblem,
  repoSlugOf,
} from "./project-repo";

describe("the forge origin and the owner/name of project.repo", () => {
  it.each<[string | undefined, string, string | null]>([
    ["acme/app", "https://github.com", "acme/app"],
    [undefined, "https://github.com", null],
    ["", "https://github.com", null],
    ["https://ghe.example.com/acme/app", "https://ghe.example.com", "acme/app"],
    ["https://GHE.example.com/acme/app.git", "https://ghe.example.com", "acme/app"],
    ["https://ghe.example.com:8443/acme/app/", "https://ghe.example.com:8443", "acme/app"],
    ["https://github.com/acme/app", "https://github.com", "acme/app"],
  ])("dcb_wu_029_reads_%j", (repo, origin, slug) => {
    expect(parseProjectRepo(repo)).toEqual({ origin, slug });
    expect(forgeOriginOf(repo)).toBe(origin);
    expect(repoSlugOf(repo)).toBe(slug);
  });

  it("dcb_wu_029_keeps_github_com_for_a_value_in_neither_form", () => {
    // An http URL is no full URL of a forge: the value stays its own slug.
    expect(parseProjectRepo("http://ghe.example.com/acme/app")).toEqual({
      origin: DEFAULT_FORGE_ORIGIN,
      slug: "http://ghe.example.com/acme/app",
    });
  });

  it.each([
    "https://ghe.example.com/acme",
    "https://ghe.example.com/acme/app/pulls",
    "https://ghe.example.com/../app",
    "https://user@ghe.example.com/acme/app",
    "https://ghe.example.com:70000/acme/app",
    "https://ghe.example.com/acme/app?x=1",
  ])("dcb_wu_029_names_the_problem_of_%s", (repo) => {
    expect(projectRepoProblem(repo)).toBe("A full URL must be https://<host>/<owner>/<name>");
    expect(forgeOriginOf(repo)).toBe(DEFAULT_FORGE_ORIGIN);
  });

  it.each(["acme/app", "https://ghe.example.com/acme/app", "my-app"])(
    "dcb_wu_029_names_no_problem_for_%s",
    (repo) => {
      expect(projectRepoProblem(repo)).toBeNull();
    },
  );

  it("dcb_wu_029_gives_the_host_of_an_origin_only_for_https_host", () => {
    expect(forgeHostOf("https://GHE.example.com:8443")).toBe("ghe.example.com:8443");
    expect(forgeHostOf("https://ghe.example.com/")).toBeNull();
    expect(forgeHostOf("http://ghe.example.com")).toBeNull();
    expect(forgeHostOf("javascript:alert(1)")).toBeNull();
  });
});
