import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import FilePathLabel from "./FilePathLabel";

function renderLabel(path: string, className?: string) {
  return render(<FilePathLabel path={path} className={className} />);
}

describe("FilePathLabel", () => {
  it("renders single segment path (file name only)", () => {
    renderLabel("readme.md");
    const outer = screen.getByTitle("readme.md");
    // Last segment should be visible
    expect(outer.textContent).toContain("readme.md");
  });

  it("renders two-segment path with leading directory", () => {
    renderLabel("src/index.ts");
    const outer = screen.getByTitle("src/index.ts");
    // Should show the leading segment and the file name
    expect(outer.textContent).toContain("src");
    expect(outer.textContent).toContain("index.ts");
  });

  it("renders multi-segment path with truncation indicators", () => {
    renderLabel("home/user/projects/app/src/main.ts");
    const outer = screen.getByTitle("home/user/projects/app/src/main.ts");
    // Should show first segment, ellipsis, and last segment
    expect(outer.textContent).toContain("home");
    expect(outer.textContent).toContain("main.ts");
    // Should contain ellipsis character
    expect(outer.textContent).toContain("\u2026");
  });

  it("renders a directory path (no extension) without crashing", () => {
    renderLabel("src/components");
    const outer = screen.getByTitle("src/components");
    expect(outer.textContent).toContain("components");
  });
});
