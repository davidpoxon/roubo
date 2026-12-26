import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "vitest-axe";
import Button from "./Button";
import type { ButtonVariant } from "./styles";
import { expectNoAxeFindings } from "../../test/axe";

const VARIANTS: ButtonVariant[] = ["primary", "secondary", "danger"];

afterEach(() => {
  cleanup();
});

describe("Button: axe-core", () => {
  for (const variant of VARIANTS) {
    it(`has no axe findings for ${variant}`, async () => {
      const { container } = render(
        <div>
          <Button variant={variant}>Start</Button>
          <Button variant={variant} isDisabled>
            Start
          </Button>
          <Button variant={variant} isHeld>
            Start
          </Button>
        </div>,
      );
      expectNoAxeFindings(await axe(container));
    });
  }
});

describe("Button: isHeld", () => {
  it("ignores a click and a key, says that it is off, and keeps the focus", async () => {
    const onPress = vi.fn();
    const { rerender } = render(<Button onPress={onPress}>Pause</Button>);
    const button = screen.getByRole("button", { name: "Pause" });
    await userEvent.click(button);
    expect(onPress).toHaveBeenCalledTimes(1);

    rerender(
      <Button isHeld onPress={onPress}>
        Pause
      </Button>,
    );
    expect(button).toHaveAttribute("aria-disabled", "true");
    // A browser takes the focus from a disabled button, and jsdom does not.
    expect(button).toBeEnabled();
    expect(button).toHaveFocus();
    await userEvent.click(button);
    await userEvent.keyboard("{Enter} ");
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
