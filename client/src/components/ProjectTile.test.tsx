import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import ProjectTile from "./ProjectTile";
import type { Bench } from "@roubo/shared";
import { makeProject, makeBench } from "../test/projects";

const mockNavigate = vi.fn();
vi.mock("react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router")>();
  return { ...actual, useNavigate: () => mockNavigate };
});

function renderTile(project = makeProject(), benches: Bench[] = []) {
  return render(
    <MemoryRouter>
      <ProjectTile project={project} benches={benches} />
    </MemoryRouter>,
  );
}

describe("ProjectTile", () => {
  it("renders project display name", () => {
    renderTile();
    expect(screen.getByText("My Project")).toBeInTheDocument();
  });

  it("renders project id · repo path", () => {
    renderTile();
    expect(screen.getByText(/proj-1 · \/repos\/proj-1/)).toBeInTheDocument();
  });

  it("renders valid badge when configValid is true", () => {
    renderTile();
    expect(screen.getByText("Valid")).toBeInTheDocument();
  });

  it("renders error badge when configValid is false", () => {
    renderTile(makeProject({ configValid: false }));
    expect(screen.getByText("Error")).toBeInTheDocument();
  });

  it("renders bench count as used / max", () => {
    renderTile(makeProject(), [makeBench()]);
    expect(screen.getByText("1 / 3 benches")).toBeInTheDocument();
  });

  it("renders layout type", () => {
    renderTile();
    expect(screen.getByText("single-repo")).toBeInTheDocument();
  });

  it("renders progress bar when max > 0", () => {
    renderTile(makeProject(), [makeBench()]);
    const track = screen.getByText("33%").previousElementSibling;
    expect(track?.firstElementChild).toHaveStyle({ width: "33%" });
  });

  it("navigates to project page on press", async () => {
    renderTile();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button"));
    expect(mockNavigate).toHaveBeenCalledWith("/projects/proj-1");
  });

  it("falls back to project id when config is absent", () => {
    renderTile(makeProject({ config: undefined }));
    expect(screen.getByText("proj-1")).toBeInTheDocument();
  });
});
