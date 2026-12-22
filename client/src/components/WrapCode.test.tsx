// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import WrapCode from "./WrapCode";

describe("WrapCode", () => {
  it("renders text inside a code element", () => {
    render(<WrapCode>hello world</WrapCode>);
    const code = screen.getByText("hello world");
    expect(code.tagName).toBe("CODE");
  });

  it("renders short text without wrapping spans when cols are unknown", () => {
    // jsdom returns 0 from getBoundingClientRect, so cols stays null
    // The component renders text directly without wrap spans
    render(<WrapCode>short</WrapCode>);
    expect(screen.getByText("short")).toBeInTheDocument();
  });
});
