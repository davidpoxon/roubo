// @vitest-environment jsdom
// The link of a PR of the record (DCB-WU-004): only a path on
// https://github.com/ opens.
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import PrLink from "./PrLink";

describe("PrLink", () => {
  it("links a PR on https://github.com/", () => {
    render(<PrLink number={412} url="https://github.com/demo/demo/pull/412" />);
    expect(screen.getByRole("link", { name: "#412" })).toHaveAttribute(
      "href",
      "https://github.com/demo/demo/pull/412",
    );
  });

  it.each([
    "javascript:alert(1)",
    "data:text/html,<p>x</p>",
    "https://example.com/demo/demo/pull/412",
    "/pull/412",
  ])("gives no link for %s, and names the PR as text", (url) => {
    render(<PrLink number={412} url={url} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByTestId("pr-no-link")).toHaveTextContent("PR #412");
  });

  it("names the PR as text with no URL", () => {
    render(<PrLink number={412} url={null} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByTestId("pr-no-link")).toHaveTextContent("PR #412");
  });
});
