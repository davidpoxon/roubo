// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import ComponentStatusDot from "./ComponentStatusDot";
import type { ComponentStatusValue } from "@roubo/shared";

function renderDot(status: ComponentStatusValue, label?: string) {
  const { container } = render(<ComponentStatusDot status={status} label={label} />);
  const el = container.querySelector("span");
  if (!el) throw new Error("expected <span> element");
  return el;
}

describe("ComponentStatusDot", () => {
  it("sets title to status when no label provided", () => {
    const dot = renderDot("running");
    expect(dot.getAttribute("title")).toBe("running");
  });

  it("sets title to label: status when label provided", () => {
    const dot = renderDot("running", "Web Server");
    expect(dot.getAttribute("title")).toBe("Web Server: running");
  });

  it("names the component and status to assistive technology when labelled", () => {
    const dot = renderDot("error", "api");
    expect(dot.getAttribute("role")).toBe("img");
    expect(dot.getAttribute("aria-label")).toBe("api: error");
  });

  it("is decorative when the caller shows the status as text beside it", () => {
    const dot = renderDot("running");
    expect(dot.getAttribute("aria-hidden")).toBe("true");
    expect(dot.getAttribute("role")).toBeNull();
  });
});
