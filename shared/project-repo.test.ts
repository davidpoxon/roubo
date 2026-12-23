// The two forms of project.repo (DCB-WU-029): owner/name on github.com, or the
// full URL https://<host>/<owner>/<name> of a forge host, also with subgroups
// or the path of a page.
import { describe, expect, it } from "vitest";
import {
  DEFAULT_FORGE_ORIGIN,
  PROJECT_REPO_FORMS,
  forgeHostOf,
  forgeOriginOf,
  namesARepository,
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

  // A roubo.yaml with one of these values loaded before the full URL form.
  it.each<[string, string, string]>([
    // A page of a repository: the path after the repository is dropped.
    ["https://github.com/acme/app/tree/main", "https://github.com", "acme/app"],
    ["https://github.com/acme/app/any-page/x", "https://github.com", "acme/app"],
    ["https://GitHub.com/acme/app/-/x", "https://github.com", "acme/app"],
    ["https://www.github.com/acme/app/any-page", "https://www.github.com", "acme/app"],
    ["https://github.com:443/acme/app/any-page", "https://github.com:443", "acme/app"],
    // A host that only looks like github.com takes the rule of any other host.
    ["https://notgithub.com/a/b/app", "https://notgithub.com", "a/b/app"],
    ["https://ghe.example.com/acme/app/settings", "https://ghe.example.com", "acme/app"],
    ["https://ghe.example.com/acme/app/pulls", "https://ghe.example.com", "acme/app"],
    ["https://ghe.example.com/acme/app/tree/a%2Fb@1/", "https://ghe.example.com", "acme/app"],
    ["https://ghe.example.com:8443/acme/tree/blob/x", "https://ghe.example.com:8443", "acme/tree"],
    // A subgroup: the whole path names the repository.
    [
      "https://gitlab.example.com/group/subgroup/app",
      "https://gitlab.example.com",
      "group/subgroup/app",
    ],
    ["https://gitlab.example.com/a/b/c/app.git", "https://gitlab.example.com", "a/b/c/app"],
    // "/-/" ends the repository, also when its name is the word of a page.
    ["https://gitlab.example.com/a/b/app/-/tree/main", "https://gitlab.example.com", "a/b/app"],
    ["https://gitlab.example.com/a/b/packages/ui", "https://gitlab.example.com", "a/b"],
    [
      "https://gitlab.example.com/a/b/packages/ui/-/tree/main",
      "https://gitlab.example.com",
      "a/b/packages/ui",
    ],
    ["https://gitlab.example.com/a/b/wiki/-/issues", "https://gitlab.example.com", "a/b/wiki"],
  ])("reads the longer URL %s", (repo, origin, slug) => {
    expect(projectRepoProblem(repo)).toBeNull();
    expect(parseProjectRepo(repo)).toEqual({ origin, slug });
  });

  it("drops the path of each page word of a GitHub host, and only in the third place", () => {
    const words =
      "actions activity archive blame blob branches commit commits compare deployments discussions edit find forks graphs issues labels milestone milestones network new packages projects pull pulls pulse raw releases security settings stargazers tags tree upload watchers wiki";
    for (const word of words.split(" ")) {
      expect(repoSlugOf(`https://ghe.example.com/acme/app/${word}/x`)).toBe("acme/app");
      expect(repoSlugOf(`https://gitlab.example.com/a/b/c/${word}`)).toBe(`a/b/c/${word}`);
    }
  });

  it("dcb_wu_029_keeps_github_com_for_a_value_in_neither_form", () => {
    // An http URL is no full URL of a forge: the value stays its own slug.
    expect(parseProjectRepo("http://ghe.example.com/acme/app")).toEqual({
      origin: DEFAULT_FORGE_ORIGIN,
      slug: "http://ghe.example.com/acme/app",
    });
  });

  it.each([
    "https://ghe.example.com",
    "https://ghe.example.com/acme",
    "https://ghe.example.com/acme/",
    "https://ghe.example.com/acme//app",
    "https://ghe.example.com/../app",
    "https://ghe.example.com/acme/app/tree/../../../other/app",
    "https://gitlab.example.com/group/sub group/app",
    "https://gitlab.example.com/group/sub@group/app",
    "https://user@ghe.example.com/acme/app",
    "https://ghe.example.com:70000/acme/app",
    "https://ghe.example.com/acme/app?x=1",
    "https://github.com/acme/app/tree/main?tab=readme",
    "https://github.com/acme/app/blob/main/README.md#setup",
  ])("dcb_wu_029_names_the_problem_of_%s", (repo) => {
    expect(projectRepoProblem(repo)).toBe(PROJECT_REPO_FORMS);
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

// #1878: the Configure dialog asks what Roubo will pull only for a value that
// can name a repository, so a value that the user has not finished asks nothing.
describe("a value that can name a repository", () => {
  it.each([
    "acme/widgets",
    "  acme/widgets  ",
    "group/subgroup/widgets",
    "https://github.com/acme/widgets",
    "https://ghe.example.com/group/subgroup/widgets",
  ])("%s can", (value) => {
    expect(namesARepository(value)).toBe(true);
  });

  it.each([
    ["no value", undefined],
    ["an empty value", ""],
    ["an owner with no name", "acme"],
    ["an owner and a slash", "acme/"],
    ["a name with no owner", "/widgets"],
    ["a part of dots", "acme/.."],
    ["a part with a space", "acme/my widgets"],
    ["an address that is no repository", "https://github.com/acme"],
  ])("%s cannot", (_case, value) => {
    expect(namesARepository(value)).toBe(false);
  });
});
