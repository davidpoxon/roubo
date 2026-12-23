// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { axe } from "vitest-axe";
import TextField from "./TextField";
import { expectNoAxeFindings } from "../../test/axe";

afterEach(() => {
  cleanup();
});

describe("TextField: axe-core", () => {
  it("has no axe findings at rest, invalid, and disabled", async () => {
    const { container } = render(
      <div>
        <TextField
          label="Repository path"
          placeholder="/path/to/your/repo"
          mono
          description="Absolute path"
        />
        <TextField label="Bench limit" isInvalid errorMessage="Enter a number from 1 to 20." />
        <TextField aria-label="Branch" isDisabled />
      </div>,
    );
    expectNoAxeFindings(await axe(container));
  });
});

describe("TextField: token contract", () => {
  it("takes the danger border and shows a danger-text message when invalid", () => {
    render(<TextField label="Port" isInvalid errorMessage="Port 1434 is in use." />);
    const input = screen.getByRole("textbox", { name: "Port" });
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input.className).toContain("data-[invalid]:border-danger");
    const message = screen.getByText("Port 1434 is in use.");
    expect(message.className).toContain("text-danger-text");
  });
});
