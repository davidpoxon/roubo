import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import ErrorBoundary from "./ErrorBoundary";
import { expectConsole } from "../../../shared/test/console.js";

function Boom({ shouldThrow }: { shouldThrow: boolean }): React.ReactNode {
  if (shouldThrow) throw new Error("kaboom in render");
  return <div>recovered child</div>;
}

// React writes a render error that a boundary caught, and so does the boundary.
function expectCaughtError() {
  expectConsole("error", "Error: kaboom in render");
  expectConsole("error", "Roubo render error caught by ErrorBoundary");
}

describe("ErrorBoundary", () => {
  it("renders children when they do not throw", () => {
    render(
      <ErrorBoundary>
        <div>healthy content</div>
      </ErrorBoundary>,
    );
    expect(screen.getByText("healthy content")).toBeInTheDocument();
    expect(screen.queryByTestId("error-boundary-fallback")).not.toBeInTheDocument();
  });

  it("renders a recoverable fallback (not a blank tree) when a child throws", () => {
    expectCaughtError();
    render(
      <ErrorBoundary area="settings">
        <Boom shouldThrow />
      </ErrorBoundary>,
    );

    const fallback = screen.getByTestId("error-boundary-fallback");
    expect(fallback).toBeInTheDocument();
    expect(screen.getByText(/Something went wrong in settings/)).toBeInTheDocument();
    expect(screen.getByText(/kaboom in render/)).toBeInTheDocument();
    // Reload affordance is present so the user can recover.
    expect(screen.getByRole("button", { name: /reload/i })).toBeInTheDocument();
  });

  it("clears the error and re-renders children when resetKey changes", () => {
    expectCaughtError();
    const { rerender } = render(
      <ErrorBoundary resetKey="/a">
        <Boom shouldThrow />
      </ErrorBoundary>,
    );
    expect(screen.getByTestId("error-boundary-fallback")).toBeInTheDocument();

    // Navigating (resetKey change) to a route whose child no longer throws.
    rerender(
      <ErrorBoundary resetKey="/b">
        <Boom shouldThrow={false} />
      </ErrorBoundary>,
    );

    expect(screen.queryByTestId("error-boundary-fallback")).not.toBeInTheDocument();
    expect(screen.getByText("recovered child")).toBeInTheDocument();
  });
});
