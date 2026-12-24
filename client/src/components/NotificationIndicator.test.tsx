import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import NotificationIndicator from "./NotificationIndicator";
import { makeNotification } from "../../../shared/test/notifications";

describe("NotificationIndicator", () => {
  it("renders nothing when notifications array is empty", () => {
    const { container } = render(<NotificationIndicator notifications={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('is an image named "Action needed" for action-needed priority', () => {
    render(<NotificationIndicator notifications={[makeNotification("action-needed")]} />);
    expect(screen.getByRole("img", { name: "Action needed" })).toBeInTheDocument();
  });

  it('is an image named "Notification" for info priority', () => {
    render(<NotificationIndicator notifications={[makeNotification("info", "bench-ready")]} />);
    expect(screen.getByRole("img", { name: "Notification" })).toBeInTheDocument();
  });
});
