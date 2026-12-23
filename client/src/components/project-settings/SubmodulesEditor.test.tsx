import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import SubmodulesEditor from "./SubmodulesEditor";

describe("SubmodulesEditor", () => {
  it("removes the submodule that the button names", async () => {
    const onChange = vi.fn();
    render(<SubmodulesEditor value={{ backend: "api", web: "client" }} onChange={onChange} />);
    await userEvent.click(screen.getByRole("button", { name: "Remove submodule web" }));
    expect(onChange).toHaveBeenCalledWith({ backend: "api" });
  });

  it("explains the alias from a named button", () => {
    render(<SubmodulesEditor value={{ backend: "api" }} onChange={vi.fn()} />);
    expect(screen.getByRole("button", { name: "About the alias" })).toBeInTheDocument();
  });
});
