import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import TemplateHighlightInput, { TemplateValidationError } from "./TemplateHighlightInput";

/** The layer behind the input that shows the variables. */
const backdrop = () => screen.getByRole("textbox").previousElementSibling;

describe("TemplateHighlightInput", () => {
  it("renders an input element", () => {
    render(<TemplateHighlightInput value="" />);
    expect(screen.getByRole("textbox")).toBeInTheDocument();
  });

  it("renders a placeholder when provided", () => {
    render(<TemplateHighlightInput value="" placeholder="Enter value" />);
    expect(screen.getByPlaceholderText("Enter value")).toBeInTheDocument();
  });

  it("renders highlight backdrop for values with template variables", () => {
    render(<TemplateHighlightInput value="hello {{ports.frontend}} world" />);
    const variable = screen.getByText("{{ports.frontend}}");
    expect(variable.closest('[aria-hidden="true"]')).toBe(backdrop());
  });

  it("does not render backdrop for plain text values", () => {
    render(<TemplateHighlightInput value="plain text" />);
    expect(backdrop()).toBeNull();
  });

  it("does not render backdrop for empty value", () => {
    render(<TemplateHighlightInput value="" />);
    expect(backdrop()).toBeNull();
  });
});

describe("TemplateValidationError", () => {
  it("renders nothing when there are no invalid variables", () => {
    const { container } = render(<TemplateValidationError invalidVariables={[]} />);
    expect(container.firstChild).toBeNull();
  });

  it('renders singular "variable" for one invalid var', () => {
    render(<TemplateValidationError invalidVariables={["{{ports.bad}}"]} />);
    expect(screen.getByText(/unknown variable/i)).toBeInTheDocument();
    expect(screen.getByText(/{{ports.bad}}/i)).toBeInTheDocument();
  });

  it('renders plural "variables" for multiple invalid vars', () => {
    render(<TemplateValidationError invalidVariables={["{{a}}", "{{b}}"]} />);
    expect(screen.getByText(/unknown variables/i)).toBeInTheDocument();
  });
});
