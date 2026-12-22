// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { axe } from "vitest-axe";
import StatusIndicator from "./StatusIndicator";
import type { StatusTone } from "./styles";
import { expectNoAxeFindings } from "../../test/axe";

const TONES: StatusTone[] = ["active", "preparing", "error", "idle"];

afterEach(() => {
  cleanup();
});

describe("StatusIndicator: axe-core", () => {
  it("has no axe findings", async () => {
    const { container } = render(
      <div>
        {TONES.map((tone) => (
          <StatusIndicator key={tone} tone={tone} label={tone} />
        ))}
      </div>,
    );
    expectNoAxeFindings(await axe(container));
  });
});

describe("StatusIndicator: token contract", () => {
  it("pairs each status dot with its visible label", () => {
    for (const tone of TONES) {
      cleanup();
      render(<StatusIndicator tone={tone} label={tone} data-testid="status" />);
      const row = screen.getByTestId("status");
      expect(row).toHaveTextContent(tone);
      expect(row.querySelector(`.bg-status-${tone}`)).not.toBeNull();
    }
  });
});
